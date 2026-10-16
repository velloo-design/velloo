# Spike: a Velloo screen inline in an MCP Apps host

2026-10-16, rebased onto main and cleaned up 2026-11-29 · branch `spike/mcp-apps-inline` (not merged). The host survey below is as of 2026-10-16.

**Question.** Can a Velloo screen render inline in an MCP Apps host as a live view of the design, so the person sees it and comments on it without leaving the chat?

**Answer.** Yes, mechanically. It works end to end in the official reference host (`ext-apps/examples/basic-host`, the AppBridge double-iframe sandbox). It does **not** need the daemon to be reachable from the iframe, which matters because no Claude surface will ever allow that. What it can't do yet is reach Velloo's users. The agents Velloo is driven from (Claude Code CLI, the Desktop Code tab through a plugin or `.mcp.json`, Codex) don't render MCP Apps.

**Recommendation: wait.** Park the branch. Build it (about two days, see "What a real build needs") when either:

- Claude Code, CLI or Desktop Code tab, renders MCP Apps for plugin and `.mcp.json` servers (anthropics/claude-ai-mcp#274, claude-code#95149), or
- there is demand from VS Code Copilot users, the one host where Velloo's local stdio setup already renders today.

## What the spike does

`packages/server/src/mcp/apps.ts` and `apps-view.ts`, registered after the guided façade so the tool stays public, and **only for a client whose `initialize` advertises `io.modelcontextprotocol/ui`** (`clientRendersApps`; the `rendersApps` session option). Every other client, Claude Code and the MCP budget script included, sees no new tools:

| Piece | What it is |
|---|---|
| `show_screen { screenId }` | A model-visible tool with `_meta.ui.resourceUri = "ui://velloo/screen-view.html"` (plus the flat `ui/resourceUri` key older hosts read). Its result is a one-line text plus `structuredContent { screenId, boardId, frameId }`, so the model pays nothing for the picture. |
| `ui://velloo/screen-view.html` | `text/html;profile=mcp-app`, self-contained, no dependencies. It speaks the postMessage JSON-RPC dialect directly: `ui/initialize`, then the tool-input and tool-result notifications, `tools/call`, `size-changed`, `update-model-context`, `ui/message` and `request-display-mode`. |
| `screen_view_render` | App-only (`visibility: ["app"]`). Renders through the same `renderForCapture` → `captureScreenshot` path `screenshot` uses, in the hosting board's theme and the frame's scheme, and returns the PNG, the node rects and the open threads on the screen. A PNG over ~110k base64 characters is captured again at a smaller `deviceScaleFactor` (down to 0.25) so the result stays under Claude's cap. A `since: version` argument short-circuits to `{ unchanged: true }`. |
| `screen_view_comment` | App-only. Takes `{ screenId, path, bounds, body }` and calls `comments.create` with a `kind: "node"` anchor. That is the same thread the canvas and `list_comment_threads` already use. |

The view polls `screen_view_render` every 2 s after a change, backing off to 15 s while nothing moves, and not at all while it is hidden. Hovering outlines the smallest node rect under the pointer, and a click opens a comment box (Cmd/Ctrl+Enter posts, Esc cancels). Open threads are drawn as numbered pins. After a comment the view calls `ui/update-model-context`, and "Ask agent to address comments" posts a `ui/message`. It declares no CSP: the host default, `connect-src 'none'`, is what it needs. (The October version also probed whether the sandbox could reach the daemon directly; in the reference host it could, which says nothing about Claude, and the probe is gone.)

Verified in the reference host against a daemon run from the branch source:

- The screen rendered inline.
- A click comment landed as an attached node thread. `list_comment_threads` returned it with `anchorState: attached` and author `user`.
- An agent `update_props` showed up in the view within one poll.
- Both `update-model-context` and `ui/message` reached the host.

The reference host runs on `http://localhost`, so the direct-daemon probe succeeded there. That result says nothing about Claude (see below).

## Constraints found

1. **The view can't talk to the daemon in Claude, so everything goes through tool calls.** Anthropic closed claude-ai-mcp#25 on 2026-05-12: "we are not going to enable local network access for MCP App iframes." Claude's sandbox (`*.claudemcpcontent.com`) is reported to send `connect-src 'self'` and `block-all-mixed-content`, strips non-HTTPS origins, and ignores `frameDomains` on purpose (#40). Chrome 142+ Local Network Access also blocks a public origin calling loopback unless the parent delegates `allow="local-network-access"`. So an iframe of the live canvas is out, and so is any fetch to `127.0.0.1:<port>`. The relay design (view → host `tools/call` → stdio proxy → daemon) is the only one that works there, and that is what the spike uses. It needs no CSP at all.
2. **Results are capped at about 150k characters on claude.ai and Desktop. Above that, the app never hydrates.** Measured PNG results: 48–52k characters for a small screen, and **100–152k for the eight largest screens** in the repo's design at 1440 px full page. A real screen will cross the cap. The branch now re-captures at a smaller `deviceScaleFactor`; very tall pages would need tiles fetched in several calls instead of one blurrier image.
3. **Hosts and where Velloo can run in them today:**

| Host | Renders for Velloo's local stdio server? | Daemon reachable from iframe? |
|---|---|---|
| Claude Desktop chat | Yes, but only if registered in `claude_desktop_config.json` | No, refused by design |
| Claude Desktop Code tab | **No** for plugin and `.mcp.json` servers (the engine doesn't advertise the extension, #274) | No |
| claude.ai web | No, needs a remote HTTPS connector | No |
| Claude Code CLI | **No** (claude-code#95149) | n/a |
| VS Code Copilot | **Yes** (`chat.mcp.apps.enabled`, experimental, inline only) | Likely, since the CSP is taken verbatim; untested |
| Goose | Yes (experimental) | Yes, if the exact port is declared |
| ChatGPT | No, needs public HTTPS or its Secure MCP Tunnel | Not in production |
| Cursor | Shipped in 2.6, regressed in 3.10/3.11; stdio support undocumented | Unknown |

4. **Rules a host may not enforce.** A host that ignores `visibility: ["app"]` hands the model `screen_view_render` and its base64 PNG. A host that asks permission per tool call would turn 2.5 s polling into a prompt storm. Neither has been checked in a vendor host. The view now backs off and stops while hidden, which limits the second.
5. **Context budget.** Handled by the capability gate: a client that doesn't advertise the extension gets none of the three tools, so `mcp:budget` is unchanged. The catch is that a host has to advertise it. The reference host doesn't (the demo relay adds it), and whether Claude Desktop chat does is unverified.

## How it fits the house rules

- **Share parity.** It holds by construction, because the view shows a capture taken through the same path as `screenshot`, which mounts the app's components the way the canvas does. Keep it that way: don't give the inline view a renderer of its own. An HTML view (a frozen DOM like `frozenScreens`) would be crisper, but under Claude's CSP its fonts and assets would have to be `data:` URIs (`default-src 'none'` with no `font-src`), so it would drift from the canvas. The render follows the frame's scheme and the board's theme pin (`resolveScreenshotMode`, `pinnedThemeForScreen`), as `screenshot` does.
- **"Designs never contact the running app."** Not touched. The view talks only to Velloo's own MCP server, which renders from the design folder. The host app is never contacted, and the daemon isn't either, except through the existing stdio proxy.

## What a real build needs

Done on the branch: the capability gate, the payload cap, theme and scheme pins, backoff, and tests (`mcp/__tests__/apps.test.ts`: the gate, the tool and resource metadata, the comment anchor). Still open:

- **Tiles for very tall pages,** instead of shrinking one image below legibility.
- **Pick a frame, not just a screen:** the frame's viewport, and the board's other frames as tabs. Today it renders at the folder's default viewport.
- **Reply and resolve in the view,** plus the canvas URL as a fallback `ui/open-link`.
- **A render test** in a `*.e2e.test.ts` for `screen_view_render` (it needs a browser).
- **A real host:** check Claude Desktop chat and VS Code advertise the extension and honor `visibility: ["app"]`.

## Reproduce

```bash
cd .claude/worktrees/mcp-apps-spike
bun run velloo mcp <design> --http                      # starts the daemon from branch source, prints its MCP URL
bun scripts/mcp-apps-relay.ts "<MCP URL>" 3001          # see the script's header for why the reference host needs it
# a copy of ext-apps/examples/basic-host outside the ext-apps repo: npm install, vite build index.html + sandbox.html, then
SERVERS='["http://localhost:3001/mcp"]' bun serve.ts    # open http://localhost:8080, pick show_screen, {"screenId": "..."}
```

To try it in Claude Desktop chat, add a `velloo mcp` entry, run from this worktree's CLI, to `claude_desktop_config.json` and restart Desktop. The stdio proxy passes Desktop's `initialize` through to the daemon, so `show_screen` appears only if Desktop advertises the extension. Not tried yet: it edits the app config and restarts the app.
