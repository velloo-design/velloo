# Architecture

> Velloo's runtime, folder format, component sourcing, and codegen.

## Working directory

Designs live in a folder anywhere on disk — typically inside the user's repo, but the tool doesn't require it. The folder is the unit. Commit it, branch it, PR it. No `node_modules`. No Vite dependency. The folder is pure data; components are embedded in the Velloo binary.

```
my-product/
├── apps/web/                  # the user's real app, untouched
└── product-design/            # the design "file" (a folder)
    ├── .design/
    │   ├── config.json        # tool version, library declaration, viewport presets, codegen options
    │   └── cache/             # gitignored: screenshots, build artifacts
    ├── guidance.md            # optional: design intent prose, for a design with no repo DESIGN.md to follow
    ├── theme/
    │   └── default.json       # unified tokens (colors, type, spacing, radius — derived dark via OKLCH)
    ├── looks/                 # optional: a theme's Look sidecar, same stem (imagery, rules, origin)
    ├── snippets/              # reusable subtrees with typed params
    │   ├── stat-card.json
    │   ├── feature-row.json
    │   └── sidebar-nav-row.json
    ├── assets/                # imported images, SVGs
    ├── screens/               # one file per screen, plus optional annotation sidecars
    │   ├── landing.json
    │   ├── pricing.json
    │   ├── signup.json
    │   └── landing.annotations.json  # sidecar: node-anchored markdown
    └── boards/                # many boards — one file per board, plus optional note sidecars
        ├── marketing.json     # frames (placements of screens) + groups
        ├── app.json
        ├── playground.json
        └── marketing.notes.json   # sidecar: markdown notes for this board
```

**Multi-board.** A design folder has many boards — typically one per flow (marketing, app, settings, onboarding). Each is a separate JSON file under `boards/` with its own frames + groups. The same screen can appear in multiple boards (and multiple frames within a single board); edits propagate everywhere because the underlying tree is shared. The Elsewhere sample (`packages/cli/src/scaffold/elsewhere/`) ships two boards: the journey itself and an agentic trip-creation exploration.

**Looks.** In the canvas a theme is a *Look*: its tokens stay in `theme/<name>.json`, read unchanged by emit, import, the specimen and the share viewer, and `looks/<name>.json` beside it holds what no token carries — the images it came from (usually a sketchbook direction's mood board, mocks and other kinds of image), its own do's and don'ts layered over the design's, an imagery note and its origin. A theme without one is a plain Look. Renaming or removing a theme moves or removes its Look, and the sketchbook's sweep keeps every image a Look shows. `board.theme` picks the Look by name.

**The design system document.** A folder can *follow* a DESIGN.md — normally the repo's, beside its README — for the half of a design system no token carries: brand intent and a Do's and Don'ts list. `config.designSystem.path` records it, and conventional locations are found without any config at all, so a repo that simply has one needs no import step.

It is a pointer, never a copy. The file belongs to the repo and goes on being edited there; a snapshot taken at import time would drift away from the rules it claims to state, which is the one thing a design system must not do. `design-system.ts` resolves and reads it live — nothing caches, so a `velloo run` session sees edits made while the daemon is up. Velloo reads this file and never writes it.

Agents get the path, not the prose: `get_theme` returns `designSystem.path` and the MCP instructions name it, so `velloo-design-reviewer` and `velloo-designer` open the file themselves. Handing back an extract would put a second copy of the rules in play, and a resource listing would be billed at every handshake whether or not a folder has one. A standalone design with no repo to follow can keep its own `guidance.md` in the folder; it resolves the same way.

**Sidecars.** Annotations are anchored to nodes within a screen and live at `screens/<screenId>.annotations.json`. Markdown notes are board-scoped at `boards/<boardId>.notes.json` — free-positioned by default, or carrying an `attachment` naming the frame, screen and node they anchor to. Empty arrays delete the sidecar on persist — the directory stays clean when there's nothing there. Codegen ignores both kinds.

## JSON schema (sketch)

### Screen

A screen is one composition: one responsive component tree. Its active provider
can render React components or semantic HTML and live server fragments.

```json
// screens/landing.json
{
  "id": "landing",
  "name": "Landing",
  "route": "/",
  "tree": {
    "$ref": "Card",
    "props": { "className": "p-6 md:p-12 lg:max-w-4xl mx-auto" },
    "children": [
      { "$ref": "Heading", "props": { "level": 1, "children": "Welcome" } },
      { "$ref": "Text", "props": { "children": "Get started in seconds." } },
      { "$ref": "Button", "props": { "variant": "default", "children": "Continue" } }
    ]
  }
}
```

`route` is optional: the app path the screen stands for. `velloo init`'s route scan fills it in for the screens it scaffolds, `update_screen { patch: { route } }` sets it later, and the canvas mount hands it to the host framework's router contexts — so a repository nav component highlights the item the real page would instead of falling back to `/`. A screen that is not a page (a component study, a flow step) leaves it off.

The route scan skips `__tests__` and `fixtures` directories. The sketchbook's page picker lists each route path once, keeping the first file found when several apps share a path.

A node is one of:

- `{ $ref: ComponentId, $id?, props?, children? }` — a real shadcn / velloo component
- `{ $snippet: SnippetId, $id?, args?, $extraClassName? }` — instance of a reusable subtree defined in `snippets/`. `$extraClassName` merges into the body's root element at render time
- `{ $param: ParamName }` — placeholder, valid only inside a snippet body; substituted at render time

**Stable ids.** Component and snippet-instance nodes may carry an optional `$id` — a stable anchor that survives sibling insertions and deletions. Ids match `/^[a-zA-Z][a-zA-Z0-9_-]*$/` and are unique within a screen tree (validated at persist time; conflicts surface as a typed `IdConflict` error). Agents address `$id`-bearing nodes via the locator form `"@id"` in any path-accepting tool (`update_props`, `move_node`, `remove_node`, `inspect`, `set_node_id`, …).

Inside snippet bodies, two control forms are recognized anywhere a value appears:

- `{ "$param": "name" }` — replaced with the matching arg value
- `{ "$if": "name", "then": <value>, "else": <value> }` — picks a branch based on truthiness of `args.name`

Props are JSON literals. No fixtures — props inline.

```json
// snippets/feature-card.json
{
  "id": "feature-card",
  "name": "Feature Card",
  "params": [
    { "name": "title", "type": "string" },
    { "name": "body",  "type": "string" },
    { "name": "icon",  "type": "string", "default": "Sparkles" }
  ],
  "tree": {
    "$ref": "Card",
    "props": { "className": "p-6 flex flex-col gap-3" },
    "children": [
      { "$ref": "Icon", "props": { "name": { "$param": "icon" } } },
      { "$ref": "Heading", "props": { "level": 3, "children": { "$param": "title" } } },
      { "$ref": "Text",    "props": { "children": { "$param": "body" } } }
    ]
  }
}
```

Snippet instances reference their library entry by id:

```json
{ "$snippet": "feature-card", "args": { "title": "Fast", "body": "Snappy by default." } }
```

Text that is a component's whole content lives in its `children` prop. Text written *beside* an element (`<li>Remote <a>Apply</a></li>`) is a **text node**:

```json
{ "$ref": "Box", "props": { "as": "li" }, "children": [
  { "$text": "Remote " },
  { "$ref": "Box", "props": { "as": "a", "href": "/apply", "children": "Apply" } }
] }
```

It renders as a bare DOM text node, with no wrapper element — the design's DOM is then the app's, and no selector in the app's stylesheet (`.jobs li span`, `:first-child`) can tell them apart. Having no element, it carries no path attribute of its own: its parent lists which of its children are text (`data-node-text="0"`), and the canvas runtime maps a click, a hover or a rect request onto the matching DOM text node by position. When a component writes text of its own around its children the mapping is ambiguous, and the text selects as its parent. `emit_code` prints it as JSX text.

A prop can also hold a **component type** — the component itself, not an element of it: Mantine's `<AppShell.Section component={ScrollArea}>`, MUI's `component={Link}`, an `icon={IconBolt}` a library renders itself. It is a value, never a node, and sits anywhere a prop value can (nested in arrays and objects too):

```json
{ "$ref": "AppShell.Section", "$repo": { "importPath": "@mantine/core", "exportName": "AppShell", "member": "Section" },
  "props": { "grow": true,
    "component": { "$type": { "$ref": "ScrollArea", "$repo": { "importPath": "@mantine/core", "exportName": "ScrollArea" } } } } }
```

The inner reference is a component node with no props, children or `$id`, so it resolves exactly as a `$ref` of that name would (`resolveNodeIdentity`: the app's component by `$repo`, else an extension, else the screen's library). `nodeShape` calls a `{ "$type" }` value `invalid`, so no node position takes one; the walkers that read prop values reach it through `mapComponentTypes` / `componentTypesIn` (`@velloo/schema`). The server render passes the registry's component (the app's own has no server render, so the prop is left off until the client mount); `serializeTree` turns it into `{ "$type": { "ref" } }` — a repository component by its `repoKey` — which `collectSerializedRefs` counts, so the canvas bundle brings the component in even when no element of it is on the screen, and the client interpreter hands over the registered component; `emit_code` prints it bare (`component={ScrollArea}`) and imports it like an element; `get_screen { mode: "jsx" }` prints it the same way, and `compose` reads it back.

