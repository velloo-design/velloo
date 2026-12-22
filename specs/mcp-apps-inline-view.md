# The inline views (MCP Apps)

Started as a spike on 2026-10-16; built to ship 2026-11-29/30.

**What it is.** In a chat app that renders [MCP Apps](https://modelcontextprotocol.io/extensions/apps/overview) (extension `io.modelcontextprotocol/ui`), the agent calls `show_screen` and the person sees the screen inline in the conversation. It stays live as the design changes, and a click on any element leaves a comment there. Before this, the agent saw the design through screenshots and the person had to open the canvas in a browser. The tool surface is in `docs/mcp.md` ("Inline screen view"); the code is `packages/server/src/mcp/apps.ts` and `apps-view.ts`.

**The sketchbook, too (2026-12-14).** `show_sketchbook` puts the sketchbook inline the same way: the brief, the directions, their pictures, and the person's choices as buttons. Until then every sketchbook decision needed the browser canvas, so someone working in Desktop's chat could have a sketchbook written for them but not choose from it. Its code is `apps-sketchbook.ts` and `apps-sketchbook-view.ts`.

**Verified:**
- **Claude Desktop chat, 2026-11-29**, with `velloo mcp` registered in `claude_desktop_config.json`. Desktop advertises the extension, so the capability gate passes through the stdio proxy unchanged.
- **The extension's reference host** (`ext-apps/examples/basic-host`), through `scripts/mcp-apps-relay.ts`.

## Decisions

- **The view never contacts the daemon.** Anthropic closed claude-ai-mcp#25 on 2026-05-12 ("we are not going to enable local network access for MCP App iframes"). Claude's sandbox (`*.claudemcpcontent.com`) is reported to send `connect-src 'self'` and `block-all-mixed-content`, strips non-HTTPS origins, and ignores `frameDomains` (#40). Chrome's Local Network Access would block loopback from a public origin regardless. So the view can neither frame nor fetch the canvas. Every render and comment is an app-only tool call (`visibility: ["app"]`) that the host relays over the agent's own MCP connection. As a result the view declares no CSP: the host default, `connect-src 'none'`, is what it needs.
- **Offered only to hosts that draw it.** `clientRendersApps` reads the client's `initialize`. A client that doesn't advertise the extension gets none of the three tools, so Claude Code (which renders no apps and ignores `visibility`) never sees a base64 image tool, and `mcp:budget` is unchanged. The cost: a host has to advertise it. The reference host doesn't, which is why the demo relay adds it.
- **Parity by construction.** The view shows a capture taken through `screenshot`'s path (`renderForCapture` → `captureScreenshot`), which mounts the app's components as the canvas does. It uses the frame's width, the board's theme pin and the frame's scheme. A frozen-DOM HTML view would be crisper, but under Claude's CSP its fonts and assets would have to be `data:` URIs and it would drift. Don't give the view a renderer of its own.
- **Results stay under ~150k characters.** On claude.ai and Desktop a larger tool result never reaches the view. The capture is a JPEG at quality 80, and one over ~110k base64 characters is taken again at a smaller `deviceScaleFactor`, down to 0.25. It was a PNG until the dev-release install test (2026-12-01): the default sample's first screen, 1440×1361 with photographs, was 2.3M characters as a PNG and still 177k at quarter scale, so it could not be shown at all; as a JPEG it is 370k at full size and fits at about half. The result still carries it under `png`, with a `mimeType` beside it: a view from an earlier build can stay open across an upgrade and reads that key, and Chromium and WebKit both decode a `data:image/png` URL by its bytes, so the JPEG shows there too.
- **No view without a browser.** `show_screen` checks for the headless browser first and, when it's missing, tells the agent to ask the person to run `velloo browser install`. Otherwise the person would get a view showing only an install hint for a terminal, and someone in Desktop's chat may never open one.
- **Polling, not push.** MCP Apps has no server-to-view channel beyond tool results. The view polls `screen_view_render { since }`, which answers `unchanged` without rendering. It polls every 2 s after a change, backs off to 15 s, and stops while hidden.
- **The view is one frame, not a screen.** A thread's bounds are in its frame's coordinates and the canvas renders each frame at its own width, scheme and board theme, so the view, its pins and its comments all belong to one `(boardId, frameId)`. `show_screen` takes the frame or picks the screen's first on a live board.
- **Archived boards are closed to agents.** Any agent write to an archived board, or to a screen only archived boards show, fails with `BoardArchived` and a hint to ask the person; `update_board { archived: false }` is the one change it takes (`mutations/archived.ts`). The view refuses those frames the same way. The canvas and the CLI are not held to it.
- **Desktop's chat gets Velloo from `velloo connect`, not a Desktop Extension (2026-11-30).** The `claude-desktop` target writes `mcpServers.velloo` into `claude_desktop_config.json` (backup, one-rename write, refreshed by `velloo upgrade`). A `.mcpb` would install with a double-click and give a folder picker, but it has to carry its own Velloo: a 60 MB Bun per platform built and signed in release CI, and a second Velloo of its own version next to the CLI, both attaching to the same design's daemon, so every release where they differ is a version skew between the proxy and the daemon (and the format gate). Everyone who has a design already has the CLI, because `velloo init` is how a design starts, so the config entry adds no install step and runs the very Velloo that made the design. Revisit `.mcpb` if Velloo ever reaches people who never open a terminal, for instance through Desktop's extension directory.
- **A message to the chat needs a press in the view (Claude Desktop, 2026-12-22).** Desktop answers `ui/message` with `isError` unless the person has just pressed something inside that view, so a request made on the canvas can't be posted for them. The relay (`sketchbook/chat.ts`) tries once, and a refused request waits in the view under **Send to chat**. Two more things about Desktop shape it: the view's tool calls arrive over a different MCP session than the agent's, and Desktop names no conversation, so a view is known by the key `show_sketchbook` gave it. The view also stops for about 15 seconds when the person opens Desktop's browser beside the chat.
- **No Open in Velloo button.** The view had one (`ui/open-link`), but Claude Desktop advertises `openLinks` and then refuses the loopback canvas URL with `isError` (seen 2026-12-03), and a plain link depends on the host's iframe sandbox allowing popups. The agent already gives the person the canvas link from `show_screen`'s result, so the view doesn't offer one.
- **The canvas link is one-shot.** `show_screen`'s text returns `?board=…&screen=…&frame=…`. The canvas centers the frame once on arrival and drops `frame` from the URL; `screen` alone stays put across reloads, which restore the person's own view.
- **"Designs never contact the running app"** is untouched. The view talks only to Velloo's MCP server, which renders from the design folder.

- **The sketchbook view has one Keep, the canvas one per step.** The canvas narrows directions at each step (`picked`, `toMocks`, `toScreens`, `toDesign`); in a chat that is four rounds of the same question. Keep sets all four and Set aside clears `picked`, so the two surfaces still read each other's choices.
- **The price on the button is the consent.** A draw from the view carries the credits the person saw, and the server reads the price again: if it moved, nothing is drawn and the view says the new price. Draws from the view are the person's own, so they never count against the cap of an agent that decides.
- **A draw answers when it starts, not when it ends.** Images take minutes and a host gives up on a tool call long before that; the view follows a draw through `pending` and `failures`, as the canvas does.
- **No forms in a view.** A host may sandbox the frame without `allow-forms`, and then a submit never fires. Text boxes send from a button's click and the Enter key.

## Hosts (survey as of 2026-10-16, except where dated)

| Host | Renders for Velloo's local stdio server? |
|---|---|
| Claude Desktop chat | **Yes, verified 2026-11-29**, when registered in `claude_desktop_config.json` (`velloo connect --agent claude-desktop`) |
| Claude Desktop chat, installed as a plugin | No (2026-12-14): Desktop doesn't mark plugin servers as having views, so it never draws one (claude-ai-mcp#274, open). Velloo's side works: after `open_design` the proxy offers the views |
| Claude Desktop Code tab | Not that we have seen. The engine in 2.1.345 carries the extension's name and a `CLAUDE_CODE_MCP_APPS_HOST` switch, which was unset in the session checked on 2026-12-14; before that it didn't advertise it at all (claude-ai-mcp#274) |
| Claude Code CLI | No (claude-code#95149) |
| claude.ai web | No: needs a remote HTTPS connector |
| VS Code Copilot | Yes, by its docs (`chat.mcp.apps.enabled`, experimental, inline only); untested |
| Goose | Yes, by its docs (experimental); untested |
| ChatGPT | No: needs public HTTPS or its Secure MCP Tunnel |
| Cursor | Shipped in 2.6, regressed in 3.10/3.11; stdio undocumented |

## Known limits and next steps

- **Desktop's entry pins one design.** Desktop starts servers from no project directory, so `open_design` (which asks for the project path) has nothing to go on; a session that could list the designs on this machine would let one entry serve them all.
- **Very tall pages** shrink toward 0.25 scale; tiles fetched in several calls would keep them legible.
- **Replying to and resolving threads in the view** is not built; the person does that on the canvas.
- **There's no test of `screen_view_render` itself.** It needs a browser, so it belongs in a `*.e2e.test.ts`.
- **Not yet checked in VS Code or Goose:** whether they honor `visibility: ["app"]`, and whether they prompt per tool call (which would make polling a prompt storm).
