#!/usr/bin/env node
// Pokerai MCP server — exposes the Pokerai GTO API as tools for LLM agents.
// stdio transport. Auth via POKERAI_API_KEY (the caller's own key/quota).
// Real-time solver tools (which spend the scarce solve quota) are OFF unless
// POKERAI_ENABLE_SOLVE=1.

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { apiGet, apiPost, PokeraiHttpError } from "./api.js";

const server = new McpServer({ name: "pokerai", version: "0.2.0" });

type ToolResult = {
  content: { type: "text"; text: string }[];
  isError?: boolean;
  structuredContent?: Record<string, unknown>;
};
function ok(data: unknown): ToolResult {
  return { content: [{ type: "text", text: typeof data === "string" ? data : JSON.stringify(data, null, 2) }] };
}
function fail(e: unknown): ToolResult {
  return { content: [{ type: "text", text: `Error: ${e instanceof Error ? e.message : String(e)}` }], isError: true };
}

function cacheError(details: Record<string, unknown>): ToolResult {
  return { ...ok(details), structuredContent: details, isError: true };
}

function failCache(e: unknown): ToolResult {
  if (!(e instanceof PokeraiHttpError)) return fail(e);
  const body = e.data as { error?: unknown; cache_quota?: { used?: unknown; limit?: unknown } } | null;
  const code = body?.error;
  const used = body?.cache_quota?.used;
  const limit = body?.cache_quota?.limit;
  return cacheError({
    status: e.status,
    error: typeof code === "string" && /^[a-z][a-z0-9_]*$/.test(code) ? code : "http_error",
    ...(typeof used === "number" && typeof limit === "number" ? { cache_quota: { used, limit } } : {}),
  });
}

const preflopAction = z.object({
  position: z.string().describe("SB / BB / UTG / MP / CO / BTN"),
  action: z.string().describe("'small blind' | 'big blind' | 'fold' | 'call' | 'raise'"),
  amount: z.number().optional().describe("bet-to amount in big blinds (0.5 SB, 1 BB, 3 for a 3bb open)"),
});

// ---- presolved lookups (always on; spend the caller's presolved quota) ----

server.registerTool(
  "preflop_versions",
  {
    title: "List preflop strategy versions",
    description:
      "The selectable preflop_version values (id + human label) and which is the default. Free (no quota). Call this before assuming a version id.",
    inputSchema: {},
  },
  async () => {
    try {
      return ok(await apiGet("/v1/gto/preflop/versions"));
    } catch (e) {
      return fail(e);
    }
  },
);

server.registerTool(
  "preflop_strategy",
  {
    title: "Preflop GTO strategy for a hand",
    description:
      "GTO mixed strategy (fold/call/raise frequencies + sizes) for a specific hand facing a preflop action line, 6-max 100bb. Charges 1 presolved quota. The situation (RFI/3-bet/4-bet/...) is derived from the actions.",
    inputSchema: {
      hole_cards: z.string().describe("hero's two cards, e.g. 'AhKh'"),
      hero: z.string().describe("hero position: UTG / MP / CO / BTN / SB / BB"),
      preflop_actions: z
        .array(preflopAction)
        .describe(
          "full action sequence including blinds, e.g. [{position:'SB',action:'small blind',amount:0.5},{position:'BB',action:'big blind',amount:1},{position:'UTG',action:'raise',amount:3}]",
        ),
      preflop_version: z.string().optional().describe("chart-set id from preflop_versions; omit for the default"),
    },
  },
  async ({ hole_cards, hero, preflop_actions, preflop_version }) => {
    try {
      const body: Record<string, unknown> = { hole_cards, positions: { hero }, preflop_actions };
      if (preflop_version) body.preflop_version = preflop_version;
      return ok(await apiPost("/v1/gto/preflop", body));
    } catch (e) {
      return fail(e);
    }
  },
);

server.registerTool(
  "preflop_range",
  {
    title: "Whole preflop range for a spot",
    description:
      "The full 169-hand-type range (fold/call/raise per hand type: AA, AKs, AKo, ...) for a position + action line. No hole_cards. Charges 1 presolved quota (one call, not 169).",
    inputSchema: {
      hero: z.string().describe("the position whose range you want: UTG / MP / CO / BTN / SB / BB"),
      preflop_actions: z
        .array(preflopAction)
        .describe("action sequence incl. blinds; the range is for `hero` acting after these actions"),
      preflop_version: z.string().optional().describe("chart-set id from preflop_versions; omit for the default"),
      table_size: z.string().optional().describe("defaults to '6max'"),
    },
  },
  async ({ hero, preflop_actions, preflop_version, table_size }) => {
    try {
      const body: Record<string, unknown> = { table_size: table_size ?? "6max", positions: { hero }, preflop_actions };
      if (preflop_version) body.preflop_version = preflop_version;
      return ok(await apiPost("/v1/gto/preflop/range", body));
    } catch (e) {
      return fail(e);
    }
  },
);