### Board

A board is one infinite canvas. It holds **frames** — placements of screens at chosen sizes and positions — and **groups** that visually tag related frames. Each board persists as `boards/<id>.json`; a folder typically has several. In the sidebar, boards are filed into **board groups** — areas of work, defined once in `config.boardGroups` and referenced by `Board.group` — which is a separate level from a board's own frame groups.

```json
// boards/marketing.json
{
  "id": "marketing",
  "name": "Marketing",
  "frames": [
    {
      "id": "f-landing-desktop",
      "screen": "landing",
      "x": 100, "y": 100,
      "w": 1440, "h": 900,
      "label": "Desktop",
      "group": "marketing"
    },
    {
      "id": "f-landing-mobile",
      "screen": "landing",
      "x": 1620, "y": 100,
      "w": 390, "h": 844,
      "label": "Mobile",
      "group": "marketing"
    },
    {
      "id": "f-signup",
      "screen": "signup",
      "x": 100, "y": 1100,
      "w": 1440, "h": 900,
      "group": "marketing"
    }
  ],
  "groups": [
    { "id": "marketing", "name": "Marketing flow", "color": "#7C3AED" }
  ]
}
```

**A board can be a flow.** The optional `edges` array holds arrows between the board's own frames — `{ from, to, label?, state?, labelAt? }`, frame id to frame id, at most one per ordered pair (the pair is the arrow's identity, so it has no id). `labelAt` is layout only: where along the arrow someone slid its label on the canvas (0–1); no reader of the flow looks at it, and it is not an argument of the MCP tool. An arrow without `state` is a transition: `label` happens and the user is on `to`. An arrow with `state` says `to` shows the same step as `from` in that state — its loading, empty or error version — which is how the states of a step are expressed without a second tree per screen: they are separate screens, and the arrows group them. `deriveFlowSteps` (`@velloo/schema`) does that grouping for every reader; `flowEdgeProblem` is the one rule set every writer checks (both ends on the board, no self-loop, one state arrow into a frame, no loop of them), after `transitionsDrawnAsStates` has taken out the arrows that can only be transitions inside their step — a way back, a state said twice — so those are kept rather than refused. The field is absent on a board with no arrows, `persistBoard` drops any arrow whose frame is gone, and none of it emits. On the canvas (`flow-geometry.ts`, pure and shared with any viewer) the arrows of a board are routed together: arrows that meet the same side of a frame are spread along it so no two share a line, and an arrow is cut where it would cross a frame it is not an arrow of, with a bar at each edge, so it never lies over a screen. Arrows are a spec the canvas draws and `get_board { mode: "flow" }` hands to an agent, per the presentation-not-logic boundary.

Two frames pointing at the same screen always render the same underlying tree at different sizes — that's the single sync model. There is no per-frame override of the tree. Visual treatment in the canvas (linked badge, shared group color, hover highlight on siblings) makes the shared-screen relationship obvious at a glance, especially when screens are intermixed on the board (pricing + signup + landing-mobile + landing-desktop).

Frames are freely resizable. Snap-to-viewport-preset (mobile / tablet / desktop) is a UI affordance, not a data constraint — the underlying `w`/`h` is just a number.

