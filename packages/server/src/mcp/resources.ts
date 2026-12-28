import {
  type McpServer,
  ProtocolError,
  ProtocolErrorCode,
  ResourceTemplate,
} from "@modelcontextprotocol/server";
import { z } from "zod";
import type { CanvasAuth } from "../cloud.ts";
import { freeAccountFacts } from "../free-account.ts";

/**
 * Long-form guides, served as MCP resources rather than tool descriptions.
 *
 * The prose here is the same hard-won guidance that used to live inline on
 * `add_extension`, `compare_to_url`, `import_theme`, `add_snippet` and the
 * boot instructions — several thousand tokens that every session paid for
 * whether or not it ever touched those tools. A resource is fetched on demand,
 * so the resident cost drops to one listing line each.
 *
 * The rule for what belongs where: a tool's `description` says WHAT it does and
 * WHEN to reach for it, in one or two sentences, and names its guide. The guide
 * carries the rest — parameter semantics beyond the schema, failure modes,
 * worked examples, and the judgement calls that only matter once you are
 * actually doing the thing.
 */

interface Guide {
  /** Human title, shown in the resource listing. */
  title: string;
  /** One line — this is what a session pays for at boot, so keep it short. */
  blurb: string;
  body: string;
  /** A section written when the guide is read, for what only the cloud can say. */
  live?: (auth: CanvasAuth | undefined) => Promise<string>;
}

/** What a free account includes now, as the cloud states it. */
async function freeAccountSection(auth: CanvasAuth | undefined): Promise<string> {
  const status = await auth?.status().catch(() => null);
  return `\n\n## What a free account includes\n\n${freeAccountFacts(status ?? {})
    .map((fact) => `- ${fact}`)
    .join(
      "\n",
    )}\n\nThese come from Velloo Cloud as you read this. Quote them, not amounts you remember.`;
}