server.registerTool(
  "flop_tree",
  {
    title: "Flop decision tree",
    description:
      "Starting ranges + every decision node for a flop spot. In the response each node has `node`, its path (e.g. root/CHECK), and `token`; pass `token` as the `node` argument of flop_node. Charges 1 presolved quota. Single-street (for turn/river use the solver tools).",
    inputSchema: {
      board: z.string().describe("the 3 flop cards, e.g. '2c2h2s'"),
      pot_type: z.enum(["SRP", "3BET", "4BET", "LIMP"]),
      positions: z
        .record(z.string())
        .describe(
          "roles→positions. SRP: {hero,raiser,caller}; 3BET/4BET: {hero,raiser,three_bettor}; LIMP: {hero,limper} (hero or limper must be BB)",
        ),
      flop_version: z
        .string()
        .optional()
        .describe(
          "flop dataset id, same values as preflop_versions; omit for the default dataset (6max). Some boards have no data in the default dataset: the call returns 404 and still charges 1 presolved quota, so retry with a flop_version",
        ),
    },
  },
  async ({ board, pot_type, positions, flop_version }) => {
    try {
      const body: Record<string, unknown> = { board, pot_type, positions };
      if (flop_version) body.flop_version = flop_version;
      return ok(await apiPost("/v1/gto/flop/tree", body));
    } catch (e) {
      return fail(e);
    }
  },
);

server.registerTool(
  "flop_node",
  {
    title: "Flop node strategy",
    description:
      "Strategy at one flop decision-tree node. Pass a `node` token minted by flop_tree. With hole_cards → that hand's mixed strategy at the node; omit → the node's whole-range strategy. Free (token-gated).",
    inputSchema: {
      node: z.string().describe("node token from flop_tree"),
      hole_cards: z.string().optional().describe("optional hero hand, e.g. 'AdKd'"),
    },
  },
  async ({ node, hole_cards }) => {
    try {
      const body: Record<string, unknown> = { node };
      if (hole_cards) body.hole_cards = hole_cards;
      return ok(await apiPost("/v1/gto/flop/node", body));
    } catch (e) {
      return fail(e);
    }
  },
);

// ---- persistent postflop cache ----

const cachePack = z.enum(["6max", "6max_RC_100bb_200NL", "6max_RC_100bb_100NL", "6max_RC_40bb"])
  .describe("preflop pack ID from preflop_versions or coverage");
const flopBoard = z.string().length(6).regex(/^(?:[2-9TJQKA][cdhs]){3}$/)
  .describe("three cards without separators, e.g. '2c2d2h'");
const dealCard = z.string().length(2).regex(/^[2-9TJQKA][cdhs]$/);
const seat = z.enum(["UTG", "MP", "CO", "BTN", "SB", "BB"]);
const cachePositions = z.object({
  hero: seat,
  raiser: seat.optional(),
  caller: seat.optional(),
  three_bettor: seat.optional(),
  checker: seat.optional(),
}).strict().describe("Copy positions from a coverage item. SRP needs raiser and caller, 3BET/4BET need raiser and three_bettor, LIMP needs caller and checker (plus hero in all cases).");

server.registerTool(
  "postflop_cache_coverage",
  {
    title: "Browse persistent postflop cache coverage",
    description: "List cached preset roots for one preflop pack and exact flop spelling. Free for all valid API keys. For another page, pass next_cursor with the original pack and board, even if items is empty. A null next_cursor ends pagination. Select a returned item only when needed for a strategy query.",
    inputSchema: z.object({
      preflop_pack: cachePack,
      board: flopBoard,
      limit: z.number().int().min(1).max(200).optional(),
      cursor: z.string().min(1).max(4096).optional().describe("opaque next_cursor returned for the same pack and board"),
    }).strict(),
    annotations: { readOnlyHint: true },
  },
  async ({ preflop_pack, board, limit, cursor }) => {
    const filters = new URLSearchParams({ preflop_pack, board });
    if (limit !== undefined) filters.set("limit", String(limit));
    if (cursor !== undefined) filters.set("cursor", cursor);
    try {
      return ok(await apiGet(`/v1/gto/postflop/cache/coverage?${filters}`, "manual"));
    } catch (e) {
      return failCache(e);
    }
  },
);