**Themes attach to boards, never to screens or frames.** A theme is a property of the *viewing context*, not of the content: a screen's tree references semantic tokens (`bg-primary`, `text-muted-foreground`) and is theme-portable by construction. A board may pin a named theme via its optional `theme` field (absent = the folder default); every frame on that board renders with it. The same screen framed on two differently-pinned boards renders in both palettes with edits syncing to both — the mechanism behind side-by-side theme candidates. This mirrors the viewport rule (a frame property, not a screen property) and deliberately contrasts with `screen.library`, which *is* per-screen because a library changes what the tree's `$ref`s mean (content), whereas a theme only changes how its tokens bind (context). Server-side capture tools (`screenshot`, `compare_to_url`) resolve the same way the canvas does: explicit `theme:` arg, else the hosting board's pin (`pinnedThemeForScreen` — conflicting pins across hosting boards are an error, never a guess), else the folder default.

### Config

```json
// .design/config.json
{
  "schemaVersion": 3,
  "toolVersion": "0.1.0",
  "folderId": "9f2c1a7e-4b3d-4f7e-a1c2-0d9e8b7a6f5e",
  "libraries": {
    "shadcn": {
      "id": "shadcn-upstream",
      "version": "2026.09.03",
      "source": "binary",
      "componentsPath": "binary"
    },
    "marketing": {
      "id": "none",
      "version": "0.1.0",
      "source": "binary",
      "componentsPath": "binary"
    }
  },
  "defaultLibrary": "shadcn",
  "extensions": {
    "DataTable": {
      "importPath": "@/components/data-table",
      "category": "ui",
      "description": "Sortable, paginated table",
      "props": [
        { "name": "data", "type": "any[]", "optional": false, "control": "string" },
        { "name": "sortable", "type": "boolean | undefined", "optional": true, "control": "boolean" }
      ],
      "origin": "agent"
    }
  },
  "viewportPresets": [
    { "name": "Mobile", "w": 390, "h": 844 },
    { "name": "Tablet", "w": 768, "h": 1024 },
    { "name": "Desktop", "w": 1440, "h": 900 }
  ],
  "defaultScreen": "landing",
  "defaultBoard": "marketing",
  "codegen": { "componentsAlias": "@/components/ui" }
}
```

The `libraries` map declares every library this folder uses; each screen pins one via its own `library` field. `defaultLibrary` names the entry used when a screen doesn't specify. Both are required — the pre-v2 single-library shape no longer parses; `velloo upgrade` migrates old folders on disk.

The `extensions` map holds user-declared custom components — agent-registered via the `add_extension` MCP tool. Each entry records the bare `importPath` codegen emits, a hand-authored prop schema, and an `origin` tag (`"agent"` or `"manual"`). Extensions are folder-global: every screen in every library sees them. An extension id shadows the library component of the same name — `resolveNodeIdentity` (`@velloo/provider`) is where that ordering lives, so the canvas and `emit_code` resolve it identically.