const GUIDES: Record<string, Guide> = {
  snippets: {
    title: "Snippets",
    blurb: "Params, slots, $if, reuse vs inline.",
    body: `# Snippets

A snippet is a named, reusable subtree with typed params. Create it once with \`add_snippet\`, then place its PascalCase name with \`compose\` like any other JSX tag. Snippets emit as real React components on \`emit_code\`, with a typed \`className?: string\` prop.

## Param placement

\`params\` declares typed inputs; placeholders inside the body are \`{ "$param": "name" }\` refs substituted at render time. **Placement depends on the param type:**

- A \`node\` param fills a child slot — put \`{"$param":"slot"}\` directly in a \`children\` array.
- A scalar param (string/number/boolean/icon/color/enum) fills a prop value — put \`{"$param":"title"}\` as a prop:
  \`{"$ref":"Heading","props":{"children":{"$param":"title"}}}\`

A string or number \`$param\` placed directly in a \`children\` array renders as its text, like a bare string written there. A boolean one is an error: branch on it with \`$if\`.

## Structural variance is not a reason to inline

**If the STRUCTURE varies between instances, that is still one snippet — declare a \`node\` param.** Rows whose leading mark is an icon, or a logo, or nothing at all are three fillings of one \`node\` slot: not three snippets, and not a reason to inline the repetition.

Add \`optional: true\` and an omitted slot renders and emits nothing, so the "or nothing at all" case needs no placeholder. A \`node\` param accepts one node or an array that renders as siblings.

Only scalar values belong in scalar params. Notably an \`icon\` param bakes ONE lucide glyph into the emitted JSX for every instance, so a per-instance icon must be a \`node\` param.

Inlining repeated structure instead of parameterizing it is the most common and most expensive mistake here — it bloats the screen JSON and turns every later edit into N edits.

## Variation axes

- \`{"$if": "paramName", "then": <value>, "else": <value>}\` — picks a branch by truthiness of \`args.paramName\`. **Boolean params only.** Non-boolean truthy values "work" via JS coercion but you will trip on edge cases (empty string is falsy, the string \`"false"\` is truthy). Declare these params as \`type: "boolean"\`.
- String params (\`tone\`, \`variant\`) for full-className swaps when the variation is more than two-way.
- \`type: "node"\` params when the structure varies per instance.
- \`className\` on a snippet tag (or \`update_snippet_instance\`) — a one-off Tailwind suffix appended to the body root. Cascades through nested snippet roots.

## Verify every new definition

**Always call \`render_snippet\` after \`add_snippet\`.** \`$param\` wiring bugs — placeholder did not expand, gradient missing, \`$if\` truthy-coerced wrong — are silent at definition time and only surface at instantiation. Preview before stamping.

## Editing

- One node in ONE instance ("this card's badge is red") → \`update_snippet_instance { path, innerPath, propPatch }\`.
- One node across ALL instances → \`update_snippet { patch: { innerPatch: { innerPath, propPatch } } }\` — no need to resend the body.
- Replace the whole body → \`update_snippet { patch: { tree } }\`.
- Change one instance's inputs → \`update_snippet_instance { path, argPatch }\`.

Reference a snippet by its PascalCase tag from \`list_components\`: \`<SiteHeader title="…" />\`. The restricted JSX compiler resolves the persisted kebab id automatically and validates its params before writing.`,
  },

  components: {
    title: "Component vocabulary",
    blurb: "Shelves, families vs Box stacks, icons, raw CSS.",
    body: `# Component vocabulary

## Reading the catalog

\`list_components\` returns *families* on shelves, not a flat list of names. Each shelf says what its components are for; each family lists the \`pieces\` you compose inside it.

| Shelf | What lives there |
| --- | --- |
| Actions | Button, ButtonGroup, Toggle |
| Forms & Inputs | Input, Field, InputGroup, Select, NativeSelect, Combobox, Checkbox, Switch, Slider, Calendar |
| Display | Card, Item, Table, Avatar, Badge, Skeleton, Kbd |
| Feedback | Alert, Empty, Progress, Spinner, Toaster |
| Navigation | Tabs, Breadcrumb, Pagination, Accordion, NavigationMenu, Menubar |
| Overlays | Dialog, Sheet, Drawer, Popover, DropdownMenu, ContextMenu, HoverCard, Tooltip |
| Layout | ScrollArea, Separator, AspectRatio, Carousel |
| Typography | Heading, Text, Prose |
| Visuals | Icon, Image, Gradient, SVG, Chart, Placeholder |
| Chat & AI | Message, Bubble, Attachment, Marker |

## Reach for the family, not a Box stack

The most common waste is rebuilding something the library already has. Check the shelf first:

| If you're about to build… | Use |
| --- | --- |
| Label + input + help text + error | \`Field\` (+ \`FieldGroup\`, \`FieldSet\`) |
| An input with an icon or unit inside its border | \`InputGroup\` |
| A settings row, file row, notification row | \`Item\` (+ \`ItemGroup\`) |
| A "no results yet" panel | \`Empty\` |
| Buttons welded into a segmented control | \`ButtonGroup\` |
| A keyboard shortcut hint | \`Kbd\` |
| A plain option list | \`NativeSelect\` (\`Select\` is for rich rows) |

A hand-built version loses the library's spacing, focus and disabled states, and dark-mode behavior — and \`emit_code\` then hands the developer a div stack instead of the component their app already imports. \`Box\` is still right for the *page* scaffolding around these.

## Layout

Use \`Box\` (a plain div) for every flex/grid wrapper. \`Box as="span"\` / \`"strong"\` / \`"a"\` renders an *inline* element — inline tags get their natural inline display, so inline runs do not stack vertically.

Reserve \`Card\` for actual card surfaces: it ships card chrome, and only *image* cards clip to the rounded corners, so an outside-the-box child (a \`-top-3\` "Most popular" badge) can overflow a bare Card.

## Text

Text content for \`Heading\`, \`Text\`, \`Button\`, \`Badge\`, \`Label\` goes in the \`children\` prop — there is no \`text\` prop.

The \`children\` **array** (\`node.children\`) is for nodes. Text written beside an element — \`<li>Remote <a>Apply</a></li>\` in \`compose\`, or a bare string in the array — is a **text node**, \`{ "$text": "Remote " }\`: it renders as bare text with no element of its own, so it takes its type and color from its parent and no rule in the app's stylesheet can restyle it. It has a path like any child; change it with \`update_props { propPatch: { children: "…" } }\` and style the element it sits in.

For **inline rich text** — a styled span mid-sentence, like a gradient word in a headline — put an array in the \`children\` **prop**, mixing strings and nodes:

\`\`\`json
{"$ref":"Heading","props":{"children":["You get ",{"$ref":"Box","props":{"as":"span","className":"text-primary","children":"the math right"}}]}}
\`\`\`

Text runs keep their exact spacing; inline nodes flow inline. A plain string \`children\` is still the common case.

The run is \`Box as="span"\` when it should inherit the line's type, or a \`Text\` inside a \`Text\`, which renders a \`<span>\` that inherits the line's type too unless it names a \`variant\` of its own. Nothing block-level goes inside a \`Text\` — not a \`Heading\`, a plain \`Box\` or a \`Divider\`: it is a paragraph, and a paragraph cannot hold one (\`render/paragraph-nesting\`).

## Icons and imagery

\`Icon\` takes a lucide-react name as its \`name\` prop — PascalCase ("ArrowRight") or kebab-case ("arrow-right") both resolve. A name matching no lucide icon renders a fallback "?" glyph, and the mutation result carries an advisory warning.

For placeholder imagery (avatars, hero shots) use the \`Placeholder\` component rather than faking one with gradient divs.

## Raw CSS when no utility fits

An object \`style\` prop is supported for CSS no utility expresses cleanly — a \`radial-gradient\` dot-grid, a custom \`backgroundSize\`, a one-off \`clipPath\`:

\`\`\`json
{"$ref":"Box","props":{"style":{"backgroundImage":"radial-gradient(…)","backgroundSize":"14px 14px"}}}
\`\`\`

It renders inline and \`emit_code\` writes a \`style={{…}}\` JSX prop. Reach for utility or arbitrary classes first where they exist — they keep theme-awareness, and classes passed through snippet *string params* compile fine. Reserve \`style\` for literal CSS.

(On a non-Tailwind folder the \`style\` **channel** of \`update_props\` is the normal way to style; this note is about the raw prop on a Tailwind folder.)`,
  },

  boards: {
    title: "Boards, frames, and groups",
    blurb: "Placements, flows, groups, archiving, board themes.",
    body: `# Boards, frames, flows, and groups

## The model

A screen has ONE tree. Viewport size is a property of each \`frame\` *placement* on a board, not of the screen.

- Different viewport renderings of the same screen → multiple frames pointing at the same screen. Edits sync.
- Different layouts per breakpoint → separate screens, each with their own frames.

## A screen can name its route

\`update_screen { patch: { route: "/settings" } }\` records the app path a screen stands for (\`init\`'s route scan fills it in for the screens it scaffolds; \`add_screen\` takes it too). The canvas mount hands it to the host framework's router — so an app's own header or nav rail, rendered as the repository component it is, highlights the item the real page would instead of defaulting to the root path.

Set it on any screen you build for an existing page. Leave it off for a screen that is not a page — a component study, a flow step.

A frame's optional light/dark \`scheme\` is placement-level and only a review affordance: it pins how that one frame renders the shared tree. It does not create a dark layout variant. \`scheme: null\` returns the frame to the canvas default.

## A board can be a flow

Arrows between frames turn a board into a flow spec — a registration, a checkout, a subscription change — that someone reviews on the canvas and an agent implements from. \`connect_frames\` draws them; \`get_board\` reads the board back with \`flow\`: its steps, their states and the transitions between them (\`mode: "flow"\` returns that alone).

An arrow says one of two things:

- **A transition** — \`{ from, to, label }\`. From this step, \`label\` happens ("Submit", "Skip for now") and the user is on \`to\`.
- **A state** — \`{ from, to, state, label }\`. \`to\` is the *same step* as \`from\` in that state, and \`label\` is when ("Email already taken"). The conventional states are \`loading\`, \`empty\`, \`error\` and \`success\`; any short name works. The frame the state arrows start from is the step's default.

\`state\` says what *step* a frame belongs to, not only what kind of screen it is. The screen a person lands on next is another step, however much it is where success leads: leave \`state\` off that arrow. Arrows that lead back into their own step are plain transitions: "Try again" from the error back to loading, "Edit email" back to the form. Sent with a \`state\` anyway, such an arrow is kept as the transition and named in \`readAsTransitions\` — it never needs a second copy of a screen to point at.

A state is the same place in the app as its step: one route, one component, several things it can show. Only steps carry a \`route\`.

States are separate screens (one tree per screen), so build each one — usually \`add_screen { fromScreenId }\` from the default, then change what differs — frame it beside the default, and join it with a state arrow. Chains read naturally: form → \`loading\` → \`error\` is "it was sent, then it failed". A frame is one state of one step, and a step's states can't loop.

\`\`\`
connect_frames { edges: [
  { from: "signup-1", to: "signup-sending-1", state: "loading", label: "Submit" },
  { from: "signup-sending-1", to: "signup-taken-1", state: "error", label: "Email already taken" },
  { from: "signup-sending-1", to: "verify-1", label: "Account created" },
  { from: "signup-taken-1", to: "signup-1", label: "Try again" }
] }
\`\`\`

A board holds one arrow per ordered pair of frames, so \`from\` + \`to\` name it: send the pair again to change its \`label\` or \`state\` (null clears), or with \`remove: true\` to erase it. Removing a frame removes its arrows.

**Arrows are a spec, not behaviour.** Nothing runs on the canvas and \`emit_code\` emits nothing for them — labels are plain words, never conditions to evaluate. Implementing a flow is: \`get_board\`, then \`emit_code\` each step's and state's \`screen\`, and write the routing, requests and state handling in the app's own idiom — a route per step (its \`route\`, where it has one), and the step's states inside that route's component. A state with \`after\` follows that state rather than the default: loading, then the error.

The flow read also reports what the drawing leaves open: \`starts\` (the steps it is entered at) and \`ends\` (every frame nothing leaves, bar loading and error states — so one you didn't mean to be an end is a frame you forgot to lead on from), frames that are \`unconnected\`, and \`gaps\` — today one rule, a step with a \`loading\` state and no \`error\` state. \`connect_frames\` returns the last two with the write that drew the arrows. Treat a gap as a question for the user, or design the missing state; don't paper over it in code.

## Sidebar groups

A group is an area of work — "Side pane", "Account page", "Brand" — holding a set of boards. \`list_boards\` reports each board's \`group\` by name; pass that name to \`add_board\` / \`update_board\` to file a new board alongside it, or a *new* name to create the group on the spot. \`update_board { patch: { group: null } }\` unfiles it.

File a board you create into the group its work belongs to rather than leaving it loose. But do not reorganize the user's existing groups — renaming, recoloring and deleting them is theirs to do in the canvas.

## Archived boards are the user's filing cabinet

\`list_boards\` shows live boards only. A board the user archived is hidden there, in the canvas sidebar, and in a default publish — its frames and screens are kept, but you can't change them: a write to an archived board, or to a screen only archived boards show, fails with \`BoardArchived\`.

Pass \`includeArchived: true\` to see them; they carry \`archivedAt\`. To work on one, ask the user first; \`update_board { patch: { archived: false } }\` brings it back, the one change an archived board takes. Prefer \`update_board { patch: { archived: true } }\` over \`remove_board\` when they want one out of the way.

## Themes attach to boards

Never to screens or frames. A board pins a named theme via \`update_board { theme }\` and every frame on it renders with that palette; unpinned boards use the folder default. See velloo://guide/theme.`,
  },

  extensions: {
    title: "Extensions",
    blurb: "Your app's components, live islands, codegen imports.",
    body: `# Extensions

An extension registers a user-owned custom component into the design folder so it can appear in screen trees. The user already implements it in their app; \`add_extension\` tells Velloo about it. The canvas renders a dashed placeholder card (id + resolved props + importPath — good enough to design layout against) and \`emit_code\` produces a correct import.

## When to use

A screen needs a component the active library does not have: your app's bespoke \`DataTable\`, a brand-specific \`Hero\`, a custom \`Chart\`.

## When NOT to use

- **Compositions of existing components** → \`add_snippet\`. Snippets are subtrees with typed params, and they render for real.
- **Swapping a whole library palette** → pin the screen's \`library\` instead.
- **Variations on an existing component** → props or class overrides.

## Props schema

Each prop entry has \`name\`, \`type\` (free-form TS-shaped string, for display), \`optional\`, and a \`control\` of \`boolean | number | string | color | enum | icon\` (\`enum\` also takes \`enumValues: string[]\`). \`defaultValue\` (string) shows in the placeholder when the prop is not set. This mirrors a library component's manifest entry — the inspector renders the same controls.

## Live preview (\`render: "live"\`)

For components whose visual fidelity needs the real implementation — charts above all — pass \`render: "live"\`. Velloo bundles the actual component from the app (resolved from \`importPath\` against the host app and its \`node_modules\`) and client-mounts it in the canvas, and in \`screenshot\` / \`compare_to_url\` / \`render_snippet\`.

The component must be browser-renderable (no server-only imports). The preview is visual-only — clicks select the node — and any bundle or render failure falls back to the placeholder.

The built-in \`Chart\` node already previews via echarts and needs no extension, but it will NOT pixel-match an app built on recharts/visx/chart.js. Porting a charts-heavy app, reach for a \`render:"live"\` extension of the app's own chart component.

In a monorepo folder (\`config.hostApps\` names several apps), also pass \`app: "<key>"\` so the island bundles from the component's own app.

## Codegen

\`emit_code\` writes \`import { <id> } from "<importPath>"\` exactly as supplied — use the alias the app actually uses (\`@/components/data-table\`).

## Shadowing

An extension shadows a library component with the same id (your \`Button\` wins over shadcn's on every screen). The response surfaces \`shadowedLibraryComponent\` when this happens, so you can rename if it was unintentional.

## Example

\`\`\`
add_extension({
  id: "PriceChart",
  importPath: "@/components/charts/PriceChart",
  render: "live",
  props: [{ name: "data", type: "Point[]", optional: false, control: "string" }],
  description: "Recharts price chart"
})
\`\`\``,
  },

  porting: {
    title: "Porting an app (code-to-design)",
    blurb: "Porting an app's pages, and verifying fidelity.",
    body: `# Code-to-design: porting an existing app

**Re-express — do not clone.** The extract is evidence, not a tree.

## Set the design up for its app first

Once per design, before the first screen — it is what makes everything after it trustworthy, and it is cheapest while nothing is drawn yet.

1. **Theme and fonts.** \`import_theme\` the app's stylesheet (dry run, then \`apply: true\`) and work through its \`notImported\`. Fonts \`next/font\` loads are imported with the rest (\`fonts\` in the result); one it could not trace (a \`<link>\`, \`@font-face\`) you set yourself with \`set_theme { fonts }\`, and what it says about the dark palette is yours to report. \`velloo init\` ran this same import, so on a fresh design it mostly confirms. An app themed in JavaScript has no stylesheet to import: \`velloo init\` read its Mantine or MUI theme module (\`get_theme\`'s \`appTheme\` names it), so compare \`get_theme\` with that file and \`set_theme\` what differs. Then \`score_theme_contrast\`.
2. **The preview entry.** \`preview_status\`: when it is not \`valid\`, \`set_preview_entry {}\` writes the suggested entry (the app's stylesheets and providers, with an in-memory router); extend it with \`{ source }\` when a component needs more. An app with no components of its own skips this and the next step.
3. **Every component, in one render.** \`check_components\` mounts each of the app's own components at the props its call sites pass and returns a contact sheet. Look at it. Fix what the \`problems\` share before anything else: \`variantsIdentical\` on several components is one cause — a stylesheet the entry doesn't load, or colours the app's Tailwind config defines that the theme lacks (add them: \`set_theme { tokens: { "palette.<name>": … } }\`). Re-run with \`ids\` until the list is what you can explain.
4. **The design language.** \`set_design_language { intent, rules }\` — what the design is going for and the Do's and Don'ts the code visibly holds to. The component notes in \`list_components\` are the app's own authors saying how a part is meant to be used; quote them rather than inventing rules. The user reviews and edits them on the canvas.

Then tell the user, in three short lists, what is exact, what is adapted or proxied, and what you could not verify.

## The loop

**Run the app yourself.** Velloo never starts it, and every comparison below is against the real page: \`compare_to_url\` and its \`topMismatches\`, fixed in order. When it can't run here, say what's missing rather than designing from memory.

**1. Import the theme first.** \`import_theme\` with the app's globals.css (\`cssPath\` — absolute, or relative to the host app root, since globals.css lives OUTSIDE the design folder). Dry-run first, then \`apply: true\`. Do this BEFORE any composition, so semantic slots, the raw \`palette.*\` passthrough (brand vars like \`--ink\`, scales like \`--primary-600\`), fonts, and the tailwind.config's \`theme.extend\`/\`container\` all resolve — then verbatim app classes like \`bg-ink\` render as-is. Tweak entries with \`set_theme { tokens: { "palette.<name>": … } }\`; mutations report unresolved classes beside their paths. See the \`theme\` guide.

**2. Build into the existing screen.** Read the page's source alongside \`list_components\`, then call \`compose { mode: "replace", jsx: … }\` on the route-scan's placeholder screen. (\`add_screen\` on a scanned route returns \`ScreenIdConflict\`.) Strip handlers, state and data-fetching; inline representative copy as literals; keep Tailwind classes verbatim, since shadcn apps share Velloo's component vocabulary and most tags map 1:1.

**3. Map components snippet-first, extension-second.** A presentational custom component (FeatureCard, PricingRow) becomes a snippet with typed params — snippets render for real. A complex app-specific component (DataTable, charts) becomes \`add_extension\` with its real importPath, so capture → redesign → emit never loses component identity.

**4. Verify with \`compare_to_url\`** at the same viewport, and read the result as described below.

## Reading the result

\`similarity\` is a pixel ratio, not a verdict: 0.85+ is a faithful structural port, and the last few points are usually antialiasing and image decoding you cannot fix. Work \`topMismatches\` in order — each ranks a region and names the node responsible (share of diff, rect, node ref/id/path) — rather than chasing the number; fonts and imagery legitimately differ.

**When it stops localizing, stop working it.** If the first line covers most of the render and holds nearly all the changed pixels, with the rest rounding to zero (the result's \`note\` says so), the diff has not found a cause — it is naming the root node and repeating the score. That happens at 0.89 as readily as at 0.2, and at 0.89 it is more dangerous, because the number looks close enough that the list gets trusted. A difference spread evenly across a page is **one value wrong everywhere**, not many nodes wrong locally: a font that did not load, a base size, a line-height, a border width, a surface colour. Read that region's \`styleDiff\` for the resolved properties that disagree, change the one token, and compare again. Nudging children of the root will move the number sideways for as long as you are willing to keep doing it.

\`styleDiff\` is the part worth reading closely. For the worst regions it names the **resolved computed properties** on both sides, design versus page: the padding the browser actually applied, the font-size that actually won. Use it instead of reasoning backwards from class strings about which utility took effect — a class list tells you what was asked for, and \`styleDiff\` tells you what happened. A difference that appears there and nowhere in your classes usually means an inherited value or a host stylesheet you have not accounted for. Each entry carries the node's current \`classes\`: correct them and send them back with \`update_props { screenId, patches: [{ path, style }] }\` — every node in one call, without re-reading or re-sending the screen.

\`textDiff\` is the copy the two sides disagree on, which the score is too coarse to show: a changed opening hour or price is a few glyphs in a page of thousands. \`changed\` pairs the page's wording with the design's and names the node, \`missing\` is text only the page shows, \`extra\` text only the design shows. Each line is an element's text with its inline children in place; the same words cut into different elements are not reported. It is reported only when most of the copy already agrees — a design still missing sections gets no list. Fix what is real copy. On a page with live data (a feed, today's numbers) the differences are the data moving, not the design — leave them.

\`heightDelta\` and \`contentSimilarity\` separate two failures the single score conflates: a design that is right but taller than the capture, and one that is the right height but wrong inside it. When heights differ, \`contentSimilarity\` scores only the overlap — trust it over \`similarity\` while you are still fixing layout.

## When the capture is not your page

**If the result is \`unverified\`, STOP — the similarity is meaningless there.**

- \`redirected\` / \`authWall\` — the URL bounced to a login page. Pass \`source.auth\` (\`storageStatePath\`, or \`cookies\`/\`localStorage\`), or use a capture session (below).
- \`pageError\` — the target app is throwing or rendered blank. Fix its dev server first; a data-heavy page that paints a loading spinner needs a higher \`settleTimeoutMs\`.

A full-page capture scrolls the live page end to end first, so sections that reveal on scroll and lazy images are in it. Two things it can't settle: a page that hides its sections again by scroll position (AOS without \`once\`) is captured as the top of the page leaves it, and an endless feed is cut off — \`scrollTruncated\` says so, and \`fullPage: false\` compares the top instead.

A page wearing something the design deliberately leaves out — a cookie banner, a chat launcher, a promo bar — is compared without it by naming it: \`source.hide: ["#cookie-banner", ".chat-launcher"]\` takes those selectors out of the live page (\`display: none\`) before it is captured, so their space closes up as if they were never there. The result's \`hidden\` counts what each selector removed; a 0 is a selector that matched nothing, so check the page's markup rather than assuming it worked. Hide what is not part of the design; never hide a region to raise the score.

If you cannot get a real capture, leave the screen flagged unverified and tell the user, rather than iterating against a page you never saw.

For a DYNAMIC page whose content changes between loads (feed, dashboard, per-user content), pass \`source.cache.freeze: true\` so repeated calls diff against ONE frozen capture instead of drifting live content. \`cache.ttlMs\` bounds staleness; \`cache.refresh: true\` re-samples after you have changed the target app.

## Known canvas-vs-app gaps

Do not chase the small similarity dip these cause:

- \`dark:\` variant classes are inert. Velloo dark mode swaps token values, not a class — use the semantic token instead.
- Radix \`AvatarImage\` SSR-captures as its fallback. Re-express avatars as \`Image\`.
- The app's vendored shadcn may predate the snapshot. Re-add drifted classes explicitly.
- The headless render substitutes some emoji and does not fetch remote images. Use \`upload_asset\` + a local \`Image\`/\`Placeholder\` for art you need pixel-faithful.

Data-heavy pages get fixture copy — designs are static by construction.`,
  },

  capture: {
    title: "Browser capture",
    blurb: "Pages behind a login: capture sessions.",
    body: `# Browser capture

When the target is behind a login, on staging, or on a third-party site, \`start_capture_session { url }\` opens a real browser window that the USER drives.

## It is not blocking

It returns a \`sessionId\` IMMEDIATELY and does not wait for the session. Never treat it as blocking, and never re-call it to "check" — poll \`list_captures\` instead.

Tell the user plainly what to do: log in, then hit **Capture page** in the velloo toolbar on each page you need, then **Done**.

## Reading the evidence

Read each result with \`get_capture\`. You get:

- \`files\`, with an absolute \`path\` each. **\`page.png\` is the authoritative reference — open it.** Everything below is a digest of it, and a digest of a page is not the page: design from the outline alone and you will ship what the outline happened to preserve;
- a structural \`outline\`, one line per node as \`tag "text" [w×h @x,y]\`. Repeated blocks are marked — a run of identical siblings is ONE component instantiated N times, so build a snippet, not N copies. Read the coordinates, not just the sizes: a 163×40 box is a caption in flow and a pill floating over a carousel, and only \`@x,y\` says which;
- \`HIDDEN\` / \`OFFSCREEN\` markers on nodes that lay out but do not appear in \`page.png\` — a hover-only panel, a fade-in awaiting script, an off-stage carousel slide. A marked node's *contents* are marked too. Do not build these as ordinary content: a static capture cannot show what they look like when revealed, so either leave them out or say plainly that you modelled rather than designed them;
- \`themeCss\`, the page's real custom properties including any dark block, to feed \`import_theme\` BEFORE composing. Check that call's \`coverage\` — an app that names its vars on its own convention maps zero semantic slots and leaves your palette untouched while still reporting hundreds of changes;
- \`fonts\`;
- downloaded image \`assets\` for \`upload_asset\`.

\`full: true\` returns every node with its computed styles. Reach for it whenever the outline is deciding a layout question for you.

Then **re-express the page with real components — do not transcribe the DOM node-for-node.**

## Verifying against a capture

Verify with \`compare_to_url { source: { captureId } }\` rather than a live \`url\`. A stored capture is already past the login and frozen, so it cannot bounce to a login page or drift between calls — a stability a live gated URL never has.

\`source.auth\` (\`storageStatePath\` / \`cookies\` / \`localStorage\`) remains the manual alternative when you already hold a session.

Captures live outside the design folder and the user can delete them. You never see session cookies.`,
  },

  theme: {
    title: "Theme and typography",
    blurb: "Tokens, presets, importing CSS or DESIGN.md, fonts, type.",
    body: `# Theme and typography

The token model is shared across frameworks — prefer theme tokens over hard-coded values in any style channel.

## Prefer semantic tokens

Prefer semantic theme tokens (\`bg-background\`, \`bg-card\`, \`text-foreground\`, \`text-muted-foreground\`, \`border-border\`, \`bg-primary\`, \`bg-accent\`) over raw Tailwind palette colors (\`bg-zinc-900\`, \`text-white\`, \`text-emerald-400\`). Semantic tokens auto-flip under \`screenshot mode: "dark"\` and survive theme changes; raw palette colors render identically in both modes. Use raw palette only for *intentional* accent colors that should NOT theme-flip.

## set_theme

One verb for the whole token document. Pass any combination:

- \`tokens\` — a path→value patch (\`{ "colors.primary.DEFAULT": "#4f46e5", "radius.md": "0.5rem" }\`).
- \`fonts\` — font roles. Declare a display face (role \`"display"\` → class \`font-display\`) before composing. Google Fonts load in design mode and emit into globals.css.
- \`typeset\` — the typographic *rhythm*: three controls (\`size\`, \`leading\`, \`flow\`) that the entire type ladder derives from, plus which font role paints headings vs body.
- \`customCss\` — keyframes, grain/noise textures, clip-paths, \`::selection\`.
- \`from\` — reseed the palette wholesale: \`{ preset: "<name>" }\` for a named starter palette, or \`{ seedColor: "#4f46e5" }\` to derive one from a single color.

\`theme:\` targets a named theme; omitted, it edits the folder default.

**Set the typeset once, early.** One call re-proportions every screen coherently, and it is the difference between "shadcn defaults" and a designed page. Retune the rhythm rather than overriding \`text-*\` node by node.

## Importing an app's stylesheet

\`import_theme\` seeds the theme from an existing app's CSS instead of picking colors by hand. It parses shadcn-convention custom properties — \`:root\` / \`.dark\` \`--background\`-style vars (raw HSL triplets or any CSS color) and Tailwind v4 \`@theme\` \`--color-*\` vars, with \`var()\` indirection resolved — plus \`--radius\` and \`--font-*\` roles.

**It also captures every non-semantic color var into the theme's \`palette\`**: numeric scales (\`--primary-600\`), extra roles (\`--success-500\`), bare brand names (\`--ink\`). That is what makes verbatim app classes like \`bg-primary-600\` / \`bg-ink\` resolve literally on the canvas instead of silently falling back. \`palette.*\` entries are raw passthroughs that do not theme-flip, unlike the semantic \`colors.*\` slots.

Slots the CSS does not declare keep their current values. The corner scale is the exception: \`--radius\` is the base the \`rounded-*\` steps derive from, so a stylesheet that states it replaces the theme's scale with that base, plus any \`--radius-<step>\` it names outright. The steps this drops are listed in \`changes\` with \`to: null\`.

A stylesheet with no custom properties has nothing to import, and \`import_theme\` says so. That is the normal case for an app themed in JavaScript — a Mantine, MUI, Chakra or antd theme object handed to its provider. \`velloo init\` reads a Mantine or MUI theme module itself (the primary, body colours, radius and fonts; for Mantine the colours its components paint with by default too), so compare \`get_theme\` with the theme object before setting anything and change only what differs. For the others, and for what init could not read, set Velloo's tokens with \`set_theme\`; when the screen is built from the app's own components, they take the app's theme from the preview entry (\`preview_status\`, then \`set_preview_entry\`).

Given a \`cssPath\`, it follows the stylesheet's relative \`@import\`s inside the app, so an entry sheet that is only \`@import "tailwindcss"; @import "./theme.css";\` imports the tokens \`theme.css\` holds; \`importedStylesheets\` lists the files read. A package import is not followed — pass that file's own path.

Given a \`cssPath\`, it also reads the nearby tailwind.config (or an explicit \`tailwindConfigPath\`) and ingests its \`theme.extend\`: brand \`colors\` → \`palette\`, named \`spacing\` → spacing tokens (\`w-icon-rail\`), \`boxShadow\` → \`shadows\` (\`shadow-card\`), \`fontFamily\` → font roles, \`keyframes\` + \`animation\` → \`--animate-*\`. CSS-derived values win over config literals of the same name. It also applies the app's \`container\` config so \`class="container"\` centers/pads/caps to match, reporting the equivalent \`container.suggestedClasses\` if you would rather wrap content explicitly.

**Dry-run by default** — returns the would-be token changes; pass \`apply: true\` to persist.

**Read \`coverage\`, not \`changeCount\`.** They answer different questions. An app whose vars follow its own convention rather than shadcn's (\`--smtc-background-web-page-primary\`) matches no semantic slot at all: every var lands in \`palette.*\`, the call reports hundreds of changes and zero warnings, and \`colors.background\` / \`primary\` / \`card\` / \`border\` stay on whatever the scaffold shipped. \`coverage.summary\` says which happened. When \`semantic\` is 0, the import has given you the app's colors but none of its *roles* — map the slots yourself with \`set_theme { tokens: { "colors.background": "<a palette value>", … } }\` before composing, or the design will render on the starter palette and nothing will tell you.

**Then read \`notImported\`.** It lists what the app states that did not reach the theme, each with its reason; empty means the import left nothing it saw behind. A font a loader sets at runtime (\`next/font\`) is in no stylesheet; the import follows its variable to the loader call and sets the role itself, family and weights (\`fonts\` in the result says which, and from where). One it cannot trace — a local font file, another loader — is listed here instead, for you to name with \`set_theme { fonts }\`. \`a body font (sans)\` means the app names faces under its own roles and never says which one text is set in. \`a dark palette\` means the stylesheet has no dark block, so \`colorsDark\` is whatever the theme had (the starter's, on a fresh design) and passing \`score_theme_contrast\` on it says nothing about the app. \`theme.extend\` namespaces with no theme token (\`borderWidth\`, \`letterSpacing\`) are listed too: the canvas still draws them from the app's own config, but they cannot be edited there.

## Importing a DESIGN.md

If the repo ships a Google Labs \`DESIGN.md\` (https://github.com/google-labs-code/design.md), import that instead of the stylesheet: \`import_theme { designMdPath: "DESIGN.md" }\`. It is a design system someone wrote down deliberately, and it carries prose no stylesheet has. Pass a stylesheet **or** a DESIGN.md, not both.

**The format prescribes no color vocabulary.** Velloo maps the file's role names onto its own twelve semantic slots, directly where the names match and through an alias table where they don't — Material 3 (\`surface\`, \`on-surface\`, \`outline\`, \`error\`), Bootstrap-ish (\`danger\`, \`success\`), and the editorial \`canvas\` / \`ink\` / \`hairline\` family are all understood. Read \`coverage\`, not \`changeCount\`: \`aliased\` lists the judgement calls, and \`unmapped\` names the slots that kept their previous values. A slot the file never named is one the canvas still paints from the old palette.

**There is no light/dark axis in the format** — one file is one palette. A folder that wants both imports twice: the second with \`mode: "dark"\`, which lands in \`colorsDark\`. Importing a dark file as the light palette is detected and warned about rather than silently accepted.

**The markdown body is followed, not copied.** Importing by path records the file in the folder's config; \`get_theme\` then returns \`designSystem.path\` and you open the file yourself. Velloo re-reads it every time, so editing the DESIGN.md in the repo is all anyone has to do — there is no snapshot to go stale, and no second copy to disagree with the original. The session's opening instructions name the file as it stood at connect time; a DESIGN.md added or moved since shows up in \`get_theme\`, which resolves it on every call. The recorded path is relative to the app root and must stay inside it — an import from anywhere else is used for the tokens but not followed. Read it before composing: its prose is the half of a design system tokens cannot carry, and its "Do's and Don'ts" section outranks the defaults in these instructions.

A folder finds a DESIGN.md by convention too (beside the design folder, or at the host app root), so a repo that simply has one needs no import at all. A design with no repo to follow keeps its own \`guidance.md\` in the folder instead. That one velloo does write: \`set_design_language { intent, rules }\` saves its Overview and Do's and Don'ts, and the canvas's Design language stage edits the same two sections beside a specimen of the theme on the design's own components. A repo's DESIGN.md is never written.

Spacing named like Tailwind's size scale (\`xs\`…\`7xl\`, \`prose\`) is kept in the theme but not emitted as \`--spacing-*\`: Tailwind v4 would read it for \`max-w-*\`/\`w-*\`, so \`max-w-xl\` would become the design system's 24px. Style with the numeric utility of the same size instead (\`p-6\` for 1.5rem).

What has no velloo home comes back in \`dropped\`, with counts: the per-token type ladder (velloo derives h1..h6 from three typeset controls) and the \`components\` block (velloo styles nodes, not component tokens).

## Emitting a DESIGN.md

\`emit_theme { format: "design-md" }\` writes the file back — the one thing the format has no tool for, since upstream ships a linter but no generator. Velloo emits from the tokens its screens actually render with, including the full derived type ladder, and reuses \`guidance.md\` for the prose. A theme with \`colorsDark\` emits two files (\`DESIGN.md\` + \`DESIGN.dark.md\`). Shadows, container, animation and keyframes have no home in the format and stay in the framework artifacts.

## The type ladder

Text content for \`Heading\`, \`Text\`, \`Button\`, \`Badge\`, \`Label\` goes in the \`children\` prop, not a \`text\` prop.

\`Heading.level\` controls only the HTML tag plus the theme's type ladder (h1 → \`text-h1\`, h6 → \`text-h6\`). \`Text.variant\` picks its rung (\`default\`/\`lead\`/\`small\`/\`muted\`). Those sizes come from the active typeset.

To override one node anyway, pass an explicit \`text-*\` size in \`className\`. A className with only spacing/weight (\`mb-1 font-semibold\`) leaves the ladder size in place; add \`text-base\` to actually shrink it.

**For long-form content, wrap it in \`Prose\` instead of styling each block.** A \`Prose\` region styles the HTML inside it — headings, paragraphs, lists, quotes, code, tables — with correct vertical rhythm from the typeset, and \`preset\` switches to a named typeset (e.g. \`preset: "docs"\`) for that region only. Reach for it for articles, docs, changelogs, marketing copy, chat transcripts, and anything markdown-shaped. Per-node \`text-*\` on a stack of paragraphs is the anti-pattern it replaces.

## Named themes attach to boards

Named themes (\`add_theme\`, \`list_themes\`) are variants of the token tree. A board pins one via \`update_board { theme }\` and every frame on it renders with that palette; unpinned boards use the folder default. Screens stay theme-portable by construction — the same screen framed on two boards shows both palettes, edits syncing to both.

Theme-aware tools resolve the same way: \`screenshot\` / \`compare_to_url\` default to the hosting board's pin (boards disagreeing is an error asking for an explicit \`theme:\`), and \`get_theme\` / \`score_theme_contrast\` / \`emit_theme\` / \`set_theme\` take \`theme:\` to target a named theme.`,
  },

  verification: {
    title: "Verifying a screen",
    blurb: "Diagnostics, screenshot, inspect: checking your work.",
    body: `# Verifying a screen

## screenshot

When a screen feels done, run \`screenshot mode: "compare"\` — one PNG with light and dark rendered side by side, the fastest signal that the design actually adapts.

While iterating, \`diff: true\` compares against your previous capture: zero change costs no image at all, and small changes return a highlight crop naming the changed nodes. Pass \`scale: 0.5\` when checking layout (smaller payload), and \`path\` to capture a single node close-up.

**Frames are not viewports.** A frame's \`w\`/\`h\` is canvas layout only. \`screenshot\` and \`compare_to_url\` render at their OWN viewport (explicit \`w\`/\`h\`/\`viewport\` argument, defaulting to the Desktop preset), and \`fullPage: true\` (the default) captures the screen's full natural height. A frame Velloo placed (\`compose\` on a new screen, \`add_frame\` without \`h\`) follows its screen's height on its own, a moment after each edit. One somebody sized does not, so a screenshot can look complete while that frame still clips below the fold: \`framesShorterThanContent\` names those — give them a taller \`h\`, or \`fit: "content"\` to follow the screen (\`update_frame\`).

A frame's optional light/dark \`scheme\` is placement-level and only a review affordance: it pins how that one frame renders the screen's shared tree. It does not create a dark layout variant. \`scheme: null\` returns the frame to the canvas default. An omitted \`screenshot\` mode follows an agreed hosting-frame pin, and asks for an explicit mode when placements disagree.

## Automatic diagnostics

Tree mutations validate the nodes they touched and return \`diagnostics\` only when there is something to fix. Invalid Tailwind utilities, undefined CSS variables, Tailwind v3 incompatibilities, and raw colors that will not theme-flip all name the affected node path. \`screenshot\` and \`emit_code\` repeat the check over the complete screen, so verification cannot be skipped accidentally.

Diagnostics are **triage signals, not gates.** A deliberate brand gradient or status color may be correct. Set \`data-accent: "ok"\` (or any string) on a deliberately non-flipping node to exempt it from the theme warning.

One exception is a gate: \`render/component-threw\` (severity \`error\`) means the component at that path threw while rendering, so the canvas shows a diagnostic placeholder where your component should be. A single broken node no longer takes the whole screen down, which is exactly why the diagnostic matters — the screen still renders and still looks built. The message is the component's own, and usually names a parent it has to sit inside: composite families such as Select, Tabs, and Dialog give their parts a context, so \`SelectItem\` needs a \`Select\` above it, not just a \`Box\`.

\`render/server-fallback\` on a \`screenshot\`, \`compare_to_url\` or computed \`inspect\` means that capture is NOT of the app's components: nothing on the screen mounted, so a custom variant the app defines renders as the bundled default everywhere on it — including components \`component_status\` reports as \`exact\`. One component usually cannot cause this; a ref with no browser source (an extension, a file that won't compile) is drawn from its own server render inside the mount and leaves its neighbours rendering for real, which a capture's \`components\` report names per component. Don't tune the design against a server-fallback capture; fix or replace the component the diagnostic names (\`component_status { screen }\` has the full errors).

\`render/stand-ins\` on a \`compare_to_url\` means the screen mounted but some components in it are stand-ins (a server render, a proxy) rather than the app's own. Their size and styling are the substitute's, so read a low score or a height gap over them as theirs first: fix what \`component_status { screen }\` says about each before adjusting layout.

\`render/paragraph-nesting\` means a block element — a heading, a div, a list, another paragraph — sits inside a paragraph (a \`Text\`, or a library text component that renders \`<p>\`). The canvas nests it as written, but a browser parsing the page ends the paragraph there, so \`screenshot\` and \`compare_to_url\` draw it beside the paragraph instead: in a flex row one line of copy comes back as separate, gapped items. Fix the design, not the spacing — make the outer node a \`Box\`, or the inner one inline (\`Box as="span"\`, or the library component's own \`as\` / \`component="span"\`).

\`repo/shadowed-by-velloo\` on a \`screenshot\`, \`compare_to_url\` or \`component_status { screen }\` means nodes on the screen use Velloo's own component under a name the app's own components share (\`Text\` where the app renders \`<Mantine.Text>\`). A bare name resolves to Velloo's, so they report \`exact\` and measure like Velloo's, not the app's: where the two render differently, a mismatch inside those nodes may be theirs rather than the layout's. Write the app's by the qualified id the diagnostic names where you mean it. A plain element (\`Box\`) is never counted — it renders the same as the app's.

## inspect

Returns server-rendered HTML plus resolved props for a specific node, when you need to verify what actually landed. The node is rendered where it sits, with its real ancestors around it, so a part that needs its parent inspects correctly. That HTML comes from Velloo's bundled library; where the screen mounts the app's own components, pass \`computed: true\` to measure what the canvas actually shows.`,
  },

  art: {
    title: "Art and assets",
    blurb: "Authoring SVG vs paid generation.",
    body: `# Art and assets

## Author it yourself first

\`upload_asset\` takes your own SVG or raster art — hero shapes, textures, marks — and you reference it as \`<Image src="/assets/…">\`. Reach for this whenever you can author the thing yourself: flat shapes, gradients, geometric marks. \`import_assets\` brings in files that already exist on disk. \`list_assets\` shows what the folder already has — check it before generating something you may already have made.

## generate_asset costs the user real money

Photography, textured illustration and true vector logos are the one place Velloo spends the user's money. \`generate_asset\` is PAY-AS-YOU-GO against their credit balance and needs a Velloo Cloud account; velloo://guide/sharing says what a free one includes.

Name an *intent* and the server picks the model:

\`photo\`, \`illustration\` (textures too), \`graphic\` (layouts with legible text), \`icon\`, \`vector\`, \`mark\`, \`edit\`, \`cutout\`, \`upscale\`. \`vector-fine\` and \`upscale-fine\` are dearer, finer versions that unlock once the user has bought credits; reach for them only when the plain one fell short.

Because it costs real money:

- Reach for \`upload_asset\` first whenever you can author the thing yourself.
- Iterate prompts at \`count: 1\`; only spend \`count: 2-4\` on an asset that matters.
- **ALWAYS relay the returned cost and remaining balance to the user.**

Feed an existing asset back in via \`reference\` to restyle it, edit it, or cut out its background.

## Making a design distinctive

Default shadcn + Inter + one indigo reads as template. The levers, in rough order of impact:

1. \`set_theme { fonts }\` — declare a display face before composing.
2. \`set_theme { typeset }\` — the type rhythm every screen derives from. One call re-proportions everything.
3. \`set_theme { customCss }\` — keyframes, grain/noise textures, clip-paths, \`::selection\`.
4. \`upload_asset\` — author your own art.
5. \`set_theme { from: { seedColor } }\` or \`{ tokens }\` — an opinionated palette instead of the default.

Big type, real art, confident color — then verify with screenshots.`,
  },

  sharing: {
    title: "Sharing and accounts",
    blurb: "Publishing a share link; signing up.",
    body: `# Sharing and accounts

Velloo works without an account. Velloo Cloud is for what leaves this machine: a share link that teammates and clients open in a browser and comment on, and generated images.

## Publish a share link

Only when the user asks to share. You ask; they publish.

1. \`request_publish { boardIds, title? }\` opens the Publish dialog on their canvas, filled in. Nothing has left the machine yet. It refuses boards that would show an empty frame for one of the app's components, before the user is asked, and says what to fix.
2. Tell them what you asked to share, and that they choose who can see it and click Publish. Reviewers outside their organization, such as a client, can comment only with **Let people outside your organization comment** switched on there; it is off by default, so mention it when they want feedback. Then stop and wait.
3. When they say it's done, \`publish_status\` has the share URL. Give it to them.

The same boards from the same repository and branch update the link they already have, so reviewers keep one URL. They can untick boards: \`publishedBoardIds\` is what went out. If they close the dialog, the answer was no.

Don't publish another way, such as running \`velloo publish\` in a shell, unless they ask for that command. It needs \`--public\` or another access flag, and that choice is theirs to state.

## When they have no account

Publishing still starts with \`request_publish\`: its dialog offers the sign-in and comes back to the publish afterwards. Your part is to say what the account is for and what it includes, below. The sign-in page opens on "Sign in"; someone new chooses **Create account** there.

Creating the account, agreeing to the terms, the emailed code and approving the sign-in are theirs. Never ask for a password or a code, and never fill in that page.

## After it is shared

Reviewers' comments arrive in \`list_comment_threads\` (\`scope: "shared"\`). Publishing again updates what they see; edits on the canvas don't reach a link by themselves.

When the plan's links are all in use, the user takes one down from **Published boards** in the canvas menu, or upgrades. Which one goes is their choice.`,
    live: freeAccountSection,
  },

  sketchbook: {
    title: "The sketchbook",
    blurb: "Directions and tokens, inspiration, mocks, then the screens.",
    body: `# The sketchbook

The sketchbook explores how a design could look before anything is built. It goes brief → directions → inspiration → mocks → screens (with no inspiration when it keeps the look), whether it explores a page or a Look on its own (section 7). You write the brief and the directions and design the screens; the person narrows everything else, and image models draw the pictures. They choose on the canvas (\`?view=sketchbook\`) or here in the chat: both are theirs, so when they say a choice, record it as said with \`update_sketchbook\` (\`directionCount\`, \`scope\`, \`changes\`, \`picked\`, \`inspiration\`, \`models\`, the counts, \`generateImages\`) and go on. Never make one for them. Where \`show_sketchbook\` is offered, the chat can draw the sketchbook inline with those choices as buttons: show that when you stop for them. \`get_sketchbook\` always ends with \`next\`: what to do now. A design keeps several sketchbooks: pass the \`id\` the person's message names to every call (without one, the tools use the one changed last).

**When they say "you decide"**, and only then, hand yourself the choices: \`update_sketchbook { agentDecides: { maxCredits } }\` with the most they allow for images (ask for a number if they gave none; 0 draws nothing paid). \`next\` then goes on where it would have stopped. Every image you draw, \`generate_asset\` included, comes out of that cap, and one that doesn't fit is refused before it is sent; only the person raises it. Say in a line why at each choice, and when the screens are done set \`agentDecides: null\` and report what you chose, set aside, assumed and spent.

## 1. The brief (\`update_sketchbook { brief }\`)

- **An app that exists** (\`origin: "existing"\`): read the page from the code (\`page\` names it when the person picked one on the canvas; ask otherwise). \`content\` is its real copy, top to bottom: navigation, every heading, button and figure, in order, at most 1,450 characters: keep every label word for word, shorten long paragraphs and cut repeated list items rather than drop a section. Mocks are drawn with exactly this copy, which is what stops them inventing a different product. Mark sections \`[HERO]\`, pictures \`[Image: …]\`.
- **Something new** (\`origin: "new"\`): ask what it is, who it's for and what the first page must say, a few questions at a time, and write the copy with the person.
- \`product\` is one paragraph naming the product; \`page\` is "the landing page", "the pricing page", "the dashboard home"; \`notes\` holds must-keeps and no-gos.

Then **stop**: the person reads the brief, on the canvas or in the few lines you sum it up in, corrects it (it is theirs to edit) and picks how many directions to see. Propose none until they ask.

## 2. Directions (\`update_sketchbook { directions }\`)

Propose as many as the person picked (\`directionCount\`, two unless they changed it). Make them differ from each other and from what the app looks like now, and make one a stretch. \`scope\` narrows what they may change: \`layout\` keeps one Look and makes the directions layouts (see **Keeping the look** below), \`custom\` changes what \`changes\` says and keeps the rest of the Look's tokens. Each is \`{ id, title, description, layout, proposal }\`:

- \`description\` is the look in words an image model can draw: the palette with hex values, the type (name the kind: condensed grotesk, Didone serif), texture, imagery, motifs and references. Concrete nouns beat adjectives.
- \`layout\` is the page in that look: what the hero is, how each section shows its content.
- \`proposal\` is the look as tokens, \`{ tokens, fonts }\`: every semantic colour role (\`colors.*\` light, \`colorsDark.*\` dark, foregrounds included), \`radius.md\`, and a Google Fonts pairing for the roles the default typeset reads (\`sans\`, \`display\` usually), \`google: true\`. Tokens are set_theme's dotted paths; the write is checked as set_theme checks it and answered with \`underAA\`, the pairs \`score_theme_contrast\` would fail: fix them and write it again.

Then **stop**: the person picks directions on the canvas, where each shows its words beside its tokens' specimen in light and dark, and picks the inspiration to draw for them, or tells you. Don't draw images or move the stage on until they do.

**References.** People often start from "I want it to feel like this site". \`references\` are screenshots they like: uploaded on the canvas, or a page screenshotted from a URL (\`update_sketchbook { references: [{ url, note }] }\`; a stored capture of it is used when there is one; \`path\` takes an image already in assets/). Before proposing, open each one's \`file\` and read its \`note\`, what to take from it (colour, type, density), and draw at least one direction from them: list the reference ids it comes from in the direction's \`references\`. Every image of that direction is then drawn with them attached after its mood board, the prompt saying to take what the note says and not their content. They cost nothing.

The person drops, edits and restores directions on the canvas, and sends you asks from it (change this direction, propose two more, design screens from these) as messages. Read \`get_sketchbook\` before acting on one: they may have changed more since.

**Keeping the look** (\`scope: "layout"\`). When the person keeps a board's look (the canvas's **Follow “board”**, the default when there is a board to follow; \`look\` names the Look, \`board\` the board), only the layout changes:

- Directions are layouts. \`description\` says what changes and why (what leads, the hierarchy, the density), \`layout\` the sections top to bottom. Give none a \`proposal\` and name no colours or fonts: the Look supplies them.
- Sketch each one. Compose a screen per direction on the sketchbook's \`sketchBoard\` (made with the first directions, pinned to the kept Look) with the brief's real copy laid out as its \`layout\` says, from the app's own components and the theme's classes; then record it, \`update_sketchbook { directions: [{ id, sketch: screenId }] }\`. Rough is right: sections, hierarchy and density, placeholder boxes for photographs. The canvas shows each sketch beside the page being redesigned (\`page.screenId\`), so start from that screen when there is one.
- There is no inspiration step. Mocks are optional; they are drawn with the Look's colours, typefaces and corners.
- Building makes no Look: the screens go on \`board\` (else one board on the kept Look), each started from its layout's sketch and finished as the real page. Don't change the Look's tokens. A removed direction's sketch is removed with it.

## 3. Inspiration, 4. mocks (\`generate_sketchbook\`)

Both are optional, and the person draws them from the canvas for the directions they picked: the inspiration kinds they chose (\`inspiration.kinds\`: a mood board, a UI kit, a palette, …, and \`custom\`, an image in their words drawn in the direction's look, its text in the image's \`ask\`), then, for the directions they keep past inspiration (\`toMocks\`), \`mockCount\` mocks per direction, each drawn from its direction's latest mood board and inspiration when it has them, else from its words. Run \`generate_sketchbook { kind: "moodboard" | "mock" }\` yourself only when they ask you to, having said what it costs (\`kinds[].credits\` × the images). To change any image, mood boards included ("more spacious", or the canvas's Bolder and Quieter), \`revise: { image, instruction }\` redraws it with the change, the rest kept, beside the original (\`revisedFrom\`). **Every image is paid from the user's credits: relay the cost and balance it returns.** Leave \`model\` out unless they named one; the canvas holds their pick.

Every image in a direction's \`images\` has its \`kind\`. Beside mood boards and mocks, the cloud may draw more (\`get_sketchbook\`'s \`kinds\`; one from before them lists only those two), one per direction and drawn from its mood board when it has one: \`palette\` (the page in four colour schemes, with hex values), \`typeposter\` (the type pairing set large), \`uikit\` (buttons, inputs, a card, navigation), \`imagery\` (its photographs or illustrations, no UI), \`icons\` (an icon set and motifs), \`mobile\` (the page as a phone screenshot) and \`detail\` (a close-up; \`focus\` says of what, default the hero). Pass \`directions\` to draw one for a single direction, and \`aspect\` only for one of the kind's own. Mobile mocks and close-ups are pages, revised like mocks; the others are inspiration for the system (tokens, faces, components, imagery). All of them go with the screens.

To look at an image, open its \`file\` from \`get_sketchbook\`, or, with no file access, pass its path in \`inline\`.

## 5. Screens from the kept directions

The person keeps directions step by step (\`toMocks\` on inspiration, \`toScreens\` on mocks, \`toDesign\` on screens), leaves single images out of the set (\`excluded\`: kept, but not drawn from, sent or kept in a Look), and keeps the directions to design screens from (\`toDesign\`) and asks for \`screenCount\` screens from each: different takes on it (another composition, hero and rhythm each), all in its look and from the brief. Each screen is designed from the whole direction: its words, its tokens, the brief, the images in its set: its inspiration (the mood board, palette, type poster…: look at them for the system) and its mocks (the page in the look). **\`build_sketchbook { directions, count, generateImages }\`** is the canvas's Build: call it once they have said which directions, and before composing anything. Each direction is kept as a Look holding its proposal, and \`buildBoards\` names its board, pinned to that Look: put its screens there (the person watches them). A sketchbook that keeps the look makes no Look and builds every direction on one board (above). \`buildNotes\` is what they added. The images are **inspiration, not a spec**: an image model drew them without the app's components, real data or legibility in mind. Open each one and look closely, then:

1. **Set the system first.** If the image's palette and type differ from the board's Look, set them on that Look (\`set_theme { theme }\`, \`update_look\` for its rules) before composing, never on the default theme.
2. **Compose the screen** from the app's own components (\`list_components\`, Repo shelves first) and the design's rules, in the image's art direction: its palette, type, composition, density and mood. Where the image and the components disagree, the components win. A mood board has no layout: arrange the brief's page in its look.
3. **Its facts are not inspiration.** Use the brief's real copy. Numbers, names and data the image invented are sample data: list them for the person.
4. **Keep it legible.** Images are drawn without regard for contrast or text size: bring tiny or pale text up to the design's minimums.
5. **Pictures it shows** (an illustration, a photograph): \`generateImages\` says whether the person allowed drawing them with \`generate_asset\`, which costs credits. True: draw them and relay the cost. False: author simple art with \`upload_asset\` or leave clear placeholders. Null: ask first.
6. **Compare.** \`screenshot\` the screen and look at it beside the images; close the gaps in its look, up to three rounds.
7. **Record it.** \`update_sketchbook { outputs: [{ screen, direction }] }\`, with \`image\` when it mostly follows one mock. The board leads back to the sketchbook through these, and a screen's \`get_screen\` carries them as \`inspiredBy\`.

Then tell the person what you designed, where you departed from the images and why, and the sample data still on the page.

## 6. Keep a direction as a Look

A Look is what a design keeps from a sketchbook: a theme's tokens plus the images it came from, its own do's and don'ts, an imagery note and its origin. In the canvas, Looks take the place of themes, and \`list_themes\` lists them, each with a \`look\` summary when it has imagery. To design a screen in a Look the person names: \`get_theme { theme }\` (its \`look\` included), then put a board on it — \`add_board { name, theme }\`, or \`update_board { boardId, patch: { theme } }\` for one that exists — and compose there.

\`update_look { fromSketchbook: { sketchbook, direction } }\` (or the person's **Make this a Look** on the canvas, or the build) makes the Look: a new theme, the default with the direction's proposal applied, holding the direction's mood board, mocks and latest image of each other kind. Then finish it from the images:

1. **Tokens.** Open each image's \`file\` and set the Look's palette (light and dark), faces and radius from what you see: \`set_theme { theme: "<Look>", tokens, fonts }\`. Check \`score_theme_contrast\`.
2. **Rules.** \`update_look { theme, rules: { dos, donts } }\`: what makes this look itself, stated so a screen can be checked against it ("Headlines in the condensed face, set tight", "No drop shadows"). They layer over the design's rules; a repo DESIGN.md still outranks them.
3. **Imagery.** \`update_look { theme, imagery }\`: how its photographs and illustrations are drawn (medium, palette, light, framing). \`generate_asset { boardId }\` on a board with this Look appends it to a photo, illustration or graphic's prompt, with the Look's \`imagery\` image as a style reference. Rewrite \`description\` as one line if the direction's first sentence doesn't say it.

A board on a Look carries its rules in \`get_board\`'s \`look\`; follow them on that board.

## 7. Exploring a Look on its own

A sketchbook with \`subject: "look"\` (the canvas's **Explore palettes & type**) goes through the same stages. Its brief is \`{ origin, product, notes }\` with no page or copy, and its directions say a palette (hex values) and a type pairing (Google Fonts by name) as much as a mood. Its inspiration starts from a palette (a small stand-in interface in four schemes), a type poster and a mood board; its mocks and screens show the product's main page unless the person names one.

## 8. Restyle and Recompose

The canvas offers both on a frame, and the person's message then spells the work out. To do the same from here:

- **Recompose** a screen whose \`outputs\` entry is \`stale\` (its direction drew a newer image of the kind it was built from, or a revision of that image, since): open the \`newer\` image, rebuild the screen in its composition with \`compose { mode: "replace" }\`, keeping its copy and the node ids of every element still there, then record \`update_sketchbook { outputs: [{ screen, image: newer }] }\`.
- **Restyle** a screen with its board's Look: keep its structure, node ids and copy exactly, and change only how it looks, to the Look's tokens, rules and imagery note (\`get_theme { theme }\`, \`get_board\`).`,
  },

  comments: {
    title: "Visual feedback threads",
    blurb: "Canvas comments; local vs shared.",
    body: `# Visual feedback threads

Comment threads are persistent app state, not design files.

**Every open thread is addressed to you.** The user leaves one expecting the design to change, so there is nothing to opt into and nothing to wait for.

## The loop

Call \`list_comment_threads\` at the start of a session, and again whenever the user mentions comments. Then work the open ones:

1. Read the complete conversation and its node/board anchor with \`get_comment_thread\`.
2. Make the requested design change.
3. \`update_comment_thread { threadId, reply: "…" }\` to answer.
4. \`update_comment_thread { threadId, status: "resolved" }\` to close it.

Both can go in one call: \`update_comment_thread { threadId, reply, status: "resolved" }\`.

## Scopes

Threads come in two scopes and both are yours:

- \`local\` — pinned by the user in their own canvas.
- \`shared\` — left by a reviewer on a published link.

\`scope:\` narrows the list when you want them apart.

## Stale anchors

A stale anchor means the original node no longer exists. Use its saved bounds and fingerprint as context, but do NOT silently attach it to a different node.

## Deletion

\`update_comment_thread { status: "deleted" }\` is permanent — use it only when the user explicitly asks.

Canvas notes are a different thing: repo-owned board artifacts for durable design guidance, created with \`add_note\`.`,
  },
};

