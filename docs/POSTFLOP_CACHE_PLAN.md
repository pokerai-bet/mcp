# Persistent postflop cache tools

Base `07a86c505430a56cc9798a491d82c47aedb3629e`. The live public API already supports cache coverage and strategy reads. The MCP package and MCP Registry are at `0.1.4`.

Add two stdio tools to `@pokerai/mcp`. Browse one coverage page using the existing API key, select one preset, and read its strategy through Flop, Turn and River. Reuse the API's cursors, response and error contract. The published package should work with the existing local Claude configuration.

## Card roster

| Card | Branch | Status | Scope | Prerequisites |
| --- | --- | --- | --- | --- |
| [MCP-POSTFLOP-CACHE-01](archive/cards/MCP-POSTFLOP-CACHE-01.md) | `codex/MCP-POSTFLOP-CACHE-01` | Source landed at `9155fa76a8135966c60118d0f677ef9fc17a1b3d` | Two tools, contract checks, package metadata and usage docs | None |

## Release gates

1. Verify the exact candidate with the stdio client, a loopback API fixture and the live public OpenAPI document. Run the package build and inspect the packed tarball. Confirm both tools and existing tools are discoverable.
2. Publish the approved npm artifact, read back its version, source identity, integrity and installed tools, then dispatch the repository's manual MCP Registry workflow using the verified `server.json` on `main`. Confirm Registry version and npm identifier match. Verify local Claude can discover and call the installed tools. Use a loopback fixture for routine verification and request a separately approved budget for a live three-street strategy check.

## Implementation receipt

- Built and tested the exact candidate after a clean install. The stdio test verified discovery, unchanged legacy tools and solve opt-in, multi-page coverage, Flop/Turn/River tool calls, quota receipts, and no retry. The live public OpenAPI passed 11/11 operation checks. The [GitHub workflow](https://github.com/pokerai-bet/mcp/actions/runs/46095515830) passed on the exact source commit.
- `@pokerai/mcp@0.2.0` archive SHA-256 `fff0c0877e806b84c4b28c2b2ee6e21e3d741c8a7bb49b07ab3a400077c75cc1`. Claude Code connected to the candidate in an isolated local config. Tool calls used a loopback fixture.
- npm and the MCP Registry remain at `0.1.4`. npm maintainer authentication remains required for release. The source change did not trigger package or Registry publication.
