import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'

const apiKey = 'gto_fixture_only'
const coveragePath = '/v1/gto/postflop/cache/coverage'
const queryPath = '/v1/gto/postflop/cache/query'
const coverageTool = 'postflop_cache_coverage'
const queryTool = 'postflop_cache_query'
const oldTools = ['preflop_versions', 'preflop_strategy', 'preflop_range', 'flop_tree', 'flop_node']
const solveTools = ['solve_schedule', 'solve_tree', 'solve_node', 'node_evs']
const readJson = async (path) => JSON.parse(await readFile(new URL(path, import.meta.url), 'utf8'))

test('package entry point exposes cache tools and preserves legacy tools over stdio', { timeout: 20000 }, async (t) => {
  const packageJson = await readJson('../package.json')
  const lock = await readJson('../package-lock.json')
  const registry = await readJson('../server.json')
  assert.equal(packageJson.version, '0.2.0')
  assert.equal(lock.version, packageJson.version)
  assert.equal(lock.packages[''].version, packageJson.version)
  assert.equal(registry.name, packageJson.mcpName)
  assert.equal(registry.version, packageJson.version)
  assert.equal(registry.packages[0].identifier, packageJson.name)
  assert.equal(registry.packages[0].version, packageJson.version)

  const expected = []
  const observed = []
  const fixture = createServer(async (request, response) => {
    const url = new URL(request.url, 'http://localhost')
    const chunks = []
    for await (const chunk of request) chunks.push(chunk)
    const actual = {
      method: request.method,
      path: url.pathname,
      query: Object.fromEntries(url.searchParams),
      body: chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : undefined,
      authorization: request.headers.authorization,
    }
    observed.push(actual)
    const plan = expected.shift()
    response.writeHead(plan ? plan.status ?? 200 : 500, { 'content-type': 'application/json', ...plan?.headers })
    response.end(JSON.stringify(plan?.result ?? { error: 'unexpected_fixture_request' }))
  })
  await new Promise((resolve) => fixture.listen(0, '127.0.0.1', resolve))
  t.after(() => new Promise((resolve, reject) => fixture.close((error) => error ? reject(error) : resolve())))

  const openClient = async (enableSolve) => {
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [fileURLToPath(new URL(`../${packageJson.bin['pokerai-mcp']}`, import.meta.url))],
      env: {
        POKERAI_API_BASE: `http://127.0.0.1:${fixture.address().port}`,
        POKERAI_API_KEY: apiKey,
        POKERAI_ENABLE_SOLVE: enableSolve ? '1' : '0',
      },
      stderr: 'pipe',
    })
    let stderr = ''
    transport.stderr.on('data', (data) => { stderr += data.toString() })
    const client = new Client({ name: 'postflop-cache-fixture', version: '1.0.0' })
    t.after(async () => {
      await client.close()
      assert.doesNotMatch(stderr, /gto_fixture_only|fixture-node-|opaque\+/)
    })
    await client.connect(transport)
    return client
  }

  const call = async (client, name, args, plan) => {
    const before = observed.length
    expected.push(plan)
    const result = await client.callTool({ name, arguments: args })
    assert.equal(observed.length, before + 1)
    assert.equal(expected.length, 0)
    assert.deepEqual(observed.at(-1), {
      method: plan.method,
      path: plan.path,
      query: plan.query ?? {},
      body: plan.body,
      authorization: `Bearer ${apiKey}`,
    })
    return result
  }

  const client = await openClient(false)
  assert.deepEqual(client.getServerVersion(), { name: 'pokerai', version: packageJson.version })
  const { tools } = await client.listTools()
  assert.deepEqual(tools.map(({ name }) => name).sort(), [...oldTools, coverageTool, queryTool].sort())
  const coverage = tools.find(({ name }) => name === coverageTool)
  assert.deepEqual(coverage.inputSchema.required.sort(), ['board', 'preflop_pack'])
  assert.deepEqual(coverage.inputSchema.properties.preflop_pack.enum, ['6max', '6max_RC_100bb_200NL', '6max_RC_100bb_100NL', '6max_RC_40bb'])
  assert.equal(coverage.annotations.readOnlyHint, true)
  const query = tools.find(({ name }) => name === queryTool)
  assert.equal(query.inputSchema.type, 'object')
  assert.equal(query.inputSchema.additionalProperties, false)
  assert.deepEqual(Object.keys(query.inputSchema.properties).sort(),
    ['board', 'hole_cards', 'node', 'positions', 'pot_type', 'preflop_pack', 'river_card', 'turn_card'])
  assert.notEqual(query.annotations?.readOnlyHint, true)
  assert.notEqual(query.annotations?.idempotentHint, true)
  assert.match(query.description, /Require explicit user intent/)

  const solveClient = await openClient(true)
  assert.deepEqual((await solveClient.listTools()).tools.map(({ name }) => name).sort(),
    [...oldTools, coverageTool, queryTool, ...solveTools].sort())
  const versions = { versions: [{ id: '6max', default: true }], default: '6max' }
  const legacy = await call(client, 'preflop_versions', {}, { method: 'GET', path: '/v1/gto/preflop/versions', result: versions })
  assert.deepEqual(JSON.parse(legacy.content[0].text), versions)
  const legacyFailure = await call(client, 'preflop_versions', {}, {
    method: 'GET', path: '/v1/gto/preflop/versions', status: 401, result: { error: 'invalid_api_key' },
  })
  assert.deepEqual(legacyFailure, { content: [{ type: 'text', text: 'Error: Pokerai API 401: invalid_api_key' }], isError: true })

  const filters = { preflop_pack: '6max_RC_100bb_200NL', board: 'QsTsAd' }
  const preset = { ...filters, pot_type: '3BET', positions: { hero: 'SB', raiser: 'BTN', three_bettor: 'SB' } }
  const page = { source: 'persistent_cache', as_of: '2026-11-28T01:00:00Z' }
  const firstCursor = 'opaque+/=?&%#1'
  const lastCursor = 'opaque+/=?&%#2'
  for (const [args, reply] of [
    [{ ...filters, limit: 1 }, { ...page, items: [], next_cursor: firstCursor }],
    [{ ...filters, limit: 200, cursor: firstCursor }, { ...page, items: [preset], next_cursor: lastCursor }],
    [{ ...filters, cursor: lastCursor }, { ...page, items: [], next_cursor: null }],
  ]) {
    const result = await call(client, coverageTool, args, {
      method: 'GET', path: coveragePath, query: { ...args, ...(args.limit ? { limit: String(args.limit) } : {}) }, result: reply,
    })
    assert.equal(result.isError, undefined)
    assert.deepEqual(JSON.parse(result.content[0].text), reply)
  }

  const quota = (used) => ({ used, limit: 2000 })
  const source = { source: 'persistent_cache' }
  const check = (node, token) => ({ action: 'check', node, cached: true, token })
  const flop = { ...source, street: 'flop', node: 'root', node_type: 'action', token: 'fixture-node-flop',
    children: [check('root/CHECK', 'fixture-node-flop-check')], cache_quota: quota(1) }
  const flopCheck = { ...source, street: 'flop', node: 'root/CHECK', node_type: 'action', token: flop.children[0].token,
    children: [check('root/CHECK/CHECK', 'fixture-node-flop-chance')] }
  const flopChance = { ...source, street: 'flop', node: 'root/CHECK/CHECK', node_type: 'chance', token: flopCheck.children[0].token,
    children: [{ card: 'Td', node: 'root/CHECK/CHECK/Td', cached: true }] }
  const turn = { ...source, street: 'turn', node: flopChance.children[0].node, node_type: 'action', token: 'fixture-node-turn',
    children: [check(`${flopChance.children[0].node}/CHECK`, 'fixture-node-turn-check')], cache_quota: quota(2) }
  const turnCheck = { ...source, street: 'turn', node: turn.children[0].node, node_type: 'action', token: turn.children[0].token,
    children: [check(`${turn.children[0].node}/CHECK`, 'fixture-node-turn-chance')] }
  const turnChance = { ...source, street: 'turn', node: turnCheck.children[0].node, node_type: 'chance', token: turnCheck.children[0].token,
    children: [{ card: '9h', node: `${turnCheck.children[0].node}/9h`, cached: true }] }
  const river = { ...source, street: 'river', node: turnChance.children[0].node, node_type: 'action', token: 'fixture-node-river', cache_quota: quota(3) }
  for (const [args, reply] of [
    [{ ...preset, hole_cards: 'AhKd' }, flop],
    [{ node: flop.children[0].token, hole_cards: 'AhKd' }, flopCheck],
    [{ node: flopCheck.children[0].token }, flopChance],
    [{ node: flopChance.token, turn_card: flopChance.children[0].card }, turn],
    [{ node: turn.children[0].token }, turnCheck],
    [{ node: turnCheck.children[0].token }, turnChance],
    [{ node: turnChance.token, river_card: turnChance.children[0].card, hole_cards: 'AhKd' }, river],
  ]) {
    const result = await call(client, queryTool, args, { method: 'POST', path: queryPath, body: args, result: reply })
    assert.equal(result.isError, undefined)
    assert.deepEqual(JSON.parse(result.content[0].text), reply)
  }

  const continuation = { node: 'fixture-node-error' }
  const root = { board: preset.board, pot_type: preset.pot_type, positions: preset.positions }
  for (const [args, status, body] of [
    [continuation, 404, { error: 'not_cached' }],
    [root, 404, { error: 'not_cached', cache_quota: quota(4) }],
    [continuation, 410, { error: 'cache_token_expired' }],
    [root, 429, { error: 'cache_quota_exceeded', cache_quota: quota(2000) }],
    [root, 429, { error: 'cache_busy' }],
    [root, 503, { error: 'cache_unavailable', cache_quota: quota(5) }],
    [root, 504, { error: 'cache_timeout' }],
    [root, 403, { error: 'cache_access_denied' }],
  ]) {
    const result = await call(client, queryTool, args, { method: 'POST', path: queryPath, body: args, status, result: body })
    assert.equal(result.isError, true)
    assert.deepEqual(result.structuredContent, { status, ...body })
    assert.deepEqual(JSON.parse(result.content[0].text), { status, ...body })
  }
  const unavailable = await call(client, coverageTool, filters, {
    method: 'GET', path: coveragePath, query: filters, status: 503, result: { error: 'cache_unavailable' },
  })
  assert.equal(unavailable.isError, true)
  assert.deepEqual(unavailable.structuredContent, { status: 503, error: 'cache_unavailable' })

  const redirect = await call(solveClient, queryTool, root, {
    method: 'POST', path: queryPath, body: root, status: 307, headers: { location: '/v1/gto/solver' }, result: {},
  })
  assert.equal(redirect.isError, true)
  assert.deepEqual(redirect.structuredContent, { status: 307, error: 'http_error' })

  const rawError = await call(client, queryTool, root, {
    method: 'POST', path: queryPath, body: root, status: 502, result: { error: `bad upstream response for ${apiKey}` },
  })
  assert.deepEqual(rawError.structuredContent, { status: 502, error: 'http_error' })
  assert.doesNotMatch(rawError.content[0].text, /gto_fixture_only/)

  const beforeInvalid = observed.length
  for (const [name, invalid] of [
    [queryTool, { ...preset, ...continuation }],
    [queryTool, { ...continuation, turn_card: '2d', river_card: '2s' }],
    [queryTool, { ...preset, turn_card: '2d' }],
    [queryTool, { board: 'QsTsAd' }],
    [queryTool, { ...continuation, include_ev: false }],
    [queryTool, { ...preset, oop_range: 'AA' }],
    [queryTool, { ...preset, positions: { ...preset.positions, limper: 'BB' } }],
    [queryTool, { ...preset, board: 'Qs Ts Ad' }],
    [queryTool, { ...continuation, hole_cards: 'Ah KD' }],
    [queryTool, { ...continuation, river_card: '10h' }],
    [coverageTool, { ...filters, flop_version: '6max' }],
    [coverageTool, { ...filters, preflop_pack: '6MAX' }],
    [coverageTool, { ...filters, limit: 201 }],
    [coverageTool, { ...filters, limit: 1.5 }],
  ]) {
    const result = await client.callTool({ name, arguments: invalid })
    assert.equal(result.isError, true)
  }
  assert.equal(observed.length, beforeInvalid)
})
