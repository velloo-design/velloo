# MCP Surface

> Velloo's MCP tool surface for AI agents. Token-efficient by construction.

Designed for token efficiency: every tool is scoped, typed, and operates on small JSON, so each operation is a single structural mutation with predictable cost.

A typical screen is 30–80 nodes, ~2–4 KB of JSON. The agent can `get_screen`, plan multiple ops, and apply them in a tight loop with low token spend per turn.

## Connect Amp

Run `velloo connect --agent amp-global` to add Velloo to Amp's user settings in `~/.config/amp/settings.json`. For a workspace, run `velloo connect --agent amp` from the directory where you open Amp. Velloo updates the nearest `.amp/settings.json` up to the Git root, where it creates the file if needed. Outside Git, it uses the current directory. Approve the workspace server when Amp prompts you.

If Amp uses `settings.jsonc`, add the Velloo entry under `amp.mcpServers` manually to preserve comments. [Amp configuration](https://ampcode.com/docs/cli/settings)

## Tool surface

### The context budget

Velloo uses **server-selected progressive disclosure at initialization**. It does not use a `reveal_tools` tool or `tools/list_changed`: major agent clients index tools once at connect, so disclosure that needs the model or client to refresh the list is unreliable.

The session selects one immutable surface before the MCP handshake:

- **`guided` (default):** four stable tools — `read_velloo`, `call_velloo`, `run_velloo_plan`, and `operation_schema`. Calls dispatch to the exact native handler and schema; a validation or native failure returns the correction schema inline. `read_velloo` takes exactly the operations annotated `readOnlyHint` and `call_velloo` every other, so a host can tell a read from a change before the call: a person can allow `mcp__velloo__read_velloo` once and still be asked about every change. An operation sent to the other tool is refused with the call that takes it. The envelope itself is read leniently (`readEnvelope`, `mcp/surface.ts`): `arguments` left out, sent as JSON text, holding the whole `{ operation, arguments }` again, or with an argument beside it instead of inside. An argument given twice with two values is refused. When an operation's own arguments were rewritten, the result ends with an `ArgumentsRead` or `ArgumentsRenamed` block that names the documented form.
- **`full`:** every native tool is advertised directly, for clients and models that do better with conventional function schemas, and as the quality-control baseline.

Select with `velloo mcp --surface <mode>`. HTTP sessions carry the selection in the MCP URL query; stdio also accepts `VELLOO_MCP_SURFACE`.

**Both surfaces carry the whole catalogue, and that is deliberate.** An earlier iteration added four workflow profiles (`code-to-design`, `three-variants`, `local-comments`, `design-to-code`) that narrowed the operation set before the handshake. They were removed: a pre-session allow-list is a guess about which verbs a workflow needs, and three of the four guessed wrong against their own recipes — `code-to-design` forbade the `add_board` the bare-folder setup order calls for, `design-to-code` forbade the `compare_to_url` its recipe ended on, `local-comments` could not `remove_node` to honour "delete this button". Because the surface is immutable for the session, a blocked agent had no way back, and the open-comment-thread notice pointed at tools three of the four profiles had removed. Workflow steering belongs in a skill or a `velloo://guide/*` resource, where it can shape behaviour without amputating capability. A stale `surface=profile` URL or `profile=` query param still parses (mapped to `full`, and ignored, respectively) rather than failing the handshake.

What holds the remaining budget:

1. **Tool descriptions say WHAT and WHEN, in one or two sentences**, and name their guide. They do not carry manuals, and they do not restate what a field's own `.describe()`, an enum, or a guide already says. The check that keeps them honest: cut a sentence and ask what call an agent would now get wrong.
2. **Long-form guidance is an MCP resource** — `velloo://guide/{components,snippets,theme,boards,verification,porting,capture,extensions,art,comments}` — fetched on demand, so a session that never ports an app never pays for the porting manual.
3. **The guided boot instructions carry only the dispatch contract and selected recipe.** Full sessions retain the complete mental model for compatibility.

`bun packages/server/scripts/mcp-token-budget.ts` measures guided and full (instructions + wire schemas + the resource listing) and checks both budgets. Adding a paragraph to the instructions taxes every session forever — check whether it belongs in a guide or a tool description first.

### Shape rules

The surface holds itself to seven rules. Each replaced a contract that used to live in prose or a runtime check:

1. **One name per field.** `props`/`propPatch` were the same field under two names, aliased in both directions, so neither was canonical. `add_screen`'s `tree` and `compose`'s JSX set initial props; `update_props` takes `propPatch` (it patches).
2. **No dual forms.** `update_props` and `update_frame` take `patches` only — a length-1 array is the single-node case. The old single-or-bulk pair declared five optional fields where two combinations were legal, and rejected the rest at runtime with prose. `screenshot`/`compare_to_url` likewise take a `viewport` object, not a flat `w`/`h` that silently outranked it.
3. **Every `*Body` is a `z.strictObject`.** An undeclared argument fails loudly with the valid keys on every surface. This used to differ: MCP rewrapped shapes as strict at registration while `batch` and the HTTP routes parsed a lenient `z.object`, so the same typo was a hard error standalone and a silent no-op inside a batch.
4. **camelCase parameters, `list`/`get`/`add`/`update`/`remove` verbs, one noun per resource.** Every list returns `{ <resource>: [...] }`, never a bare array; every get returns the resource unwrapped.
5. **Mutual exclusion is structural, not prose.** `compare_to_url`'s `source` is a union of a live-URL branch and a stored-capture branch, with auth, settling and caching nested inside the URL branch — those four are meaningless against a capture, which arrives already authenticated and frozen.
6. **A schema states what an agent must choose, not what it must know.** The two are not the same, and conflating them is expensive. `batch` advertises its tool set as an enum but leaves `args` loose: a discriminated union over the real bodies was built and measured at **+3,800 boot tokens**, 19% of the surface, to restate eighteen schemas `tools/list` already carries — and it bought no correctness, since `runBatch` validates every entry against the same body and reports which tool and which field. The same test applies to tolerances: a locator accepts `"[0,2]"` at runtime but does not advertise it, because no agent should choose that spelling.
7. **One error shape, and every failure uses it.** A failure is `isError` plus a JSON `{ kind, … }` — never prose, never an `{ ok: false }` body that an agent reads as success. `mcp/__tests__/tool-policy.test.ts` sweeps the surface for it. (A JSON-RPC `-32602` from the SDK's own argument validation is a protocol error, not a tool result, and is outside this rule.)

### Annotations and output schemas

Every registered tool carries MCP behavioural annotations, classified in one table — `mcp/tool-policy.ts` — and applied by patching `registerTool` once, before any tool registers (the same hook that rewraps input shapes as strict). ~26 tools are pure reads, so a host can auto-approve them and prompt only on writes. The table states only what differs from the MCP defaults (`readOnlyHint: false`, `destructiveHint: true`, `idempotentHint: false`, `openWorldHint: true`) — an omitted hint is not a missing hint, and every byte is paid by every session. `tool-policy.test.ts` fails in both directions: a registered tool with no classification, and a classification for a tool that no longer exists.

`outputSchema` (plus `structuredContent`) is declared only by the four tools an agent reads as *data* rather than as confirmation: `find_nodes`, `list_components`, `emit_code`, `compare_to_url`. Each schema is a `looseObject`, since the SDK validates `structuredContent` and an unexpected field must never turn a good result into a protocol error. The bar for adding one is that the tool's description gets *shorter* because the schema now says it. `screenshot` deliberately has none: its result is a five-way union (baseline established / no visual change / cropped diff / full diff / plain capture) whose branches share almost nothing.

### Resources

| URI | Carries |
|---|---|
| `velloo://guide/components` | Box vs Card, children arrays vs the children prop, inline runs, icons, raw CSS |
| `velloo://guide/snippets` | Params, node slots, `$if`, structural variance, the edit recipes |
| `velloo://guide/theme` | Tokens, presets, fonts, the type ladder, importing an app's stylesheet |
| `velloo://guide/boards` | Frames vs viewports, sidebar groups, archived boards, board-pinned themes |
| `velloo://guide/verification` | screenshot modes, diffing, automatic diagnostics, inspect |
| `velloo://guide/porting` | Code-to-design: re-expressing an app, fidelity checking, known gaps |
| `velloo://guide/capture` | Reaching pages behind a login |
| `velloo://guide/extensions` | Registering the app's own components, live islands |
| `velloo://guide/art` | Authoring assets vs paying to generate them |
| `velloo://guide/comments` | Working the user's visual feedback threads |
| `velloo://guide/sharing` | Publishing a share link, and helping someone sign up. Its free-plan amounts are read from Velloo Cloud when the guide is opened |

Two unlisted fallbacks sit behind these, for an agent that guesses: `velloo://guide` reads as an index of the guides, and any other `velloo://guide/<slug>` is refused with that same list rather than a bare "not found". Both are resource templates, which the exact URIs above are matched before, so neither joins the listing a session pays for at boot.

### Designs

Registered only when the session's checkout has more than one design (see `packages/server/src/mcp/designs.ts`); a single-design session sees neither tool nor the instruction line naming the design. One daemon serves one design, so `switch_design` is carried out by the stdio proxy (`velloo mcp`): the daemon answers with a `_meta["velloo/switchDesign"]` directive, and the proxy brings up the other design's daemon, replays `initialize` there, and replaces the result with that design's instructions, then sends `notifications/tools/list_changed`. Agent messages sent meanwhile wait. A session with no proxy in front (`velloo mcp --http`) gets `list_designs` only, and is told to reconnect with `velloo mcp <name>`. `run_velloo_plan` refuses `switch_design` — it would retarget the rest of the plan.

| Tool | Args | Returns |
|---|---|---|
| `list_designs` | — | `{ designs: [{ name, path, current, local, library?, boards, screens }] }` — `path` is repo-relative for a repository design, absolute for a local one |
| `switch_design` | `name` | Through the proxy: `{ kind: "DesignSwitched", name }` plus the new design's instructions. Errors: `UnknownDesign` (with `designs`), `DesignSwitchFailed` (the other design's daemon could not be reached — the message names the fix, such as `velloo upgrade`; the session stays put) |

### Discovery

| Tool | Args | Returns |
|---|---|---|
| `list_screens` | `includeTree?: boolean` | `{ screens: [{ id, name, tree? }] }`. Pass `includeTree: true` for a single-round-trip overview of every screen |
| `get_screen` | `screenId, mode?: "full" \| "outline" \| "jsx", path?` | full screen JSON, or a stripped `{ref/snippet, $id, classSnippet (≤40 chars), children}` tree when `mode: "outline"` for scanning long screens. `mode: "jsx"` prints the tree — or the subtree at `path` — as the JSX `compose` reads (`mcp/jsx-print.ts`): the read half of read → edit → `compose { mode: "replace", path? }`. Composing the printed JSX yields the same nodes; what has no JSX form (`$overrides`, `$emitAs`) is listed in `notInJsx`. A component type a prop holds prints bare (`component={ScrollArea}`; the app's own under the tag its elements print as). A run of look-alike siblings prints as one `.map` over their values (the fold `emit_code` uses) — less to read, and one template to edit for every item — wherever the folded text provably composes back to the same nodes; the check is run on each read, and a tree that fails it prints sibling by sibling |
| `list_boards` | `includeFrames?, includeArchived?` | `{ boards: [{ id, name, frameCount, group?, frames?, groups?, archivedAt? }] }` — `group` names the sidebar group the board is filed under (absent ⇒ ungrouped); `includeFrames` embeds each board's full frame list, `includeArchived` also lists boards the user archived. Like `list_screens`, it names the `sketchbooks` under way, which are on no board |
| `get_guide` | `guide?` | One `velloo://guide/*` guide's text, by slug or uri (the list of them without one): the same body the resource serves, for a client that doesn't let its model read resources |
| `get_board` | `boardId, mode?: "full" \| "flow"` | `{ id, name, frames: [...], groups: [...], edges?: [...], flow? }` — frame placement on the named board, plus its flow arrows as stored and, when it has any, `flow`: the board read as a flow spec — `{ steps: [{ frame, screen, name, route?, states?: [{ state, frame, screen, when?, after? }] }], transitions: [{ from, to, when? }], starts, ends, unconnected?, gaps? }`. `mode: "flow"` returns the spec alone (with `boardId` and `name`). Frame ids are the handles `connect_frames` takes; each carries the `screen` that `emit_code` takes. `steps` lists only frames an arrow touches; a frame no arrow touches is in `unconnected`, unless its screen is already in the flow at another viewport. A state's `after` names the state it follows when that isn't the step's default frame. `starts` are steps and survive a way back: steps that lead round to each other are one loop, entered at the step no other enters at its default frame. `ends` are frames — the ones nothing leaves, other than `loading` and `error` states — so a flow can finish at a state ("welcome", the success of verifying), and a frame the author forgot to lead on from shows up as an end. `gaps` holds one rule today — a step with a `loading` state and no `error` state. A flow with any state also carries `note`: a state is its step in another condition, built on the step's one route and component, and only a transition changes the route (without it, some agents gave each state a page of its own) |
| `component_status` | `ids?, screen?, library?` | Compile-checks components for the browser mount: `{ library, usable?, renderSource?, renderable?, hostMount?, diagnostics: [{ id, status: exact \| adapted \| fallback \| unstyled \| proxy \| unavailable \| server-rendered \| unchecked \| unknown, observed?, code?, importPath?, note?, remedy?, errors? }], errors }`. `server-rendered` is a component whose adapter has no browser bundle — the server render is what the screen shows; `unchecked` means no fidelity was established (no bundler here, or the library's manifest failed to load), so don't assume one. With `ids`, `observed` says whether a mounted frame confirmed the verdict: an unobserved `exact`/`adapted` is a build check only (the source compiles and exports it) and its note says so. `renderSource` (`bundled-library` \| `velloo-primitives`) and `hostMount` appear only where the server render is the whole answer — an adapter with no browser bundle, or a screen nothing on which mounts; an adapter with a bundle answers per component instead. `hostMount.supported` is whether the adapter can client-mount its own components at all, and `hostMount.mounted` (screen answers only) whether this screen does — `supported: true, mounted: false` is an adapter that builds a mount only for screens that also use the app's own components. With `screen`, checks exactly that screen's refs and returns `mounted`, which a per-id call cannot show. Mounting is per component: a ref the bundle has no source for is drawn from its own server render inside the mount — `fallback` with code `extension` (one of the folder's extensions) or `static-fallback` (nothing compiled) — so it costs its neighbours nothing, and only a screen where nothing would mount reports `mounted: false`. The app's own (repo) components each fall back alone to their proxy snippet or a labelled frame, and the report merges what the mounted frame found at runtime (`render-threw`, `missing-provider`, `unstyled`, `missing-export`). `errors` is the build failing; `warnings` (screen answers) is a bundle that built and mounts but is past its budget (8 s, 6 MB) — kept apart because the bundle route hands `errors` to the browser, which then stays on the server render. Repo catalog ids are accepted in `ids`. With neither `screen` nor `ids`, it answers for every component the app gives the design — the set `check_components` mounts — and asks for one only when there is none |
| `list_components` | `filter?, mode?: "index" \| "summary" \| "full", kind?, unusedOnly?` | A component the host app doesn't have yet never blocks design: `installedInApp` is host status only, and `emit_code`'s `componentsToInstall` carries the install plan at handoff. Index mode (default) returns `{ snapshotVersion, groups: [{ group, label, families: [{ id, pieces?, designModeNotes? }] }], totals, unavailableInDesign?, notInstalledInApp? }`; summary and full modes return `{ snapshotVersion, components: [...] }`, summary carrying prop names only. `kind` narrows to repo, library, extension or snippet. Repo entries are the app's own components (found from what its routes render), shelved first by source with `importPath`/`exportName`, extracted props, preview `states` and call-site `provenance`; a name that collides with the provider's is qualified (`Mantine.Button`). A snippet no screen reaches (directly or through another snippet) is flagged `unused`; `unusedOnly` lists only those |
| `get_snippet` | `snippetId` | full snippet JSON (`{ id, name, params, tree }`). List snippets with `list_components { kind: "snippet" }` — each entry carries its `snippetId`, and its `id` is the PascalCase `compose` tag |
| `preview_status` | `app?, component?, probe?` | The preview entry the app's own components render inside: `{ state: absent \| valid \| incomplete \| failing, preview: { kind: file \| recipe \| none, label, path? }, recipes, appWrappers, appStylesheets, unloadedStylesheets?, probe?: { component, mounted, status, code?, note?, remedy? }, suggestedPreviewEntry?, next }`. `probe` mounts one real component in a headless browser; `incomplete` means it mounts but the entry never imports an app global stylesheet (`unloadedStylesheets`), so the app's own classes render as nothing |
| `set_preview_entry` | `source?, app?` | Writes the design folder's `preview.tsx` — the suggested entry when `source` is omitted — (`preview.<app>.tsx` for a named host app) and returns the `preview_status` report for it |
| `check_components` | `app?, ids?, dark?, image?` | The sweep: mounts every component the app gives the design — its own (roots; the app's files first, then by use) and, where the library is the app's own files, the library ones it has — at the props its call sites pass, twenty to a render and up to 120 a call. `{ mounted, checked, ok: [ids], problems: [{ id, status, code?, remedy?, flags?: ("blank" \| "thin" \| "variantsIdentical")[], detail?, size? }], inconclusive?, notChecked?, partsNote?, sheets }` plus one contact-sheet image per render. A component with a variant prop is mounted twice, differing in that prop alone: `variantsIdentical` means the two drew the same thing — a stylesheet or theme colour that never reached the canvas. `inconclusive` went without props it needs (code its call site passes, or a required prop no call site gave as data), or is a part whose error names the parent it was mounted without (`Th` outside `Table`) |
| `get_theme` | `theme?` | full token tree (named theme; default `"default"`), plus its `look` — the Look sidecar (`looks/<name>.json`: images each with its `file` on disk, rules, imagery note, origin), or `null` for a plain Look. Also returns `designSystem.path` — the design system document the folder follows (normally the repo's `DESIGN.md`), which the agent opens itself. A path, never an extract: the file stays in the repo, velloo re-reads it, and nothing can go stale |
| `list_annotations` | `screenId?` | Designer-authored markdown annotations on a screen, or on every screen when none is named (each then carries its `screenId`). Each carries a `target: { locator }` and a `resolved` path (null when the targeted node has been removed — treat as low-priority). Read-only: agents can act on annotations but not create or edit them |
| `list_notes` | `boardId` | Board markdown notes, free-positioned or attached to a node (`attachment`). Writable via `add_note` / `update_note` / `remove_note` |
| `find_nodes` | `screenId?, ref?, snippetId?, id?, classContains?, text?, prop?, propValue?, limit?` | Query a screen tree, or every screen when none is named (each match then carries its `screenId`), for matching nodes (filters AND together; `text` is a case-insensitive substring of a node's own text). Returns `{ matches: [{ path, kind, ref, id?, className?, textPreview?, childCount }], total }` — locate targets for path-accepting tools without fetching and walking the whole tree |

### Tree mutations

A screen has one tree. Path-accepting tools target nodes within that screen's tree.

**Building trees goes through `compose`.** The lower-level encodings `add_node`, `instantiate_snippet` and `set_screen_tree` are not MCP tools — not standalone, and not inside `batch` (its `tool` enum excludes them). They remain on the canvas's HTTP mutation API (`/api/mutate/*`), and `compose` lowers onto them.

| Tool | Args |
|---|---|
| `compose` | `screenId, mode: "append" \| "replace", jsx \| file, parentPath?, index?, path?` — write JSX onto a screen, sent as `jsx` or read from `file` (a `.jsx`/`.tsx`/`.js`/`.ts` file inside the app, relative to its root — the page an agent just wrote, or one the app already has; a Next app-router `page` is composed inside the `layout` files above it, document shell removed, since the page file alone is the page without its header — `sourceNotes` says which, or which could not be read): `append` adds a subtree under `parentPath` (default `[]`, the root) at `index` — a fragment's roots are added as consecutive siblings, reported as `added` / `roots`; `replace` swaps the whole screen tree, or with `path` the one node it names; a whole-tree replace of a `screenId` the folder doesn't have creates that screen and places it on the default (or first, or a new "Screens") board, reported as `created` — unless the id is one edit from an existing screen's, which is refused as the typo it probably is (ids that differ only in a number, `reviews-v1` and `reviews-v2`, are a series and are made). The screen is made only once the JSX compiles: a refused compose leaves nothing on the board. The frame it places is sized to what the screen renders (a page rarely fits a viewport's height, and a clipped frame sent every run back for an `update_frame`), and keeps fitting as later whole-tree composes change the screen — `framesFitted` — until someone sizes it, after which its height is theirs. Tags resolve across the screen's library, extensions, and PascalCase snippet names (a snippet tag becomes a `$snippet` instance); a lowercase tag is an HTML element, compiled to `Box` with `as`. **The JSX is the JSX an app holds, read as data** (`mcp/jsx-source.ts`): `const` declarations above the markup, `.map` / `.filter` / `.slice` over them, `&&` / `\|\|` / `??` / ternaries, template strings, `cn(...)`, spreads, number and date formatters, components defined in the same source (written out where they are used) and a whole page module — its imports, directives and types are stepped over, an imported component is a tag — and the component its import names: `Stack` imported from `@mantine/core` is the app's, not Velloo's of the same name, when the catalog has that module and export — and the default export is what gets composed. A component passed as a prop's value (`component={ScrollArea}`, `as={Link}`, `{ icon: IconHome }` in a list) is held as a component type (`{ "$type": { "$ref", "$repo"? } }`, see `docs/architecture.md`), resolved like a tag of that name — what the source imports it from first (a package the app renders from, even when the app never renders it as a tag), then the screen's library, then the app's components; a name none of them has is refused, naming the prop. Nothing executes: event handlers and other function props are dropped, hooks with an initial value (`useState`, and Mantine's `useDisclosure` / `useToggle` / `useInputState` / `useCounter`) read as it, and all three are reported in `sourceNotes`; data and helpers imported from the app's own files (`import { reviews } from "@/lib/reviews"`, relative or through a tsconfig alias) are read from those files and evaluated the same way — never a package's code, never anything outside the app root; a value nothing holds (a package's data, an unknown hook, `fetch`, `new Date()`) is refused by name at its line/column. `vellooId` sets a stable `$id`. Results carry `propWarnings` / `diagnostics` when there is something to fix. Targets real screens only — edit a snippet body with `update_snippet` |
| `update_props` | `screenId, patches: [{ path, propPatch?, style? }]` — one entry per node, applied in one atomic write (one lock, one broadcast); length 1 for a single edit. `propPatch` shallow-merges props (null removes a key); `style` is the framework-native **`StyleChannel`** — a Tailwind `className` string for shadcn, an `sx` object for MUI, an inline `style` object for none/none. Object channels merge shallowly (an inner `null` drops that key); `style: null` clears. An entry may carry either or both; one that carries neither is rejected |
| `update_snippet_instance` | `screenId, path, argPatch?, extraClassName?, innerPath?, propPatch?` — edit ONE snippet instance from either side: `argPatch`/`extraClassName` change what the caller passes in, `innerPath`+`propPatch` patch a node inside just this instance's body (innerPath = `"@id"` of a body node (preferred), a dotted index path, or `""` for the body root). Both compose in one call. `emit_code` inlines an overridden instance |
| `move_node` | `screenId, fromPath, toParent, toIndex?` |
| `remove_node` | `screenId, path` |
| `inspect` | `screenId, path, innerPath?, computed?, viewport?, mode?, theme?` — returns SSR'd HTML, resolved className list, `$ref`, and resolved props for the node. When `path` resolves to a snippet instance the body is rendered with its args / `$overrides` / `$extraClassName` applied; `innerPath` (`"@id"`, dotted index, or "" for the body root — the same scheme as `update_snippet_instance`) drills into one body node. Omitting `innerPath` on an instance inspects the body root and returns a `note` on how to drill in. `computed: true` additionally renders the screen in a real browser and returns the node's resolved box and computed styles plus its direct children's boxes (`{ rect, style, tag, class, children }`) — what the node rendered *as*, rather than what its classes said it should. It costs a render, so it is opt-in; a node inside a snippet body isn't separately addressable in the render and returns `computed: null` with a note saying so |
| `set_node_id` | `screenId, path, id` — assign / rename / clear (`id: null`) a node's stable `$id` anchor. Per-screen uniqueness is enforced; collisions return `IdConflict` |

**Diagnostics replace the old checker tools.** Tree writes (`compose`, `update_props`, `add_screen`, snippet writes, `batch`), `screenshot`, `compare_to_url` and `emit_code` return an advisory `diagnostics` array when something needs fixing: `tailwind/invalid-class` (a class that doesn't compile under the JIT), `tailwind/undefined-var` (compiles, but references a CSS var the theme never declares), `tailwind/v3`, `theme/raw-color` (won't theme-flip; `data-accent` on the node exempts it), `render/component-threw`, `render/paragraph-nesting` (a block element inside a `<p>`, which a parsed page splits and the mounted canvas does not), `render/server-fallback`, `render/stand-ins` (`compare_to_url`: components in a mounted screen drawn by a stand-in). See `velloo://guide/verification`.

### Screen lifecycle

| Tool | Args | Notes |
|---|---|---|
| `add_screen` | `name, id?, fromScreenId?, tree?` | Creates a screen. Pass `fromScreenId` to clone an existing screen's tree, or `tree` to supply one explicitly. Empty by default. Does *not* place the screen on the board — that's a separate, intentional step, and the result's `next` says so. Until a frame places it, `screenshot` and `compare_to_url` carry `notOnBoard`, and publish names it when the boards hold nothing to share |
| `update_screen` | `screenId, patch` | Sparse patch of `name` and `route` (`null` clears it); screen id stays stable. `{ screenId, name }` with the fields beside the screen is read as the patch. Answers with the screen's metadata and node count, not its tree |
| `remove_screen` | `screenId` | Refuses to remove the last screen (`LastScreen`). Frames referencing the screen are removed too — **cascaded** across every board and returned as `removedFrames: [{ boardId, frameIds[] }]`; undoable via `/api/undo` (canvas ⌘Z) |

### Board lifecycle

Boards are the canvases of a design folder; one folder has many. Each board owns its own frames + groups and persists as `boards/<id>.json`.

Boards are filed into **sidebar groups** — areas of work ("Side pane", "Account page"). The agent surface is one optional `group` argument: pass an existing group's name or id, or a new name and the group is created (color auto-assigned). There are no group-management tools by design — creating, renaming, recoloring, reordering and deleting groups is canvas work over HTTP (`/api/mutate/add_board_group`, `update_board_group`, `remove_board_group`, `reorder_board_groups`). Groups live in `config.boardGroups`; a board points at one via `Board.group`.

| Tool | Args | Notes |
|---|---|---|
| `add_board` | `name, id?, group?, theme?` | Create a new empty board. Id is derived from `name` if omitted; `group` files it (creating the group when the name is new); `theme` puts it on a Look (an unknown name is refused, naming the known ones) |
| `update_board` | `boardId, patch` | Sparse patch on `name`, `theme`, `archived`, `group` (`null` ⇒ Ungrouped) |
| `remove_board` | `boardId` | Cascades: screens no other board places go with it (`removedScreenIds`), then snippets those screens were the last to reach (`removedSnippetIds`) — a snippet already unreferenced is left alone. A folder with zero boards is a supported state, so removing the only board is allowed. Undoable |
| `reorder_boards` | `order` | Set the sidebar board order (board ids). Unknown ids dropped, omitted boards appended. Persists to `config.boardOrder`; the canvas drag-and-drop calls this |

### Folder config

Fields in `.design/config.json`. Only the viewport presets have an MCP tool — the rest of the config surface (default board/screen, codegen alias, feedback) is edited from the canvas settings dialog over HTTP (`/api/mutate/update_defaults`, `update_codegen`, `update_feedback`), and read whole from `GET /api/config`. All of them persist through `persistConfig` and broadcast `config-changed`.

| Tool | Args | Notes |
|---|---|---|
| `update_viewport_presets` | `presets` | Replace the folder's frame-size offers wholesale, in display order. Names must be distinct; at least one is required. Frames store their own `w`/`h`, so this never resizes an existing frame |

### Canvas notes

Board notes carrying markdown-lite guidance — tour steps, review remarks, handoff context. A note is either **free**, positioned in board coordinates (the same space as frame `x`/`y`), or **attached** to a node inside a frame, which the canvas anchors with a connector and auto-places beside the frame until the author drags it. Node-anchored *annotations* remain designer-authored; the agent reads those via `list_annotations`.

| Tool | Args |
|---|---|
| `add_note` | `boardId, x?, y?, width?, body, attachment?: { frameId, screenId, locator }` — `x`/`y` required unless an `attachment` is given |
| `update_note` | `boardId, noteId, patch: { x?, y?, width?, body? }` |
| `remove_note` | `boardId, noteId` |
| `add_annotation` | `screenId, path, body, collapsed?` — pin agent-authored markdown to a node (author: "agent") |
| `update_annotation` | `screenId, annotationId, body?, collapsed?` | Edit one of your OWN annotations. Refuses user-authored ones — answer those with your own annotation rather than rewriting theirs |
| `remove_annotation` | `screenId, annotationId` — agent-authored only; user annotations are read-only to agents |

### Assets & batching

| Tool | Args |
|---|---|
| `list_assets` | `unusedOnly?` — what `assets/` already holds: the `/assets/<name>` URL, size, which screens/snippets still reference it, and the originating prompt for anything `generate_asset` produced. Check here before spending on art the folder may already have |
| `upload_asset` | `filename, data (base64), overwrite?` — writes into `assets/`, served at `/assets/<name>`; the agent authors SVG/raster art itself (max 5MB) |
| `import_assets` | `paths: string[], baseDir?, root?, overwrite?` — bulk-import existing image/SVG files into `assets/` BY PATH (no base64). Globs (`../gen/*.png`) expand relative to `baseDir` (default: server cwd). Files land flat under their own names; `root` keeps each file's directories and exact name below it (`root: "public/assets"` stores `public/assets/icons/a.svg` at `/assets/icons/a.svg`, the URL the app's components already use). Max 5MB each; missing/oversized/non-image/same-named entries are reported per-entry, never failing the batch |
| `generate_asset` | `prompt, intent, aspect?, count?, reference?, filename?, boardId?` — hosted, **pay-as-you-go** generation via velloo-cloud (requires `velloo login`). `intent` says what the art is FOR and the server picks the model: `photo`, `illustration` (textures too), `graphic` (legible text), `icon`, `vector` (true SVG), `mark` (geometric SVG, cheapest), `edit`, `cutout`, `upscale`, and the pro `vector-fine` and `upscale-fine`, which unlock with a first credit purchase. `count` 1–4 returns variants (**each charged**, stored as `<stem>-1`, `<stem>-2`, …). `reference` takes folder asset paths — required by `edit`/`cutout`/`upscale`, optional style guidance for the text-to-image intents. A `photo`, `illustration` or `graphic` follows the imagery of `boardId`'s Look (the default Look without one): its latest `imagery` image goes as a style reference when there is room, its imagery note is appended to the prompt, and the result's `imagery` says so. Decodes results into `assets/` (same store + naming as `upload_asset`) and returns each `/assets/<name>` URL; SVG intents also return inline markup for `<SVG content>`. The result reports the exact cost + remaining balance — relay both. Failures (logged out, out of credits, rate-limited, generation disabled) come back as clear messages naming the free local alternative |
| `batch` | `calls: [{ tool: enum, args }], atomic?` — multi-mutation envelope (1–100 calls). The batchable set is an enum in the schema; `args` stays loose and is validated by `runBatch` against the same protocol body the standalone tool uses. Atomic by default: first error rolls back every touched resource (disk + memory + undo history) and reports `rolledBack: true`. `atomic: false` keeps completed work |

### The sketchbook

For a sketchbook started through MCP, canvas requests go to its originating chat when the host supplies a matching conversation ID and its inline sketchbook view is connected. A host that names no conversation (Claude Desktop) is reached through the view its agent showed last. Where the host accepts a chat message only after a press in the view, as Claude Desktop does, the request waits in the view under **Send to chat**. Otherwise **Continue in chat** offers a browser draft where supported and a copyable request with the sketchbook ID. **Use Agent tab** lets the person choose a local session instead.

A design's look explored in images before it is built (`sketchbooks/<id>.json`, images under `assets/sketchbook/<id>/`; guide `velloo://guide/sketchbook`). The agent writes the brief and the directions and designs screens from the directions the person keeps; the person narrows everything, on the canvas's sketchbook stage (`?view=sketchbook`) or by saying so in the chat.

| Tool | Args |
|---|---|
| `get_sketchbook` | `id?, inline?, models?` — the brief, the directions with their `images` by `kind` (each with its `file` on disk), the `kinds` the cloud draws with the `credits` one image costs on the model it would use, `cannotDraw` when nothing can be drawn now (signed out, the cloud unreachable), the images being drawn, and `next`, what to do now. `inline` returns up to three images as image content too, for a client with no file to open: together they stay under ~1M base64 characters, a larger one drawn smaller as a JPEG by the headless browser. `models: true` lists the image models with their prices |
| `update_sketchbook` | `id?, new?, stage?, name?, subject?, origin?, page?, board?, look?, scope?, changes?, brief?, directionCount?, directions?, references?, inspiration?, models?, mockCount?, screenCount?, images?, generateImages?, agentDecides?, removeDirections?, outputs?` — writes the sketchbook, starting one when there is none (`new: true` starts another beside them; a refused first write leaves none behind). The person's choices (`directionCount`, `scope`, `changes`, `picked`, `inspiration`, `models`, the counts, `generateImages`) can be made on the canvas or said in the chat, where the agent records them as said. Only the Agent-tab session and a pasted reference's `data` are the canvas's alone, through `/api/sketchbook`. `references` adds screenshots the person likes, each stored under `assets/sketchbook/<id>/refs/`: `{ url }` is screenshotted by the daemon's headless browser (a stored capture of that URL is used instead when there is one; cut to the top of the page, twice as tall as wide, 1024 wide), `{ captureId }` takes a capture, `{ path }` copies an image in `assets/`; `{ id, note }` notes one and `{ id, remove: true }` removes it. A direction's `references: [id]` sends them to the image model after its mood board (up to the kind's `maxReferences`, at most three images; on a page drawn from words alone, the ones whose words don't fit the prompt are dropped). `directions` upserts by id (a new one needs `title` and `description`); `{ id, dropped: true }` drops one. The first directions move the stage on. A direction's `proposal: { tokens, fonts }` is checked by applying it to the theme as `set_theme` would and answered with `underAA`, the pairs `score_theme_contrast` would fail; `GET /api/render/specimen?sketchbook=&direction=` draws the specimen with it in memory. `subject: "look"` explores a Look alone, its brief with no page or copy. `agentDecides: { maxCredits }` hands the choices to the agent when the person says so (the canvas's **Decide for me**): `next` then goes on instead of stopping, and every image an agent draws, `generate_asset` included, is held against the cap before it is sent, at its list price, and settled to what it cost (a failure that may have been charged keeps its hold). An image that doesn't fit, or whose price the cloud didn't give, is refused unsent. The person's own draws don't count. `null` hands the choices back |
| `build_sketchbook` | `id?, directions?, count?, generateImages?, instructions?` — the canvas's Build: makes a Look from each kept direction's proposal and a board pinned to it (or, when the look is kept, one board on that Look), moves the stage to `screens` and returns `boards`, `looks` and `next`, what to compose and where. Costs nothing. `directions` keeps those and sets the others aside; what is left out stays as it was. Calling it again reuses the Looks and boards. Until it has run, `next` at the screens stage says to build rather than compose |
| `generate_sketchbook` | `kind, directions?, count?, model?, aspect?, focus?, revise?` — **pay-as-you-go** images via velloo-cloud: a mood board per direction still in the running, or `count` (default `mockCount`) mocks per picked direction, each drawn from its direction's current mood board unless they were skipped. `kind` is any the cloud lists under `GET /v1/assets/intents?group=sketchbook` that Velloo has a prompt for (`palette`, `typeposter`, `uikit`, `imagery`, `icons`, `mobile`, `detail`; one each per picked direction, from its mood board); a cloud from before kinds offers only `moodboard` and `mock`. `aspect` must be one of the kind's; `focus` says what a `detail` close-up shows. `revise: { image, instruction }` redraws an image of any kind (mood boards included) with the change, as `count` new versions beside it (default `mockCount` for page kinds, else one); a kind the cloud draws without references can't be revised. `model` is a public image-model id from the cloud's list (`velloo-sketch`, …); default the person's pick, then the cloud's. One refused image is reported beside the ones that landed; the result carries the cost and balance, and `toLook`, the call that returns the new images to look at |
| `update_look` | `theme?, description?, imagery?, rules?, images?, removeImages?, fromSketchbook?` — writes a Look, a theme's sidecar `looks/<name>.json` (images with a `kind`, its own `rules: { dos, donts }` layered over the design's, an `imagery` note, a one-line `description`, `origin`). `references` / `removeReferences` add (by path) or take out the screenshots it refers to. `fromSketchbook: { sketchbook, direction, from? }` makes one from a sketchbook direction: a new theme (a copy of `from`, default the default theme) named after the direction, holding its current mood board, its mocks, the latest image of each other kind and the direction's references, with the direction's proposed tokens applied when it has them; the result's `next` tells the agent to set its tokens from the images with `set_theme`. Renaming or removing a theme moves or removes its Look; the sketchbook's sweep keeps every image a Look shows. `get_board` carries the pinned Look's rules as `look` |

### Extensions

Extensions register wholly new components the active library doesn't have — the app's custom `DataTable`, a brand `Hero`, a bespoke chart. Folder-global; a same-id extension shadows the library component. 

| Tool | Args | Notes |
|---|---|---|
| `add_extension` | `id, importPath, props, category?, description?, render?, fit?` | Registers the component: placeholder card on the canvas, real `import` from `importPath` on `emit_code`. `render: "live"` bundles the actual host component and client-mounts it for a pixel-faithful preview (charts above all); `fit` sizes the live island (`aspect-video` default, `content` for self-sizing) |
| `update_extension` | `id, patch: { importPath?, props?, category?, description?, render?, fit? }` | Sparse patch — add/remove props, retarget importPath, flip render mode. Renaming is deliberate remove+add (a rename would break tree references) |
| `remove_extension` | `id` | Refuses while any screen/snippet tree still references it (`ExtensionInUse`, carrying the offending nodes) — remove or re-`$ref` those first, then retry |

### Frame lifecycle

Frames are placements of screens on a chosen board. Multiple frames of the same screen always render the same tree at different sizes — that's the sync model.

| Tool | Args | Notes |
|---|---|---|
| `add_frame` | `boardId, screenId, x?, y?, w?, h?, label?, group?, id?` | Drop a frame for a screen at a given size + position on a specific board. Position defaults to a free spot on the board if `x`/`y` omitted, and width to the folder's Desktop viewport. With no `h` the frame is sized to the screen and **follows it** (`fit: "content"` on the frame, `frame-fit.ts`): the daemon measures the screen shortly after it changes — one small headless render per burst of edits, whoever made them (an agent, or a person in the canvas) — and sizes the frames that follow it; a whole-tree `compose` and `add_frame` wait for that measurement so their result can report it. Captures stay reads: they never resize a frame, and `framesShorterThanContent` simply leaves out the ones that follow. Never shorter than the viewport preset of the same width. In the canvas it is the frame menu's **Fit height to content**, badged beside the height |
| `update_frame` | `boardId?, patches: [{ frameId, patch }]` | `boardId` may be omitted when exactly one board holds the frames. One entry per frame in a single persist + broadcast + undo entry; length 1 for one frame. `label: null` / `group: null` / `scheme: null` / `fit: null` clears that field, an omitted field is unchanged. Setting `h` to a new value ends `fit: "content"` (a height someone chose is theirs; moving a frame does not), and `fit: "content"` starts it again. `scheme` pins a frame's render scheme — a review affordance over the screen's one shared tree, not a design variant |
| `remove_frame` | `boardId, frameId` | Removes the frame placement (`boardId` may be left out when one board has a frame of that id); the underlying screen is untouched. Arrows that touched the frame go with it |
| `connect_frames` | `boardId?, edges: [{ from, to, label?, state?, remove? }]` | Flow arrows between a board's frames, one entry each, in one persist + broadcast + undo entry. A board holds one arrow per ordered pair, so `from` + `to` name it: a pair that already has an arrow is edited (`label: null` / `state: null` clears, omitted is unchanged) and `remove: true` erases it. No `state` ⇒ a transition to another step; `state` ⇒ `to` is the same step as `from` in that state (a different state for a frame that already is one, or the same state claimed from another step, is refused). An arrow sent with a `state` that can only be a transition inside its step — a way back to the default frame or the state it came from, a state its target already has there, or `default` — is kept as the transition it is and named in `readAsTransitions`. The result is `{ edges, readAsTransitions?, gaps?, unconnected? }` — the last two are what the drawing still leaves open. Arrows are a review-and-implementation spec — nothing runs and `emit_code` emits nothing for them. `boardId` may be omitted when exactly one board holds the frames, a single arrow may be sent flat (`{ from, to, label?, state? }`), and an end may name a screen instead of a frame where exactly one frame shows it |

### Snippets

Snippets are named reusable subtrees with typed parameters. A snippet lives in `snippets/<id>.json` in the design folder; screens reference it with a `$snippet` node and pass `args` for each declared param. Inside the snippet body, `$param` placeholder nodes substitute their argument value at render time, and `$if` branches pick `then` / `else` based on the truthiness of a named arg.

`params` is `[{ name, type, default?, enum?, min?, max?, step?, description? }]` where `type` is one of:

- `string` — text input
- `number` — numeric input (honors `min` / `max` / `step` in the inspector)
- `boolean` — checkbox; pair with `$if` for branching
- `icon` — lucide icon picker (string-valued)
- `color` — color swatch (string-valued)
- `enum` — select from the `enum` array
- `node` — subtree slot (a full Node value passed by the instance — useful for icon blocks, overlays, etc.)

| Tool | Args | Notes |
|---|---|---|
| `add_snippet` | `id?, name, params, tree` | `tree` may contain `$param` placeholder nodes and `$if` branches |
| `update_snippet` | `snippetId, patch` | Sparse patch on `name`, `params`, `tree`, or `innerPatch` (`{ innerPath, propPatch }` — patch one body node's props in place, the definition-level counterpart of `update_snippet_instance`; shared by all instances, no full-tree resend). All screens referencing the snippet rebroadcast |
| `remove_snippet` | `snippetId` | Refuses if any screen instantiates it; returns the referencing screenIds so the agent can clean up first |

Place an instance with `compose`, using the snippet's PascalCase tag and its args as props; tweak one instance afterwards with `update_snippet_instance`.

### Visual feedback threads

Persistent app state, never repo files. Every open thread is work addressed to the agent.

| Tool | Args | Notes |
|---|---|---|
| `list_comment_threads` | `boardId?, status?, scope?` | Open threads across the folder by default. `scope` separates `local` (pinned by the user in their canvas) from `shared` (left by a reviewer on a published link) |
| `get_comment_thread` | `threadId` | The complete conversation plus its node/board anchor. A stale anchor keeps its saved bounds + fingerprint as context — never silently re-attach it to a different node |
| `update_comment_thread` | `threadId, reply?, status?` | Act on a thread: `reply` posts an agent message, `status` moves it to `resolved` / `open` / `deleted`. Both in one call is the normal close-out (the reply lands before the status moves). `deleted` is permanent — only on the user's explicit ask |

### Sharing

An agent asks; a person publishes. There is no tool that uploads a design.

| Tool | Args | Notes |
|---|---|---|
| `request_publish` | `boardIds, title?` | Opens the canvas's Publish dialog filled in, and returns at once. The user chooses who can see the link and clicks Publish; the same boards update the link they already have. `canvasOpen: false` means there is no tab to show it in, so the agent hands over the canvas URL and the dialog opens there. Refuses an archived board, boards with no frames (`NothingToPublish`), boards showing an app component a share can't draw (`ComponentsCantRender`, or `BrowserMissing` where Velloo's browser isn't installed; screens nothing has drawn yet are drawn first) and a request while a publish runs (`PublishRunning`). Signed out, the result carries `account.freePlan` and the dialog leads through the sign-in |
| `publish_status` | — | `account` (`signed-out` / `expired` / `ready`, the plan, and what a free account includes as Velloo Cloud states it; never the email), `request` (`waiting`, `publishing`, `published` with its `url` and `outsidersCanComment`, `failed`, `dismissed` when the user closed the dialog, `expired` after half an hour), and the design's published `links` |

### Inline views (MCP Apps)

For a client whose `initialize` advertises the MCP Apps extension (`io.modelcontextprotocol/ui` with `text/html;profile=mcp-app` — Claude Desktop's chat, VS Code Copilot, Goose), the session also gets two views the host draws inline in the conversation, for the person rather than the model: one frame of a screen, and the sketchbook. Any other client, Claude Code included, is offered none of these tools.

| Tool | Args | Notes |
|---|---|---|
| `show_screen` | `screenId, boardId?, frameId?` | Linked to `ui://velloo/screen-view.html` (`_meta.ui.resourceUri`). Shows one frame: the one named, else the screen's first frame on a live board. A frame on an archived board is refused with `BoardArchived`. The model gets one line and a canvas link to that frame (`?board=…&screen=…&frame=…`; the canvas brings the frame into view once on arrival) |
| `screen_view_render` | `screenId, boardId, frameId, since?` | App-only (`_meta.ui.visibility: ["app"]`). The view's render: a JPEG (quality 80, in the `png` field earlier views read, with `mimeType`) through the same capture path as `screenshot`, at the frame's width, in its board's theme and its scheme, with the node rects and the frame's open threads (oldest first). `since` answers `{ unchanged: true }` until the screen, snippets, extensions, frame, theme or compiled components change. The image shrinks to stay under the ~150k-character result limit past which Claude never hands the result to the view, and a frame too large even at 25% is an error the view shows. Threads come from this machine's copy of the shared feed, never a fetch per poll |
| `screen_view_comment` | `screenId, boardId, frameId, path, bounds, body` | App-only. A comment on the node under the click, written as an ordinary node thread on that frame and anchored as the canvas anchors one (by `$id` when the node has one, with its fingerprint). A path the tree no longer has is refused, and the view draws again |
| `show_sketchbook` | `id?` | Linked to `ui://velloo/sketchbook-view.html`. The brief, the directions (each with its specimen in light or dark, or its layout sketch), the images drawn and the screens designed, with the person's choices as buttons: how many directions and what they may change, Keep or Set aside, draw or redraw at the price on the button, screens from the kept directions, **Decide for me** with a cap. On these clients `next` points here where it would send the person to the canvas. A choice the agent must act on is also sent as the person's message |
| `sketchbook_view_state` | `id, since?` | App-only. What the view shows, pictures left out, with what each kind would cost for the directions kept; `since` answers `{ unchanged: true }`. Prices are read from the cloud at most once a minute |
| `sketchbook_view_image` | `id, path?, direction?, screen?, dark?, large?` | App-only. One picture: a sketchbook image, a direction's specimen with its proposal applied (or its sketch), or a screen. A card's is at most ~45k base64 characters and a large one ~110k; kept in memory until what it is drawn from changes |
| `sketchbook_view_act` | `id, action` | App-only. One choice (`propose`, `keep`, `decide`, `take-over`, `draw`, `retry`, `dismiss`, `stop`, `build`), written as the canvas writes it, answered with the new state. `draw` and `retry` carry the price the person saw: one that has changed since draws nothing and says the new one. A draw answers once it is under way, since it outlasts the time a host waits on a tool |

The views (`apps.ts` and `apps-view.ts` for the screen, `apps-sketchbook.ts` and `apps-sketchbook-view.ts` for the sketchbook, over a shared `apps-bridge.ts`) speak the extension's postMessage protocol themselves and need no network: Claude's sandbox will not let them reach the daemon on loopback, so every render, comment and choice is a tool call the host relays over the agent's own connection. They poll while visible, backing off while nothing changes. The screen view offers Ask agent to address comments (`ui/message`) and Expand (fullscreen). Neither has an Open in Velloo: Claude Desktop refuses `ui/open-link` for the loopback canvas, and the agent hands the person the canvas link instead.

**In Claude Desktop's chat**, which renders the view but reads neither Claude Code plugins nor `.mcp.json`, Velloo is a server in the app's own `claude_desktop_config.json`:

```bash
velloo connect --agent claude-desktop
```

`velloo init` and `velloo connect` also offer it among the global agents when Desktop is installed. The entry pins the design folder by its absolute path (Desktop starts servers from no project directory; `switch_design` still moves among that checkout's designs) and starts Velloo by an absolute command, since Desktop doesn't have the user's shell PATH: the direct install's `bin/velloo` wrapper reached through `~/.velloo/current`, else Velloo's Bun with its CLI script, Homebrew's `Cellar` read through its `opt` link (`connect/gui-launch.ts`). The merge replaces only `mcpServers.velloo`, keeps the file as it was before Velloo first changed it in `claude_desktop_config.json.velloo-backup`, and writes in one rename onto the file itself (through a symlink, with its mode); re-running with nothing to change leaves the file alone. `velloo upgrade` points an existing entry at the new Velloo, keeping the design it pins and anything added to the entry (`env`), unless the upgrade runs from a checkout's source. `--http` skips Desktop, whose config file only starts local commands. Quit Desktop fully and reopen it to load the entry.

To try it without a chat app, run the extension's reference host (`ext-apps/examples/basic-host`, copied out of its repo) against `bun scripts/mcp-apps-relay.ts <daemon MCP URL>`: the relay forwards the host's browser requests, which the daemon's rebinding guard refuses, and adds the capability the reference host does not advertise.

### Theme operations

| Tool | Args | Notes |
|---|---|---|
| `set_theme` | `theme?, tokens?, from?, fonts?, typeset?, customCss?` | One verb for the whole token document; pass any combination of channels. `tokens` patches dot-paths (`colors.primary.DEFAULT`); `fonts` declares roles (each becomes `--font-<role>` + a `font-<role>` utility, `google` loads the family in design mode); `typeset` is an array of `{ name?, renameTo?, remove?, size?, leading?, flow?, fontBody?, fontHeading?, fontMono? }` setting the rhythm the whole h1–h6 ladder derives from (a non-default `name` is a preset a `Prose` region opts into); `customCss` replaces `theme/custom.css` wholesale (read it back from `get_theme`); `from` reseeds the palette — `{ preset }` for one of the 12 shipped presets, `{ seedColor }` for an OKLCH ramp with contrast auto-adjusted to WCAG AA — and applies BEFORE the other channels, so one call can preset-then-override. The full theme is schema-validated after each patch Token paths are read the way they are written elsewhere: `colors.card-foreground` is `colors.card.foreground`; a colour the semantic set has no slot for (`colors.success`, `colors.warning.DEFAULT`) is stored as a palette colour and named in `readAs` — unless it is one slip from a real slot (`colors.primry`), which is refused with the slot it probably meant. A font family the catalogue knows is loaded when declared without `google`; one nothing loads is reported in `fontsNotLoaded` |
| `add_theme` | `name, from?, overwrite?` — clone a named theme to `theme/<name>.json`; the name is kept as given (letters of either case, digits, spaces, `-`, `_` — "Night", "Brand B"), compared without case against the themes that exist, and never `default`; boards pin it via `update_board { patch: { theme } }`, renders/screenshots via their `theme` param |
| `list_themes` | — | the design's Looks (named themes) + which boards use each, and per theme a `look` summary (`description`, `images` count, `kinds`, `origin?`), null without a sidecar. `get_look { name }` on the guided façade is an unlisted alias of `get_theme { theme }` |
| `set_design_language` | `intent?, rules?` | The design's rules in words. `intent` and `rules` (`[{ kind: "do" \| "dont", text }]`, the complete list) are saved to the design's own `guidance.md` under `Overview` and `Do's and Don'ts`; refused when the design follows a repo `DESIGN.md`, which is never written. The canvas shows them in its Design language stage beside a generated specimen of the theme on the design's own components, where the user reviews and edits them |
| `update_theme` | `name, renameTo` | Rename a named theme, repointing every board that pinned it (the response lists them). Token edits go through `set_theme`'s `theme` param |
| `remove_theme` | `name` | Delete a named theme. Refuses while a board still pins it, naming those boards — repoint or unpin first. The default theme cannot be removed |
| `score_theme_contrast` | `mode?, theme?` | Score WCAG contrast ratios for the active theme's salient color pairs in both light and dark palettes (each result carries `mode`); pass `mode` to score one. Returns `{ summary, results: [{ label, fg, bg, ratio, tier: "AAA" \| "AA" \| "AAlarge" \| "Fail" }] }`. Use after a derive / preset to confirm accessibility before shipping |
| `import_theme` | `css?` OR `cssPath?` OR `designMd?`/`designMdPath?`, `theme?`, `apply?`, `mode?` | Code-to-design: seed the theme from a host app's stylesheet, or from a Google Labs [DESIGN.md](https://github.com/google-labs-code/design.md). **Stylesheet:** parses shadcn-convention `:root`/`.dark` custom props (raw HSL triplets or any CSS color) and Tailwind v4 `@theme` `--color-*` vars (var() indirection resolved), plus `--radius` and `--font-*` roles. With a `cssPath`, follows the stylesheet's relative `@import`s inside the app (an entry sheet that only imports `./theme.css` yields that file's tokens; `importedStylesheets` lists what was read; packages and URLs are never followed) and also ingests the nearby tailwind.config `theme.extend` — brand `colors`→palette, named `spacing`→spacing tokens (so `w-icon-rail`/`h-header` resolve), `boxShadow`→shadows, `fontFamily`→font roles, `keyframes`+`animation`→`--animate-*`. **DESIGN.md:** the format prescribes no color vocabulary, so role names map onto velloo's twelve semantic slots directly where they match and through an alias table where they don't (Material 3, Bootstrap-ish, and the editorial `canvas`/`ink`/`hairline` family); `coverage.aliased` lists the judgement calls and `coverage.unmapped` the slots left alone. The format has no light/dark axis — `mode: "dark"` lands a second file in `colorsDark`. The markdown body is never copied: importing by path records the file in the config and velloo re-reads it, so a later edit to the DESIGN.md is picked up with no re-import. `dropped` names what has no velloo home, with counts. Pass a stylesheet **or** a DESIGN.md, not both. Undeclared slots keep their current values — except the corner scale, which a stylesheet's `--radius` replaces with that base (the `rounded-*` steps derive from it). Dry-run by default — returns `changes: [{ token, from, to }]`, `to: null` for a token the import removed; `apply: true` persists Fonts `next/font` sets at runtime are in no stylesheet: the import follows each variable to the loader call in the app's layout and sets the role, family and weights (`fonts: [{ role, family, from }]`). The result's `notImported: [{ what, reason }]` lists what the app states that the import did not carry: a font it could not trace (a local font file), `theme.extend` namespaces the theme has no token for, a body font the app never assigns to `sans`, and a dark palette the stylesheet does not define. An applied stylesheet or DESIGN.md import into the default theme records where the theme now comes from (`config.themeSource`: the stylesheet, the sheets it imports, the tailwind.config and the font-loader modules it read), which is what a later session's brief checks the theme against. A stylesheet with **no tokens** in it is an answer, not an error: `applied: false`, no `changes`, nothing written, and a `note` saying where an app themed in JavaScript keeps its theme instead — the Mantine or MUI module `velloo init` read, when the design records one (compare `get_theme` with it and `set_theme` what differs). A path that cannot be read is still refused |

### Visualization

| Tool | Args | Returns |
|---|---|---|
| `screenshot` | `screenId, viewport?, mode?: "light" \| "dark" \| "compare", fullPage?: boolean, scale?: 0.25–1, path?, theme?, diff?, resetBaseline?` — `path` captures a single node; `theme` renders with a named theme; `diff: true` compares to the previous same-params capture (tiered result: text-only on zero change, highlight crop + changed-node paths on small change, full image on large) | Base64 PNG via Playwright. `compare` renders light + dark side-by-side in one image. Defaults `fullPage: true` so tall screens aren't clipped. `viewport` defaults to the desktop preset; the screen's tree renders responsively at that size. Read-only: it reports `contentHeight` + `framesShorterThanContent`, and `update_frame` resizes them |
| `store_host_files` | `from: "source" \| { captureId }, stylesheets?` | HTML folders only. Copies the app's stylesheets — and the images and fonts they and the design's nodes name by app path — into the design's `assets/host/`, from the app's source on disk or from a capture (built CSS that isn't on disk). `stylesheets` defaults to the ones the captured page linked, else `hostApp.stylesheets`, and replaces that list. The design shows only these copies; it never contacts the running app |
| `render_snippet` | `snippetId, args?, extraClassName?, viewport?, mode?, scale?` | Render a snippet in isolation (no host screen) and return a PNG. Defaults to a 480×640 viewport. Useful for iterating on snippet visuals before stamping |
| `compare_to_url` | `screenId, source, viewport?, mode?, fullPage?, scale?, theme?, image?` — `source` is a union: `{ url, auth?: { storageStatePath?, cookies?, localStorage? }, settleTimeoutMs?, scroll?, hide?, cache?: { freeze?, ttlMs?, refresh? } }` or `{ captureId }` | Code-to-design fidelity check: render the screen and screenshot the page at the same viewport, then pixel-diff. A full-page capture of a live URL scrolls the page end to end first (`scroll: false` to skip), so scroll-reveal sections and lazy images are in it; `scrollTruncated` reports a page that kept growing. Returns `{ similarity, changedRatio, heightDelta, regions, topMismatches }` with each region mapped to the screen node under it — plus `alignedSimilarity` when forgiving a 1px offset scores better, since a pixel diff gives no credit for being close and one rounded spacing cascades down a column, plus a side-by-side PNG (URL left, Velloo right; `image: false` for metrics only). Declares an `outputSchema`. `scale` defaults 0.5. `mode: "dark"` renders the Velloo side dark **and** best-effort drives the target page dark (prefers-color-scheme + `.dark`/`data-theme` on `<html>` + `localStorage.theme`). `settleTimeoutMs` (default 8000) caps the network-quiet wait — raise it for data-heavy pages that paint a spinner first. A page still showing a loading state when the budget runs out is `unverified`, unless the design is itself one (a node with `aria-busy`, or a "Loading…" label): the loading state of a step is then the page that was asked for, and is captured as it stands. `cache.freeze` diffs every later call against one frozen capture, for a page whose content drifts. The capture branch is how an auth-gated page gets verified — the capture is already past the login and frozen, so it can't drift or bounce to a login wall (the durable form of `cache.freeze`); auth/settle/cache have no meaning there, which is why the schema doesn't offer them. Capture PNGs are taken at the display's device pixel ratio and reconciled automatically; `scale` snaps to 1/0.5/0.25 in that mode. `styleDiff` accompanies `topMismatches`: for each of the worst regions, the design node and the page element occupying the same box, their sizes when those disagree, the design node's own `classes` as they stand, and the computed properties that differ (`{ property, design, page }`). With the classes in hand a correction is one `update_props { patches: [{ path, style }] }` for all the nodes named (the result's `fixInPlace` says so once, and says to make the same fix in the app's page file where one exists; an agent that patched only the canvas left a hand-written page behind it) — without them agents re-read the screen as JSX and re-sent all of it for each fix. Both sides are measured by the same DOM walker that reads a capture, so the values are comparable property for property — this is what replaces inferring from class strings which utility won the cascade. Present whenever both sides could be measured: always for a live URL, and for a stored capture that has a `dom.json`. `textDiff` is the same two walks compared for what they *say*: `changed` (`{ page, design, node }`), `missing` (text only the page shows) and `extra` (`{ text, node }`, text only the design shows), eight of each at most with the rest counted in `omitted`; absent when the copy agrees, when more than half of either side's lines differ (the renders are then not the same page, which the score already says), and against a server fallback. A line is an element's text with its inline children in place and its `text-transform` applied, and the same words cut into different elements are not a difference — so it reports a changed price or opening hour that the pixel score cannot register, not a different DOM. `hide` (live URL only, up to 20 CSS selectors) takes elements out of the page with `display: none` before it settles and is captured — a consent banner, a chat launcher — through an adopted stylesheet, so an element that mounts late is covered and a `style-src` policy does not interfere; `hidden` reports how many elements each selector removed (0 = matched nothing) and an invalid selector is an error. It is part of the `cache.freeze` key |

### Browser capture

A human-driven browser session that turns a page velloo can't otherwise reach — behind a login, on staging, on a third-party site — into local evidence for the agent. The session is driven by the **user** from an in-page toolbar; the agent starts it and reads what comes back.

| Tool | Args | Returns |
|---|---|---|
| `start_capture_session` | `url?` | Opens a real browser window the user drives, and **returns immediately** with `{ sessionId }` — it does not wait for the session (a call held open for the length of a login would sit on the MCP connection long enough to trip the proxy). Poll `list_captures` for captures as the user makes them. Opening it emits an activity event and a daemon console notice, so an agent-started session is visible as one |
| `list_captures` | — | Stored captures for this folder, newest first: `captureId`, url, title, `capturedAt`, viewport, `themeOnly`, node/asset counts. Also returns `sessions[]` — every capture session this daemon opened, with `status` (`open`/`closed`), the page the user is on right now (`currentUrl`), when it opened and ended, and what it has captured. That is the polling signal: `start_capture_session` returns before the user has done anything, so without it an agent can see finished captures appear but not whether anyone is still in the browser |
| `get_capture` | `captureId, full?` | The evidence: a structural `outline` of the page with **repeated blocks marked** (component candidates), `themeCss` — the page's CSS custom properties as `import_theme`-ready CSS, including any `.dark` block — `fonts`, and downloaded image `assets`. `full: true` returns every extracted node with computed styles. Never returns session cookies |

Captures are stored **outside the design folder** (under `~/.velloo/captures/<folder>/`) and served by the daemon at `/api/captures/…`, which is also how the canvas lists and deletes them. The session credential is scoped to the registrable domain of the captured origins — so a sibling auth subdomain is kept and third-party SSO cookies are dropped — written `0600`, and expired after 14 days.

The loop for an authenticated app: `start_capture_session` → user logs in and captures → `get_capture` → `import_theme` with its `themeCss` → re-express the page with real components (**do not transcribe the DOM**) → `compare_to_url { captureId }`.

### Product feedback

| Tool | Args | Notes |
|---|---|---|
| `send_feedback` | `body` | Free-text feedback about **Velloo itself** (a confusing instruction, a missing capability, a misbehaving tool) — never about the user's design, and never containing design content, code or file paths. Registered only when the folder opted into feedback and a cloud client is configured. The agent shows the user the exact `body` and gets their go-ahead first; capped per session. Sent anonymously unless the user opted into contact, but needs a signed-in session either way; a failure's `reason` says whether to sign in, retry later, or carry on |

### Codegen and export

| Tool | Args |
|---|---|
| `emit_code` | `screenId, componentsAlias?, fold?, classesUsed?` — returns a structured JSX-shaped intermediate representation, the provisioning plan for what it names (`componentsToInstall` for a library that ships components as files, `packagesToImport` for one the app installs whole, `helpersToMaterialize` for what the app supplies itself — the velloo composition helpers, or a component whose manifest says neither), and `diagnostics`, intended for the agent to read and transform into the user's app code (using their conventions, routing, providers). Emits the screen framework's native idiom: shadcn → library ids + Tailwind classes; MUI → `<Component sx={{…}} />` from `@mui/material`; antd → `<Typography.Title>` and friends from `antd`. `componentsAlias` overrides the per-folder default. A run of three or more look-alike siblings is emitted once, as `{[…rows].map((item, index) => (…))}` over the values that differ (`emit-code/fold-repeats.ts`) — the tree stores four stat cards as four subtrees, and the code for them is one template; shared class words stay in the template, places that always hold the same value share a field, and nothing is folded where it would not be shorter. `fold: false` writes every sibling out. The JSX arrives as a text block of its own, verbatim, after the JSON block that describes it (whose `jsx` points there) — not as an escaped JSON string an agent has to undo before typing it. An icon the design never sized is written `size={16}`: the canvas draws icons at 16px and lucide-react at 24, so without it every such icon came out half again as big in code. The flat `classesUsed` list is returned only with `classesUsed: true`: every class is already in the code, on the element it styles, and the list was a seventh of the result. **Not paste-ready output.** |
| `emit_snippet` | `snippetId, componentsAlias?` — same idea, scoped to a single snippet. Returns PascalCase component name, typed params, JSX body |
| `emit_theme` | `outputDir, cssPath?, themePath?, apply?: boolean, cssOnly?: boolean, theme?` — emits the active framework's theme artifact plus a framework-neutral DTCG `tokens.json`: shadcn → Tailwind `globals.css` at `cssPath` (default `app/globals.css`); MUI → a `createTheme(...)` module at `themePath` (default `theme.ts`). `theme` names the theme to emit. Defaults to dry-run; set `apply: true` to write. Direct user-facing artifact; agent does not need to transform it. `format: "design-md"` instead writes a Google Labs DESIGN.md — the derived h1..h6 ladder, the folder's `guidance.md` as its prose, and a second `DESIGN.dark.md` when the theme has a dark palette (the format holds one palette per file). Upstream ships a linter but no generator, so this is the artifact nothing else produces from real tokens |

## Path addressing

Every path-accepting tool accepts a **locator** — either of:

- **Path array** — integer indices from the screen tree root. `[0, 2, 1]` = first child, third grandchild, second great-grandchild. Cheap to serialize and unambiguous, but brittle: a sibling insertion above shifts every later path.
- **`@id` reference** — the string `"@hero-cta"` resolves to whichever node carries `$id: "hero-cta"`. Stable across sibling insertions and deletions.

Agents assign ids two ways: set `vellooId="hero-cta"` on a tag when building with `compose`, or call `set_node_id` later. Per-screen uniqueness is enforced at persist time; collisions surface as `IdConflict`.

Edits return the resolved path of the affected node so the agent can chain operations without a re-read.

**Snippet instances are opaque.** A `$snippet` node has a path and may carry its own `$id`, but the structure rendered inside it is not addressable from the screen. To edit the contents, edit the snippet body itself (see below); every instance updates.

### Editing a snippet body

Every path-based tree mutation also accepts a virtualized `screenId` of the form `"snippet:<snippetId>"`. The mutation layer routes those writes through the snippet's body — same impl, same path semantics, same error model. So:

- `update_props({ screenId: "snippet:feature-row", path: [0], propPatch: { className: "p-6" } })` patches the snippet body's root node.
- `move_node`, `remove_node`, `set_node_id`, `update_snippet_instance`, and `update_props`'s bulk `patches` form all work the same way.
- `compose` is the exception: it targets real screens only. To add nodes to a snippet body, patch its `tree` through `update_snippet`.

Two things to know:

- Edits broadcast as `snippet-changed` (not `screen-changed`), and the `update_snippet` lock guards them so a body edit and a wholesale `update_snippet` can't race.
- `$param` refs and `$if` branches are not `ComponentNode`s — no path-based mutation inserts them. To add a `$param` placeholder or `$if` branch, use `update_snippet` with a patched `tree`.

The canvas's snippet editor view uses exactly this surface — the Inspector targets `screenId: "snippet:<id>"` for every mutation it commits.

### Locator-aware tools

`compose` (`parentPath`), `update_props` (`patches`), `move_node`, `remove_node`, `inspect`, `update_snippet_instance`, `set_node_id` — every `path`/`parentPath`/`fromPath`/`toParent` field accepts either a path array or an `@id` string. `set_node_id` targets `ComponentNode` and `SnippetInstance` — param refs can't carry ids.

## Advisory prop warnings

`compose`, `update_props`, and `add_screen` validate props against the active library's manifest after the mutation succeeds and attach a `propWarnings: string[]` field to the result when something looks off — a typo'd prop name (with nearest-known suggestions), an enum value outside the declared set, or a boolean/number type mismatch. Warnings never fail the mutation: DOM passthrough props (`data-*`, `aria-*`, `className`, …) are exempt, components that declare no manifest props skip validation entirely, and `$param`/`$if` substitution values are ignored. Treat a warning as "this will probably render wrong" and self-correct in the same turn.

## Error model

Errors are discriminated unions with a `kind` field. Every mutation returns `Result<T, MutationError>`; routes map error variants to HTTP status codes and the MCP layer returns them as structured tool errors.

| `kind` | Meaning |
|---|---|
| `ScreenNotFound` | The named screen doesn't exist |
| `BoardNotFound` | The named board doesn't exist in the folder |
| `FrameNotFound` | The named frame doesn't exist on the given board; carries `boardId` + `frameId` |
| `BoardGroupNotFound` | The named sidebar group doesn't exist in `config.boardGroups`; carries `groupId` |
| `UnknownComponent` | `componentRef` not in the active palette; carries `suggestions[]` by Levenshtein distance |
| `InvalidPath` | Path doesn't resolve in the screen tree |
| `InvalidMove` | `move_node` would create a cycle or move into self |
| `LastScreen` | `remove_screen` refuses when only one screen is left |
| `ScreenInUse` | The strict removal variant (`removeScreenStrict`, HTTP layer) refuses when frames reference the screen; carries `usage: { boardId, frameIds[] }[]`. The MCP `remove_screen` tool cascades instead and never returns this |
| `ScreenIdConflict` | `add_screen` id collides with an existing screen |
| `ScreenChangedSinceRead` | A replace (`compose { mode: "replace" }`, `set_screen_tree`) from an agent whose last read of the screen is out of date: someone edited what it replaces since — on the canvas, on disk, or another session. Nothing is written. Carries `changed[]` (the nodes that differ, by `@id` or path) and a hint naming the `get_screen` read that brings the agent up to date. A node replace (`path`) is refused only when the change is inside that node |
| `ScreenIdExhausted` | Couldn't derive a unique screen id from the supplied name |
| `BoardIdConflict` | `add_board` id collides with an existing board |
| `BoardIdExhausted` | Couldn't derive a unique board id from the supplied name |
| `FrameIdConflict` | `add_frame` id collides with an existing frame on that board |
| `BadRequest` | Zod validation failed at the route boundary; carries the issue list |
| `SnippetNotFound` | The named snippet doesn't exist |
| `SnippetParamMismatch` | A snippet instance's `args` (its props in `compose`) don't match the declared `params` (missing required, unknown extras, type mismatch), or a `node` arg the body places as a child is no node. A string there is text and a list is several nodes; only something else, such as `{ "text": … }` or a scalar `children`, is refused |
| `SnippetCycle` | Snippet body would reference itself (directly or transitively) |
| `SnippetInUse` | `remove_snippet` refuses while anything still instantiates it; splits the referencers into `screenIds[]` and `snippetIds[]` (other snippets whose body embeds this one) |
| `SnippetIdConflict` | `add_snippet` id collides with an existing snippet |
| `IdNotFound` | An `@id` locator didn't resolve to any node in the screen; carries `id`, and a `hint` when the id lives inside a snippet instance or is a node's HTML `id` prop rather than its `$id` |
| `IdConflict` | Two nodes in the same screen share an `$id`; carries `id` + `paths[]` |
| `AnnotationConflict` | Two annotations on the same screen target the same locator |
| `AnnotationNotFound` | Annotation id doesn't exist on the named screen |
| `CanvasNoteNotFound` | Note id doesn't exist on any board |
| `ShadowedComponent` | A bare name resolved to Velloo's own component but was given props only the app's same-named component takes; nothing is written. Carries `nodes[]` (`at`, `ref`, `appComponent`, `props`) and a hint naming the qualified tag (`<Mantine.Text>`). `compose` raises it only when two app components of that name take the props: with exactly one, it writes that component and lists the names it read this way under `appComponents.read` (`name`, `as`, `props`, `nodes`). A tree passed as JSON (`add_screen`, snippet writes) and `update_props` always refuse |

## Initialize handshake

Server returns the standard MCP `initialize` response with surface-specific `instructions`. The shipped text lives in `packages/server/src/mcp/server.ts`.

**A screen's diagnostics are sent once, then only when they change** (`withDiagnosticsOnce`). Every write and capture carries them, and a run that compared four times was handed the same `theme/raw-color` list four times — some 40% of each result. An unchanged set for the same screen is replaced by `diagnosticsUnchanged` and its count.

**The instructions are written for a client that shows only their first 2,048 characters.** Claude Code cuts a server's instructions there and tells the model nothing about the rest (`VISIBLE_INSTRUCTION_CHARS`), and a brief that ran past it lost whatever came last — once that was the end of the app-matching guidance, the pointer to the guides and the live canvas URL; for a folder with a long framework intro it was the operating rules themselves. So every brief `buildInstructions` can write fits under it whole, ordered by what a session cannot work without — which design it is in, how to operate (`call_velloo`, `compose`), the canvas URL, open feedback threads, the design-system document, setting the design up for its app, then the framework's one-paragraph framing. What used to follow it moved to where it is read when it matters: a framework's vocabulary, emit and overlay notes (`FrameworkAdapter.mcpNotes`), an app recipe's notes and the Tailwind v3 caveat ride on `list_components`' unfiltered index (`framework`, `repo.recipeNotes`), which the brief sends the agent to first; an app's JavaScript theme is `get_theme`'s `appTheme`; running the app for `compare_to_url` opens the porting guide's loop. `mcp-instructions.test.ts` enumerates every combination of the brief's options — surface, framework, several designs, canvas or URL, comments, design-system document, setup state, app components, JavaScript theme, feedback — and holds each to the limit.

The arguments of the dozen operations most sessions call live in the façade tools' own descriptions (`CORE_CALLS` and `CORE_READS` in `surface.ts`) — a tool description is shown whole by every client, and the eval tapes showed five to eight `operation_schema` lookups a run for exactly those operations before they were listed there.

Guided sessions receive the compact dispatch contract, the rule to request one exact schema only when needed, and the pointer to the `velloo://guide/*` guides and `get_guide`, which reads one. Full sessions receive the complete native-tool guidance, summarized below:

- **What Velloo is.** A pinned shadcn snapshot embedded in the binary; the design folder ships pure data. Designs are static — click handlers, routing, and forms are no-op.
- **First-pass discovery.** Before composing screens, call `list_components` (the default index groups 292 components into ~66 families and costs about a fifth of a per-component list; `filter` to a family for its prop names), `get_theme`, `list_components { kind: "snippet" }`, and `list_boards`. For an overview of an existing screen, use `get_screen mode: "outline"` (compact `ref + $id + classSnippet` tree) before pulling the full JSON.

### Grouping a library too large to read linearly

At 292 components a flat listing is both expensive and unhelpful: most of it is
sub-pieces (`FieldLabel`, `TabsList`) presented as peers of their own root, and
~two thirds of the bytes restate `source`/`category`/availability that are
identical for all but a handful. Descriptors therefore carry two browsing
fields, both generated rather than hand-listed:

- **`group`** — the shelf (`forms`, `overlays`, `chat`, …), from
  `COMPONENT_GROUPS` in `@velloo/provider`. The shadcn snapshot maps
  file → group in `src/groups.ts`; other providers may leave it unset, and
  anything unset lands in a visible catch-all bucket.
- **`family`** — the compound root (`FieldLabel` ⇒ `Field`), derived from the
  vendored file so a new family needs no second list.

The same two fields drive the canvas Library panel. That panel used to keep its
own hand-written id list, which is how the 2026.09 refresh left 20 new families
unbrowsable with nothing failing; the snapshot's manifest test now asserts every
vendored family is deliberately grouped.

Usage notes (`designModeNotes`) exist for the same reason and are scoped to one
job: naming the component that replaces a hand-rolled `Box` stack. Prop names
already say what `Field` accepts; only a note says that a label + control +
help-text stack is what it is *for* — which matters most for the families that
postdate most models' training data.
- **Velloo is the design source; you are the bridge to code.** When asked to implement, call `emit_code` (per screen) or `emit_snippet` and write the real file in the user's stack — Velloo's output is IR, not finished JSX.
- **Prefer semantic theme tokens** (`bg-background`, `bg-card`, `text-foreground`, `text-muted-foreground`, `border-border`, `bg-primary`, `bg-accent`) over raw Tailwind palette colors so designs auto-flip under `screenshot mode: "dark"` and survive theme changes. Use raw palette only for *intentional* accent colors that should not theme-flip — and mark those nodes with `data-accent: "ok"` so the `theme/raw-color` diagnostic exempts them.
- **`diagnostics` are a triage signal, not a gate.** Read each entry's path and message and decide.
- **Use `compose`** to land whole subtrees in one call. The bulk forms (`update_props` / `update_frame` with `patches`) collapse N round-trips into one persist + one undo entry; `batch` covers multi-tool sequences atomically.
- **Use `@id` locators** for anchors you reference more than once. Set `vellooId="hero-cta"` in `compose`, or call `set_node_id` to retroactively name a node. Ids survive sibling insertions.
- **Snippet instances are opaque.** Design for variation up-front: boolean params + `$if`, `enum` params for full-className swaps, `node` params for slot composition, `extraClassName` for one-off per-instance tweaks.
- **Always call `render_snippet` after `add_snippet`** — `$param` wiring bugs and `$if` truthy-coercion mistakes are silent at definition time and only surface at instantiation.
- **One tree per screen.** Viewport size is a property of each `frame` placement. Different viewport renderings of the same screen → multiple frames pointing at the same screen (edits sync). Different layouts per breakpoint → separate screens with their own frames.
- **`screenshot mode: "compare"`** renders light + dark side-by-side in one PNG — the fastest signal that the design actually adapts.
- **Annotations are guidance.** `list_annotations(screenId)` returns markdown notes the designer attached to specific nodes. Each annotation carries a `resolved` path (null when the targeted node has been removed — low-priority, the note is stale). Read-only.

## Missing design (the config names one that is gone)

An agent's config outlives the design it names: Claude Desktop's holds an absolute path, a project's `.mcp.json` a name from `velloo.json`. When that design was moved or deleted, `velloo mcp <design>` (stdio) still starts, **unbound**: `instructions` carry the reason and how to repair the config, and `open_design` is the only tool. It never falls back to another design. In a terminal, or with `--http`, the command fails with the reason instead. Implementation: `packages/server/src/mcp/unbound.ts` (`missingDesignInstructions`), wired in `packages/cli/src/commands/mcp.ts`.

## Format gate (folder needs migration)

When the design folder's on-disk format doesn't match the binary (`schemaVersion` in `.design/config.json` vs `CURRENT_SCHEMA_VERSION`), the canvas daemon refuses to boot — so `velloo mcp` (stdio) serves a **degraded gate session** instead of dying, because the spawning agent can't read a dead process's stderr. Implementation: `packages/server/src/mcp/format-gate.ts`, wired in `packages/cli/src/commands/mcp.ts`.

- `initialize` succeeds; `instructions` explain the mismatch and how to resolve it.
- Folder **older** than the binary: one tool is advertised, `upgrade_design_folder`, which runs the same migration as `velloo upgrade` (stops any daemon, rewrites, validates). Its result tells the agent to reconnect the MCP server to load the real design tools.
- Folder **newer** than the binary: no tool — the instructions say the velloo CLI itself must be updated, then reconnect.

The same version check runs *before* any daemon spawn (`assertFolderFormatCurrent` in `packages/cli/src/daemon/runtime.ts`), so `velloo run` fails immediately with the `velloo upgrade` hint instead of waiting out the daemon health timeout.