`source` is an enum answering "where do the components live" — `"binary"` (shipped with the velloo binary), `"cache"` (`~/.velloo/…`), or `"in-repo"` (the user's app folder). New shadcn folders are `in-repo`: `componentsPath` points at the parent of `ui/`, and the browser canvas consumes supported files there directly. The embedded snapshot remains the SSR and per-component fallback source, not the configured library location.

`folderId` (optional) is the folder's stable cloud identity (a UUID) — published share links carry it so any clone of the folder finds its links and comments. Meaningless until the folder first touches velloo-cloud.

`defaultBoard` + `defaultScreen` are optional hints the canvas uses on first load. `codegen.componentsAlias` lets the design folder declare the import prefix `emit_code` should suggest (`@/components/ui` for Next.js, `~/components/ui` for Astro, etc.).

## Runtime architecture

```
┌─────────────────────────────────────────────────────┐
│  Global CLI (npm package or standalone archive)     │
│  ┌──────────────────────────────────────────────┐   │
│  │ Pre-built canvas (static React app)          │   │
│  │ ComponentProvider loader + default shadcn    │   │
│  │ Embedded Tailwind v4 (canvas concern)        │   │
│  │ Tiny HTTP server (canvas + MCP)              │   │
│  │ JSON read/write, codegen, theme export       │   │
│  └──────────────────────────────────────────────┘   │
└────────────────┬────────────────────────────────────┘
                 │ operates on
                 ▼
┌─────────────────────────────────────────────────────┐
│  Design folder (anywhere on disk)                   │
│  ┌──────────────────────────────────────────────┐   │
│  │ Screens, snippets, theme, annotations (JSON) │   │
│  │ Boards (frame layout + per-board notes)      │   │
│  │ Config (tool + library declaration)          │   │
│  └──────────────────────────────────────────────┘   │
└─────────────────────────────────────────────────────┘
```

One **persistent canvas daemon per folder**, with two thin clients attaching to it:

- **The daemon** = canvas (HTML/JS UI) + HTTP MCP + the authoritative in-memory state + watcher, one detached background process per design folder, keyed by the folder's realpath. Binds the port it last ran on (`.design/cache/port.json`, written after every successful bind), else `:7300`, else a port derived from the folder's path in `7310–7399`, else any free port — so a folder keeps its URL across restarts and a canvas tab left open reconnects. Records `{ pid, canvasUrl, mcpUrl, ports }` in `.design/cache/runtime.json`. Persistent — it outlives any session and self-exits after 5 min idle (no canvas tabs and no agents).
- **`velloo run`** ensures the daemon (spawning a detached one if needed) and stays in the foreground on a TTY with keys to background (`b`), stop (`q`), or open the browser (`o`). `--open` opens the browser immediately. `--background` (or a non-TTY) returns to the shell and leaves the daemon running. `velloo stop` / `velloo status` manage daemons: a bare `stop` takes the one canvas running for the current directory, and asks when there are several or none there (`--select` always asks).
- **`velloo mcp`** is the agent-facing entry — **stdio by default**: it ensures the daemon and *proxies* the agent's stdin/stdout JSON-RPC to the daemon's HTTP MCP. So N agents for a folder share one daemon (one writer, one canvas URL). `--http` prints the daemon's `StreamableHTTPServerTransport` URL for clients that dial instead of spawning. Each connection independently selects `guided` (default) or `full` with `--surface`; both carry the whole operation catalogue.

**Which design?** Every design-taking command resolves through one path (`packages/cli/src/design.ts`), and it reads **only the directory the command runs in** — nothing above it. A design's **name lives in its own `.design/config.json`** (`name`, schema v4); nothing else names it. A directory's **`velloo.json`** lists where that project's designs are (`{ "designs": ["velloo", "brand"], "defaultDesign"?: "velloo" }`, a pure location list — the pre-v4 `{ projects: { name: path } }` map still reads, and `velloo upgrade` rewrites it after copying each key into its folder's config). An explicit arg wins: a design name from this directory's `velloo.json`, a design folder, or a `velloo.json` file or the directory holding one. Without an arg: the design folder you are standing in, else this directory's designs — the only one, then `defaultDesign`, then an interactive picker (TTY only) or an error listing the names; `velloo mcp` instead opens the first by name and flags the pick as arbitrary. With no `velloo.json`, `./velloo` is the one convention left. `velloo init` makes the directory it runs in a project: it names the design (`chooseDesignName`: after its folder, or — for the default `velloo` folder, which says nothing — after its app's package name, else the app's directory), refuses a name the project already has, and lists it in that directory's `velloo.json`, creating the file when absent. Nested projects are independent — `init` in `app/` and again in `app/admin/` gives each its own `velloo.json` and designs, and neither sees the other's. A design folder outside the project is never a manifest entry: it is a **local design**, recorded only under `~/.velloo/designs/.locations/` for that exact directory and merged into its names. Code that starts from a design rather than a directory (a rename, the daemon's session) finds the `velloo.json` that actually lists the folder. Reading lives in `packages/server/src/designs.ts` (`findDesigns`, `designsFor`, `pickDesign`) because the daemon needs it too; writing stays in `packages/cli/src/manifest.ts`. A committed manifest can never point Velloo outside its repository — see `docs/external-local-design-folders.md`. Each design still gets its own daemon.

Every MCP surface dispatches to the same registered native handlers, and agent edits and human edits remain operationally identical. Surface selection changes only which schemas are advertised and whether calls pass through the guided façade; there are no separate mutation code paths.

### The cloud surface: who owns the credential

The canvas shows the signed-in account, signs in, and publishes boards — but **`@velloo/server` never reads `~/.velloo`**. It stays credential-blind so an embedder can host the canvas without inheriting the CLI's identity. Everything it needs is *injected* into `createServer` by the daemon (which is the CLI, and does own `~/.velloo`).

The server *does* call velloo-cloud — `generate_asset`, `list_comment_threads` (its `shared` scope refreshes threads left on published links), `send_feedback` — but only ever with an injected `CloudAuth`, and never with a credential it went looking for. `CloudAuth` carries both a boot-time `token` and an optional `resolveToken()`; every call goes through `currentToken(cloud)`, which prefers the live read. That matters because the daemon snapshots the credential once at startup: without it, a user who signs in *after* hitting the paywall stays logged out to the MCP tools until they restart the server — exactly the flow a metered feature provokes. A `resolveToken` that throws (a credentials file mid-write) falls back to the snapshot rather than failing a call the old token could still serve.

The two canvas-facing capabilities are injected the same way:

- **`CanvasAuth`** (`packages/cli/src/daemon/canvas-auth.ts`) backs `GET /api/auth/status` and `POST /api/auth/login[/cancel]`. Status carries the account's email, display name, and plan (a `GET /v1/me`, cached 60s because the canvas polls) plus a `verified` tri-state: `null` when unknown, `false` when the cloud rejected the stored token — an expired credential still names its account rather than silently reading as signed out. Sign-in is the OAuth device flow, which can't finish inside one request: `beginLogin` returns as soon as there's a user code to display and leaves the polling loop running, writing the credential on success; the canvas watches `login` for the outcome.
- **`CanvasPublish`** (`packages/cli/src/daemon/canvas-publish.ts`) backs `/api/publish`. Because publishing takes tens of seconds, the server holds a **`PublishRunner`** (`packages/server/src/publish-run.ts`) — one run per folder, rejecting a concurrent `POST` with 409 — and the canvas polls `GET /api/publish/status` for the step, capture counter, and warnings, then the share URL. The same interface serves the account's existing links (`GET /api/publish/published`, `DELETE /api/publish/published/:slug`), which go straight to the cloud rather than through the run state: nothing is rendered, so there is no long job to poll. Two failures leave the runner as data rather than a sentence — `signInRequired` and `boardLimit`, the plan's cap on simultaneously published boards — because both are the user's to clear and the canvas answers them with a screen instead of red text.

An agent never starts a publish. `request_publish` files a **`PublishRequest`** (`packages/server/src/publish-request.ts`) and broadcasts `publish-request-changed`; the canvas opens its Publish dialog filled in from `GET /api/publish/request`, and the run starts from the person's click there, whose `POST` names the request so the agent can read how it ended (`publish_status`). An MCP permission can't stand in for that click: the Agent tab approves every Velloo tool in advance, and through `call_velloo` a publish would share its permission with `compose`. Closing the dialog declines the request, a sign-in on the way comes back to it, and one nobody answers in half an hour expires.

Both routes degrade rather than break when nothing was injected: status reads as signed out, and a publish attempt answers 503 instead of pretending.

The publish pipeline itself lives in `packages/cli/src/publish/core.ts` and is shared verbatim by `velloo publish` and the canvas — one `publishDesign(cloud, pipeline, request, report)` emitting progress events that the command prints and the runner stores. The daemon lends it a **`PublishHost`** (its own loaded folder, resolved providers, and warm Tailwind JIT), so an in-canvas publish reuses the daemon's render pipeline instead of standing up a second one. Browser lifecycle stays with the caller: the one-shot command closes the pooled browser, the long-lived daemon keeps it.

## Component sourcing

Components come from the **active component provider** (`@velloo/provider`). The design folder doesn't ship a `components/` directory.

The provider contract is `FrameworkAdapter` (`packages/provider/src/adapter.ts`) — a base
`ComponentProvider` (id, version, componentsDir, styleEntryPath, registry, loadManifest)
plus optional capabilities an adapter takes over from the defaults:

```ts
interface FrameworkAdapter extends ComponentProvider {
  styleChannel?/styleChannels?      // the native styling channel(s): tailwind-classname | sx | style
  registryForChannel?(kind)         // per-channel runtime registry (none: Tailwind vs inline)
  catalog?()/installComponent?()    // component catalog with installed-status + per-component install
  renderPass?(theme, dark)          // SSR provider wrapping + critical CSS (MUI: emotion)
  codegenModule?                    // the package its components import from ("@mui/material")
  themeToNative?(theme, dark)       // velloo tokens → the framework's theme options POJO
  themeModule?                      // module shape for the native theme artifact (imports + factory)
  canvasBundleSpec?                 // per-screen exact/adapted/fallback browser sources
  mcpIntro?(channel)                // framework framing prepended to the MCP instructions
}
```

The renderer, the Tailwind JIT, MCP discovery, codegen — every consumer reads through this,
resolved **per screen** (`providerForScreen`). The server registers one factory per id in
`packages/server/src/providers.ts`. **The full authoring walkthrough — every registration
point for a new framework — is `docs/providers.md`.** Host/app components that exist only
in the user's codebase are not providers: a node carries `$emitAs` and codegen emits the
real import (the design-time render approximates with primitives).

Components are not put on disk in the design folder: two `button.tsx` files in the repo (one in the design folder, one in `apps/web/`) would make the source of truth unclear to AI agents. The provider abstraction keeps the design folder pure data while still letting different libraries take the active slot.

### The shadcn provider

**`shadcn-upstream` is the shadcn provider** — the default for new folders, and (since design-folder format v2) the only user-facing shadcn library id; the config shim migrates older `shadcn-react` folders to it. It is a fail-safe hybrid with a real-source first path. Server SSR uses `@velloo/shadcn-snapshot` so every folder can open offline. The browser canvas then collects only the screen's referenced ids and builds a mixed registry: client-safe host `components/ui` files are compile-checked and selected as `exact`; portal/state-heavy families use explicit `adapted` snapshot sources; missing or broken files use `fallback` sources independently. Velloo helpers participate in the same registry, compound children survive because the entire serialized tree is mounted once, and aliases resolve against `config.hostApp`. Source-directory changes invalidate the bundle and Tailwind JIT. A bounded host-manifest pass adds common CVA variants and explicit props to discovery. `component_status` and `/api/canvas/status` report the chosen fidelity and preflight errors rather than treating a visible fallback as exact. The snapshot package remains internal; its `id: "shadcn-react"` is a self-identity string only.

The whole-screen mount deliberately yields to `render:"live"` extension screens, because a
live island owns its SSR marker. Live islands remain the opt-in path for dynamic leaf
components such as charts; they are not how ordinary shadcn library components render.

The registry ships 54 shadcn families — all but eight of the `registry:ui` entries upstream publishes for the Radix base, each omission carrying its reason in the vendoring catalog (Accordion, Alert, AlertDialog, AspectRatio, Attachment, Avatar, Badge, Breadcrumb, Bubble, Button, ButtonGroup, Calendar, Card, Carousel, Chart, Checkbox, Collapsible, Combobox, ContextMenu, Dialog, Direction, Drawer, DropdownMenu, Empty, Field, HoverCard, Input, InputGroup, Item, Kbd, Label, Marker, Menubar, Message, NativeSelect, NavigationMenu, Pagination, Popover, Progress, RadioGroup, ScrollArea, Select, Separator, Sheet, Skeleton, Slider, Sonner Toaster, Spinner, Switch, Table, Tabs, Textarea, Toggle, ToggleGroup, Tooltip) — which expand to 281 exported components once parts are counted, plus the 11 framework-neutral Velloo helpers from `@velloo/helpers` (`<Box>`, `<Divider>`, `<Gradient>`, `<Heading>`, `<Icon>`, `<Image>`, `<Layer>`, `<Placeholder>`, `<Prose>`, `<SVG>`, `<Text>`) — the helpers every other provider also reuses.

`scripts/vendor-shadcn/` pulls those from upstream's registry, and the snapshot target's `adapted` set names the ones that can't be taken verbatim, skipping them on a routine pull so a re-vendor can't silently revert a shim. Overlay components (Dialog, AlertDialog, Sheet, Popover, DropdownMenu, ContextMenu, Menubar, HoverCard, Combobox, Drawer, Select, Tooltip, Sonner) have their Portal swapped for an inline pinned-open `<div>` — see the snapshot's `canvas-portal.tsx`. Form controls (Input, Textarea, Checkbox, Switch, Slider, ToggleGroup) and collapsible containers (Accordion, Collapsible) promote a handler-less controlled prop to its uncontrolled equivalent, since a design ships `checked` / `value` / `open` with nothing to change them. Calendar takes an ISO date string where react-day-picker wants a `Date`, because a design carries JSON; Chart stays on echarts because recharts renders nothing under static SSR.

### One pipeline, two targets

Both copies come out of `scripts/vendor-shadcn/`, and the pin lives there too: `SHADCN_PIN` names the registry style (`radix-nova`), the CLI release whose `dist/tailwind.css` the components are written against (`4.21.0`), and the date of the pull (`2026.09.30`). A pull *stamps* those into each target's package.json as `shadcnStyle` / `shadcnCliVersion` (and, for the snapshot, which reports it as the provider version, `snapshotVersion`), so the two can no longer be moved apart by hand — they used to carry their own pins and drifted a full style, the snapshot on radix-nova at 55 components while the chrome sat on new-york at 21, which left every family the pull added unavailable in the product with nothing failing. `bun run vendor` pulls both; `--target=snapshot|chrome` narrows to one, and is refused while any target's stamps disagree with `SHADCN_PIN`, so a bump can only land as a pull of both. Every target is planned — fetched, checked, rendered — before anything is written, so a pull that fails on the second target has not already moved the first. The upstream provider's `version` reflects the date its cache was fetched, defaulting to the snapshot's date.

`targets.ts` holds the two descriptors side by side, which is where the differences are readable rather than reconstructed. Each declares a complete `catalog` — every id it writes, checked against the registry index so a family upstream adds cannot go unnoticed — and a `skipped` map giving a reason per omission, plus its own import rewrites, `"use client"` handling, `adapted` set and compile patches. Both lists are checked against the index in both directions, so an id upstream drops or renames fails the pull too, and a compile patch may only target a verbatim file — an adapted one is never pulled routinely, so its fixes live in the file with the rest of its divergence. `registryDependencies` are resolved and *checked* against the catalog rather than silently expanding it, so the set on disk is the set declared and a file nobody declared is reported as an orphan. A component whose npm dependencies aren't installed is never written verbatim — that would compile-fail far from the pull that caused it — so adding Calendar (react-day-picker) or Command (cmdk) to the chrome stays a deliberate dependency decision. The chrome carries 37 of upstream's 63 families and the snapshot 55; every id in neither is in that target's `skipped` map with its reason, so the two sets are decisions rather than accidents.

The IDE chrome's copy at `packages/canvas/src/components/ui/` is the real shadcn: no canvas-safe rewriting, so its overlays keep real Radix portals, its dialogs open and close and its Sonner toaster is live. Its `adapted` set is meant to stay near-empty — where the snapshot's divergences *are* its contract, one here is a bug or an accessibility fix upstream hasn't taken, so a wrapper in `src/components/` is nearly always the better answer. Three files today: Slider, which moves `aria-label` onto the thumb where Radix puts `role="slider"` and adds a `tone` for a control showing an inherited value; Sonner, whose upstream Toaster reads `next-themes` where the canvas owns its own dark mode; and DropdownMenu, which portals its SubContent out of the parent Content whose `overflow-y-auto` would otherwise scissor every submenu away. Two others (Select's `size`, DropdownMenu's icon sizing) stopped being divergences at the 2026.09 pull because upstream shipped them. The canvas takes no dependency on `@velloo/shadcn-snapshot` or `@velloo/helpers`, and `scripts/__tests__/vendor-shadcn.test.ts` holds that line along with the catalogs, the stamps, and the inline-versus-portalled split.

Both entry stylesheets also have to define the `cn-*` classes the registry's sources *reference* but upstream doesn't *distribute* — they live in the shadcn.com app's own `globals.css`, the same leak that puts `IconPlaceholder` in the source. An undefined one is inert rather than broken (a menu that isn't frosted, a heading in the body face), so a test in each package asserts every `cn-*` a component uses is defined.

