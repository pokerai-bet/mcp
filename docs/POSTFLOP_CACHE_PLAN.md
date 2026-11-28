# Persistent postflop cache tools

Base `07a86c505430a56cc9798a491d82c47aedb3629e`. The live public API already supports cache coverage and strategy reads. The MCP package and MCP Registry are at `0.1.4`.

Add two stdio tools to `@pokerai/mcp`. Browse one coverage page using the existing API key, select one preset, and read its strategy through Flop, Turn and River. Reuse the API's cursors, response and error contract. The published package should work with the existing local Claude configuration.

## Card roster

| Card | Branch | Status | Scope | Prerequisites |
| --- | --- | --- | --- | --- |
| [MCP-POSTFLOP-CACHE-01](cards/MCP-POSTFLOP-CACHE-01.md) | `codex/MCP-POSTFLOP-CACHE-01` | Reserved | Two tools, contract checks, package metadata and usage docs | None |

## Release gates

1. Verify the exact candidate with the stdio client, a loopback API fixture and the live public OpenAPI document. Run the package build and inspect the packed tarball. Confirm both tools and existing tools are discoverable.
2. Publish the approved npm archive, read back its version, Git SHA, integrity and installed tools, then dispatch the repository's manual MCP Registry workflow at the same main commit. Confirm Registry version and npm identifier match. Verify local Claude can discover and call the installed tools. Use a loopback fixture for routine verification and request a separately approved budget for a live three-street strategy check.