server.registerTool(
  "postflop_cache_query",
  {
    title: "Read cached Flop, Turn or River strategy",
    description: "Builder/Pro only. Pass a coverage item for a Flop root, or pass a returned token as node to continue. Follow a returned child token to reach an action or chance node. To deal a street, pass the chance node's token plus only the requested turn_card or river_card. Require explicit user intent before each root or deal: each costs one cache query after admission, even if the read misses or fails. A token-only continuation (optionally with hole_cards) is free. Use the returned cache_quota receipt when present. Do not retry automatically or fall back to a solve.",
    inputSchema: z.object({
      board: flopBoard.optional(),
      pot_type: z.enum(["SRP", "3BET", "4BET", "LIMP"]).optional(),
      positions: cachePositions.optional(),
      preflop_pack: cachePack.optional(),
      node: z.string().min(1).max(16384).optional().describe("opaque token from postflop_cache_query"),
      turn_card: dealCard.optional().describe("deal at a Flop chance node, e.g. 'Td'"),
      river_card: dealCard.optional().describe("deal at a Turn chance node, e.g. 'Qh'"),
      hole_cards: z.string().length(4).regex(/^(?:[2-9TJQKA][cdhs]){2}$/).optional()
        .describe("optional hero hand, e.g. 'AdKd'"),
    }).strict(),
  },
  async (args) => {
    const { board, pot_type, positions, preflop_pack, node, turn_card, river_card } = args;
    if (node !== undefined) {
      if (board || pot_type || positions || preflop_pack || (turn_card && river_card)) {
        return cacheError({ error: "invalid_request", message: "Use a node token with at most one deal card and no preset fields." });
      }
    } else if (!board || !pot_type || !positions || turn_card || river_card) {
      return cacheError({ error: "invalid_request", message: "A preset needs board, pot_type and positions. A deal needs a node token." });
    }
    try {
      return ok(await apiPost("/v1/gto/postflop/cache/query", args, "manual"));
    } catch (e) {
      return failCache(e);
    }
  },
);

// ---- real-time solver (turn/river) — OFF unless POKERAI_ENABLE_SOLVE=1 ----
// These can spend the scarce solve quota (25/mo on the free tier), so an agent
// only gets them when the operator explicitly opts in.
const SOLVE_ENABLED = process.env.POKERAI_ENABLE_SOLVE === "1";
if (SOLVE_ENABLED) {
  server.registerTool(
    "solve_schedule",
    {
      title: "Schedule a real-time solve (flop/turn/river)",
      description:
        "Trigger an on-demand solve. board length sets the street (3=flop, 4=turn, 5=river). COSTS 1 solve quota on a fresh trigger (the scarce quota); a cached solve is free; all hosts busy → 429. Returns a `solve` handle — poll solve_tree until queryable.",
      inputSchema: {
        board: z.string().describe("3–5 cards, e.g. '2c2h2s9d' for a turn"),
        oop_range: z.string().describe("out-of-position range, e.g. 'AA,KK,QQ,AKs'"),
        ip_range: z.string().describe("in-position range"),
        pot: z.number().describe("pot size in big blinds"),
        effective_stack: z.number().describe("effective stack in big blinds"),
        hero: z.enum(["OOP", "IP"]).optional(),
      },
    },
    async (args) => {
      try {
        return ok(await apiPost("/v1/gto/solver", args));
      } catch (e) {
        return fail(e);
      }
    },
  );

  server.registerTool(
    "solve_tree",
    {
      title: "Poll a solve + get its tree",
      description:
        "Poll a scheduled solve until spot_status=queryable, then get the decision nodes (tokens for solve_node). Free. For a multi-street solve pass turn_card/river_card to advance to a dealt runout.",
      inputSchema: {
        solve: z.string().describe("handle from solve_schedule"),
        turn_card: z.string().optional().describe("for a flop solve: the dealt turn, e.g. 'Td'"),
        river_card: z.string().optional().describe("the dealt river, e.g. 'Qh'"),
      },
    },
    async (args) => {
      try {
        return ok(await apiPost("/v1/gto/solver/tree", args));
      } catch (e) {
        return fail(e);
      }
    },
  );

  server.registerTool(
    "solve_node",
    {
      title: "Node strategy from a solve",
      description:
        "Strategy at one node of a solve. Pass a node token from solve_tree. hero node → hero strategy; villain node (or omit hole_cards) → whole-range strategy. Free.",
      inputSchema: {
        node: z.string().describe("node token from solve_tree"),
        hole_cards: z.string().optional(),
      },
    },
    async (args) => {
      try {
        return ok(await apiPost("/v1/gto/solver/node", args));
      } catch (e) {
        return fail(e);
      }
    },
  );

  server.registerTool(
    "node_evs",
    {
      title: "Per-hand, per-action EVs at a solve node",
      description:
        "Expected values for every hand+action at one node of a completed solve. Give the `solve` handle (from solve_schedule) + a node_id (from solve_tree). Free. Poll solve_tree until queryable first.",
      inputSchema: {
        solve: z.string().describe("handle from solve_schedule"),
        node_id: z.string().describe("node id, e.g. 'root'"),
      },
    },
    async (args) => {
      try {
        return ok(await apiPost("/v1/gto/evs", args));
      } catch (e) {
        return fail(e);
      }
    },
  );
}

async function main(): Promise<void> {
  const transport = new StdioServerTransport();
  await server.connect(transport);
  // stdout is the MCP channel — log only to stderr.
  console.error(`pokerai-mcp ready (solver tools ${SOLVE_ENABLED ? "ENABLED" : "off — set POKERAI_ENABLE_SOLVE=1"})`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