At that size the catalog needs structure to be usable, so `build.ts` also derives two browsing fields per descriptor from the vendored file: `group`, the shelf (`src/groups.ts` maps file → one of `@velloo/provider`'s `COMPONENT_GROUPS`), and `family`, the compound root — `FieldLabel`'s is `Field`, which is what tells a reader the two are not peers. Both the canvas Library shelves and `list_components`' default index are projections of those fields, so neither keeps its own list of ids; the manifest test fails if a vendored family is neither grouped nor explicitly listed as ungrouped. `src/notes.ts` adds the usage notes that name a component in place of a hand-rolled `Box` stack, which is the difference between shipping a `Field` and shipping a div that looks like one.

### Tailwind is a canvas concern, not a provider concern

**Tailwind is JIT-compiled at server runtime** against the active provider's `componentsDir` + the shared `@velloo/helpers` sources + the design folder's screens. Any utility Tailwind supports renders, including arbitrary-value classes. Tree writes, `screenshot` and `emit_code` answer "does this candidate compile under the active JIT?" through their `diagnostics` (`tailwind/invalid-class`, `tailwind/undefined-var`), so a `shadow-[…]` / `bg-[…]` form that doesn't compile is flagged at the node that uses it.

Tailwind v4 stays embedded in the velloo binary regardless of which provider is active. Per-instance styling goes through the screen's **style channel** (`update_props`'s `style`): Tailwind `className` for shadcn/no-lib, an `sx` object for MUI, an inline `style` object for none/none — authored natively at design time, never translated at emit time. Codegen serializes whatever the channel holds (`className="…"` / `sx={{…}}` / `style={{…}}`). The provider declares its own `@theme` block via `styleEntryPath`; it does not bring its own Tailwind major.