type GuideSlug = keyof typeof GUIDES;

/** `velloo://guide/<slug>` for a guide the tool descriptions can point at. */
const guideUri = (slug: GuideSlug): string => `velloo://guide/${slug}`;

/** A guide as it reads now: its text, and what it fetches when it is read. */
async function guideText(guide: Guide | undefined, auth: CanvasAuth | undefined): Promise<string> {
  return guide ? guide.body + ((await guide.live?.(auth)) ?? "") : "";
}

/** Every guide's uri, with what it covers. */
const guideIndex = (): string =>
  Object.entries(GUIDES)
    .map(([slug, guide]) => `${guideUri(slug)} — ${guide.blurb}`)
    .join("\n");

/**
 * The guides as a read, for a client that shows its model no resources: some
 * only let the person attach one, and there a guide named by its uri could
 * never be opened. Takes the uri as well as the slug, since the uri is what
 * every description names.
 */
export function registerGuideTool(mcp: McpServer, auth?: CanvasAuth): void {
  const slugs = Object.keys(GUIDES) as [string, ...string[]];
  mcp.registerTool(
    "get_guide",
    {
      description: "Read one velloo://guide/* guide; with no `guide`, what each covers.",
      inputSchema: {
        guide: z
          .preprocess(
            (v) => (typeof v === "string" ? v.replace(/^velloo:\/\/guide\/?/, "") || undefined : v),
            z.enum(slugs).optional(),
          )
          .optional(),
      },
    },
    async ({ guide }) => ({
      content: [
        { type: "text", text: guide ? await guideText(GUIDES[guide], auth) : guideIndex() },
      ],
    }),
  );
}