### Customizing components

How do users customize when the components are baked in?

- **Per-instance styling and props** (`update_props`'s `style` and `propPatch`) handle most needs.
- **Snippets** are the supported "your version of a primitive" layer. A snippet wraps one or more components with typed params; every instance stays in sync.
- **Repository components** are the app's own components — a package it depends on (Mantine, a private design system) or its own `components/` — rendered for real as normal nested nodes. See "Repository components" below.
- **Host-app extensions** remain for the opt-in leaf case: the folder declares the component's import path and prop contract, and the canvas bundles that real component as a visual-only live island.

### Editing a snippet body

Snippet bodies are first-class editable surfaces — both in the canvas's snippet editor view and through MCP. The mutation layer treats any `screenId` prefixed with `snippet:` as a virtualized screen whose tree is the snippet's body; tree mutations route persistence back through `persistSnippet` and broadcast as `snippet-changed`. From an agent's perspective, `update_props({ screenId: "snippet:feature-row", path: [0, 1], propPatch: { className: "..." } })` works exactly like a screen edit. From the canvas's perspective, the Inspector targets the virtualized screen id and the same `mutate.updateProps` / `mutate.applyClasses` / `mutate.addNode` flows that drive board editing.

The renderer ships two snippet routes: `/api/render/snippet/:id` wraps the snippet in a centering Card with padding for library previews (used by masonry tiles + the Library Detail page); `/api/render/snippet-body/:id` renders the body *without* a wrapper, substituting `$param` refs in prop positions with their defaults and leaving `$param` nodes in child positions as visible Badge placeholders. The second route's iframe-reported click paths match the body's on-disk path space exactly, which is what makes Inspector-driven edits land on the right node.

### Stateful components

Stateful components (Sidebar, Toaster, Form-with-submit) get explicit **design-mode behavior** declarations: most are placeable with stub providers; a few are documented as not-renderable in canvas. These declarations live in the manifest (embedded alongside the components).

### Framework adapters

Velloo is framework-native: the `ComponentProvider` is a **`FrameworkAdapter`**. MUI ships as a native React adapter (real `@mui/material`, emotion SSR, `sx` styling, `createTheme` codegen) alongside shadcn and no-framework. The HTML/htmx adapter renders semantic `Html` nodes styled by the app's own stylesheets (copies the design keeps, never the running app), and emits native HTML for server templates. React frameworks must satisfy the canvas-safe contract (MUI's overlays are inline-shimmed for design mode). Frameworks without an adapter (Mantine, NextUI, …) use the no-framework provider for Velloo's own primitives; their components are repository components.

### Repository components

An adapter decides styling, theme projection and codegen idiom for a library it knows. It no longer decides which components can appear: the **repository catalog** (`packages/server/src/repo/`) lays the components the app actually renders over whatever provider the folder uses.

- **Discovery** (`discover.ts`) starts at the app's entries and routes (Vite `index.html`, `src/main.*`, Next `app/**/page`, `pages/**`, …), follows local imports and barrels, and records every JSX element whose binding is a direct dependency or the app's own source — never walking `node_modules`, never running code. Unused package exports never appear; server-only modules are skipped; modules an adapter owns (`@mui/material`, the shadcn `ui/` dir — `FrameworkAdapter.ownedModules`) are left to it. `hostApp.components.include/exclude` bound it explicitly.
- **Extraction** (`declarations.ts`, `stories.ts`) reads `<Name>Props` from the host's declarations (packages' `.d.ts`, local `.tsx`) with literal unions, `@default` and JSDoc; compound parts from `staticComponents` and usage; preview states from Storybook `args` and the app's own call sites. `repo-components.json` in the design folder overrides and reports what went stale.
- **Identity** is `ComponentNode.$repo` — `{ importPath, exportName, member?, app?, proxy? }` — while `$ref` stays the JSX name. A catalog id that collides with a provider component is qualified (`Mantine.Button`); the node carries identity, so which component renders is never a registry-order question. `$emitAs` still loads unchanged.
- **Runtime**: SSR draws a repo node as its proxy snippet or a labelled frame; the canvas client-mounts the screen (`live/canvas-bundle.ts`) with each repo key resolved from identity alone, inside the **preview entry** — `preview.tsx` in the design folder, else a framework recipe's default. Each component falls back on its own (proxy or frame), with a stable diagnostic code (`resolve-failed`, `compile-failed`, `server-only`, `render-threw`, `missing-provider`, `missing-export`, `unstyled`); a helper with no browser source is drawn from its server render inside the mount. The app's own stylesheets that use Tailwind syntax (`@tailwind`, `@apply`, `@theme`, `@utility`) are expanded first by Velloo's Tailwind against the app's `tailwind.config` (`styles/host-stylesheet.ts`), emitting only the sheet's own rules — Velloo's JIT owns preflight, utilities and theme variables; a sheet it can't expand loads as written and `preview_status` names it. Canvas, screenshots, compare, snippet previews and publish previews share `screenMount`/`makeCanvasBundle`; the one-shot CLI captures (`velloo export`, `velloo render`) get the same mount plus a bundle route from `repo/capture-mount.ts`, and their live-island bundle, from `loadPipeline` — they have no daemon to serve either.
- **The app's stylesheet** (`repo/app-stylesheet.ts`): the sheets the preview entry imports are also built to text — imports inlined, Tailwind syntax expanded, fonts and images beside a sheet or under `public/` as data URIs — and placed last in the head of every server-rendered document. A screen of plain markup written against the app's classes is therefore styled without anything mounting, and a standalone export carries the sheet.
- **Recipes** (`repo/recipes/`) are the small built-in form of a preview entry for a popular library: default wrapper and stylesheet, Velloo-token → native theme mapping, overlay adaptations, declared style props, a stylesheet probe that turns "rendered without its CSS" into `unstyled`, and agent notes. The contract is `FrameworkRecipe` in `@velloo/provider` (the public tier beside `FrameworkAdapter`); which recipe applies is decided by what a component's own host app resolves, never by the folder's adapter, so theme projection and adaptations are per component source — a Mantine app in a MUI folder gets both themes. Mantine is the first.
- **Codegen** prints a repo node as itself with its authored props and children and returns `repoImports`; nothing is translated into another styling system.
- **Trust boundary**: repository code runs only in the user's local browser. Publish mounts each screen that uses the app's components there and uploads the resulting DOM (`frozenScreens`) beside the app's stylesheet (`appStylesheets`) and the preview PNGs; the cloud shows that markup and never executes app code. A share is the canvas's picture; a component that could not be mounted at publish time falls back to its proxy, and one with no proxy stops the publish: neither the CLI nor the cloud takes a bundle that would show a frame (`@velloo/protocol/publish-coverage`). A picture of a design never has the editor in it: every capture drops the canvas's own scroll thumb (`settleForCapture`), or `compare_to_url` would count a grey bar against a design that has none.

## Theme model

Unified tokens (single source) → adapters per framework.

- **Token tree:** colors, typography (font family roles + **typesets**), spacing scale, radius, shadows.
- **Typesets:** typography is three rhythm controls (`size` / `leading` / `flow`) plus font roles, not a hand-listed scale. The h1–h6 / body / lead / small / caption ladder derives from them through the one ratio table in [`@velloo/schema/typeset`](../packages/schema/src/typeset.ts). That module has two output modes over the same ratios — CSS custom properties (`typesetCss`, for every channel that renders through a stylesheet) and concrete numbers (`typesetScale`, for the native framework themes that get serialized into codegen artifacts) — so the canvas, the emitted CSS, the MUI/antd/chakra themes, and the `Heading`/`Text` components cannot drift apart. `set_theme`'s `typeset` channel is the MCP surface; `Prose` wraps a content region in a `.typeset` (optionally a named preset).
- **Shadcn adapter:** maps tokens to shadcn CSS-variable conventions (`--primary`, `--primary-foreground`, …).
- **Color generation:** OKLCH lightness scales for accessibility — *not* HSL.
- **Theme operations** are MCP tools; the agent is the primary author of themes (`set_theme` for tokens/fonts/typeset/customCss and palette reseeding, `import_theme` — from a stylesheet or a DESIGN.md — and `score_theme_contrast`).
- **Preset library** ships 12 curated presets — `default-light`, `default-dark`, `violet`, `emerald`, `amber`, `rose`, `indigo`, `ocean`, `slate`, `forest`, `sunset`, `plum`. Each is a complete token tree so `set_theme { from: { preset } }` swaps wholesale.
- **Contrast scoring** is built in: `score_theme_contrast` returns ratio + tier (`AAA` / `AA` / `AAlarge` / `Fail`) for every salient pair (`foreground/background`, `primary/primary-foreground`, etc.). The canvas's theme panel renders this inline.