/**
 * Register every guide as a readable resource. The listing is what a session
 * pays for at boot — one uri + title + blurb each — so blurbs stay to a line.
 */
export function registerGuideResources(mcp: McpServer, auth?: CanvasAuth): void {
  for (const [slug, guide] of Object.entries(GUIDES)) {
    mcp.registerResource(
      `guide-${slug}`,
      guideUri(slug),
      {
        title: guide.title,
        description: guide.blurb,
        mimeType: "text/markdown",
      },
      async (uri) => ({
        contents: [
          {
            uri: uri.href,
            mimeType: "text/markdown",
            text: await guideText(guide, auth),
          },
        ],
      }),
    );
  }
  // A guessed slug (`theming` for `theme`) or the bare root otherwise gets the
  // SDK's "Resource … not found", and the agent guesses again. Not every client
  // shows a model the resource listing, so the root is where one without it
  // looks. An exact uri is matched before a template, so these only ever answer
  // the misses — and a template is not in the listing, so neither costs
  // anything at boot.
  const index = guideIndex();
  mcp.registerResource(
    "guide-index",
    new ResourceTemplate("velloo://guide", { list: undefined }),
    {
      title: "Guide index",
      description: "Every guide's uri, with what it covers.",
      mimeType: "text/markdown",
    },
    async (uri) => ({
      contents: [{ uri: uri.href, mimeType: "text/markdown", text: `# Velloo guides\n\n${index}` }],
    }),
  );
  mcp.registerResource(
    "guide",
    new ResourceTemplate("velloo://guide/{slug}", { list: undefined }),
    {
      title: "Guide by slug",
      description: "Any guide in the resource listing, by its slug.",
      mimeType: "text/markdown",
    },
    async (uri) => {
      throw new ProtocolError(
        ProtocolErrorCode.InvalidParams,
        `No guide at ${uri.href}. The guides are:\n${index}`,
      );
    },
  );
}