`velloo theme export --to ./apps/web/` writes `tailwind.config.ts` and `globals.css` in **diff mode** — shows changes, user applies manually. Never auto-overwrites user files. `--format design-md` emits a Google Labs `DESIGN.md` instead, through the same diff path.

## Codegen (agent-consumed)

`emit_code` produces a structured JSX-shaped intermediate representation intended for the user's AI agent to read, not for the user to paste into their app. The agent reads the emit alongside the user's existing app code, conventions, and routing, and writes the real file in the user's style.

What `emit_code` produces (per screen):

- JSX-shaped representation using the screen library's own identifiers (`<Button>`, `<Card>`, antd's `<Typography.Title>`) and the style channel's values verbatim from the design
- A provisioning plan for what the JSX names: `componentsToInstall` for a library that ships components as files (shadcn's registry items), `packagesToImport` for one the app installs whole (`@mui/material`, `antd`), and `helpersToMaterialize` for what the app has to supply itself — the velloo composition helpers that carry real runtime logic, and any framework component whose manifest names neither a unit to install nor a package
- Snippets emit as named subtrees with typed parameters — the agent decides whether to materialize them as real components in the user's app, or call `emit_snippet` for a per-snippet IR (PascalCase name, params, JSX body) and write each one as its own file
- Tailwind class consolidation (no duplicates, deterministic merge order on conflicts) is applied as an IR quality property
- No automatic import paths or prettier pass — the agent picks the right import path for the user's app (using `config.codegen.componentsAlias` as a hint) and runs the user's existing prettier/eslint as part of writing the file

The board layout (frame positions, sizes, groups) is **not** part of `emit_code` — it's canvas-only data. The agent emits one screen at a time and writes one file at a time, in the user's app structure.

Drift detection is cut for `emit_code` — there's no longer a "last emit" file in the user's app to drift from. It survives only as a guard for `emit_theme`, which still writes Tailwind config and globals directly. The `velloo theme export` CLI uses the same diff path and colorizes output for terminal display.

## Assets

The default path is **offline and free**: the agent authors SVG/raster art itself and stores it with `upload_asset` (writes to `assets/`, returns a `/assets/<name>` URL for `<Image src>`), or bulk-imports existing files by path with `import_assets`. Nothing here calls an external API, and a folder that never generates never leaves the machine.

`generate_asset` is the **one deliberate exception** — hosted, pay-as-you-go generation through velloo-cloud for the art an agent genuinely cannot author: photography, textured illustration, true vector logos, background removal. It is registered unconditionally (like the comment-thread tools), and every unavailable path — logged out, feature off, out of credits, cloud unreachable — returns an agent-facing message that names the free local alternative rather than failing.

The client carries **no model names and no prices**. The caller states an *intent* — `photo`, `illustration`, `graphic`, `icon`, `vector`, `mark`, `edit`, `cutout`, `upscale`, plus the pro `vector-fine` and `upscale-fine` — and velloo-cloud maps it to a model and a price. That seam is deliberate: upstream model quality and pricing churn constantly, so swapping the model behind `photo` must not require a velloo release. Only the intent *names* are a contract; an unknown one comes back as a 400 listing the live catalogue.

One call may return 1–4 variants (each charged), and `reference` feeds existing folder assets back in — as the subject for `edit`/`cutout`/`upscale`, or as style guidance for the text-to-image intents. Results land in `assets/` through the same `storeAsset` path as `upload_asset`, so a generated file is indistinguishable from an authored one afterwards. Generated SVG is sanitized server-side and re-checked locally with `svgLooksActive`, which **refuses** rather than repairs.

## Distribution

CLI-first, released on three channels (details in `RELEASING.md`):

```bash
npm install -g velloo                                    # canonical, every platform
curl -fsSL https://get.velloo.design/install.sh | bash   # macOS and Linux
```

- **npm.** The published `velloo` package is a small `launcher.cjs` plus the bundled CLI (`packages/cli/build.ts` inlines every `@velloo/*` package and pure-JS dependency). Its optional dependencies are the exact official `@oven/bun-*` platform packages, so npm installs the matching Bun binary with no install scripts and users never install Bun themselves. Only a handful of packages that must resolve from disk (Tailwind's compiler, `playwright-core`) stay external.
- **Standalone archives.** Each release also ships a `tar.gz` per macOS/Linux target holding the Bun binary and the app, with SHA-256 checksums. `install.sh` verifies them, installs under `VELLOO_HOME` (default `~/.velloo`) and links the command into `VELLOO_BIN_DIR` (default `~/.local/bin`).
- **Channels.** `stable` publishes npm, a `vX.Y.Z` GitHub release and `get.velloo.design`; `dev` publishes prereleases from `main`; `local` is `bun run cli:build` on a contributor's machine. The channel is baked in at build time and decides where update checks look. The version comes from the release tag — workspace `package.json` files stay at `0.0.0`.

What ships inside the CLI:

- The pre-built canvas (static React app)
- The embedded shadcn snapshot and helpers, so `velloo init` and rendering work offline
- The HTTP/MCP server, renderer and codegen
- Sample assets, skills and agent plugins

`velloo upgrade` updates the installation through whichever channel installed it, then migrates the design you are in. Headless Chromium for screenshots is a separate one-time download (`velloo browser install`).

## Why CLI-first (not desktop-first)

- Devs already trust the pattern: `gh`, `bun`, `tailwindcss`, `tsc`.
- Cross-platform free.
- Engineering tax of Tauri + Mac codesigning + Windows Authenticode + auto-update is real and burns weeks before the product exists.
- A desktop shell wraps the same engine later if and when the user pulls for it.

## Versioning and reproducibility

The design folder's `.design/config.json` records three version facts:

- `schemaVersion` — the on-disk format version, and the only one that gates loading. The loader refuses a folder on any other version: older folders are migrated **on disk** by `velloo upgrade` (ordered pure migrations in `@velloo/schema`'s `migrate.ts`; the command stops the folder's daemon, rewrites config + annotation sidecars + theme documents, then re-validates the whole folder); newer folders need a newer binary.
- `toolVersion` — the binary version that created (or last upgraded) the folder. Informational.
- `library.version` — the library version recorded at init. Informational.

The design content itself is plain JSON in git, so **git is the lock for design content** — a folder restores byte-identically from any commit, and only `schemaVersion` decides whether this binary can read it.
