<div align="center">

<h1>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./.github/assets/velloo-lockup-dark.png">
    <img src="./.github/assets/velloo-lockup.png" alt="Velloo" width="205">
  </picture>
</h1>

**Decide the design with your agent.**

Velloo is an open-source design canvas for you, your team and your coding agent.
Explore directions worth building, decide them with your team, and build the one
you choose from your app's own components.

[![License: Apache 2.0](https://img.shields.io/badge/License-Apache_2.0-FFAB1F.svg)](https://www.apache.org/licenses/LICENSE-2.0)
[![npm](https://img.shields.io/npm/v/velloo.svg?color=FFAB1F)](https://www.npmjs.com/package/velloo)
[![CI](https://github.com/velloo-design/velloo/actions/workflows/ci.yml/badge.svg)](https://github.com/velloo-design/velloo/actions/workflows/ci.yml)

[Install](#install) · [First design](#your-first-design) · [What's new](#whats-new-in-011) · [Docs](https://velloo.design/docs/)

</div>

<p align="center">
  <a href="https://velloo.design/#walkthrough">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="./.github/assets/promo-dark.gif">
      <img src="./.github/assets/promo.gif" alt="Velloo's promo, in half a minute. Ask for a page and get the one everyone gets: a wall of look-alike landing pages. Then an example, a booking page for Tidehouse, a Nordic bathhouse: three directions with their own mood boards and page mocks, each designed as a real screen; a share link; a teammate's comment asking for the birch photo at the top, and the page changed; one direction kept; its components, its code beside the running page, and a second page in the same look. It ends on 'Escape the average. Design better with your agent.'" width="100%">
    </picture>
  </a>
</p>

<p align="center">
  <sub>An example: a booking page for Tidehouse, a Nordic bathhouse, from three directions to running code.</sub>
  <br>
  <a href="https://velloo.design/#walkthrough"><b>Watch the film →</b></a>
</p>

---

## Install

Velloo is one npm package: a CLI, the local canvas and an MCP server. Install it
and start from your app's folder:

```bash
npm install -g velloo
cd your-app
velloo init
```

Other installers: `pnpm add -g velloo`, `bun add -g velloo`, or on macOS and
Linux `curl -fsSL https://get.velloo.design/install.sh | bash`. Node.js 18 or
newer for the package managers. Runs on macOS, Linux and Windows.

### Or start from your agent

The [Velloo plugin](https://github.com/velloo-design/velloo-plugin) brings the
MCP server, skills and commands in one step.

| Agent | Install |
|---|---|
| Claude Code | `claude plugin install velloo --marketplace velloo-design/velloo-plugin` |
| Codex | `codex plugin marketplace add velloo-design/velloo-plugin`, then `codex plugin add velloo@velloo-plugin` |
| Cursor | In the agent chat: `/add-plugin https://github.com/velloo-design/velloo-plugin` |
| GitHub Copilot CLI | `copilot plugin install velloo-design/velloo-plugin` |
| VS Code (Copilot) | **Chat: Install Plugin from Source**, then `velloo-design/velloo-plugin` |
| Gemini CLI | `gemini extensions install https://github.com/velloo-design/velloo-plugin` |
| Antigravity | `agy plugin install https://github.com/velloo-design/velloo-plugin` |
| Factory Droid | `droid plugin marketplace add velloo-design/velloo-plugin`, then `droid plugin install velloo@velloo-plugin` |

Then ask your agent to "set Velloo up for this app" (`/velloo:setup` in Claude
Code and Gemini CLI). The plugin starts Velloo through `npx`, so it needs only
Node.js 18 or newer, but it puts no `velloo` on your `PATH`: add the CLI above
for `velloo run`, `publish` and `upgrade`, and keep the two on the same version.

**Any other MCP client** (Amp, opencode, Windsurf, Cline, Claude Desktop…):
run `velloo connect` after `velloo init` to write its config, or add the
server yourself:

```json
{ "mcpServers": { "velloo": { "command": "npx", "args": ["-y", "velloo", "mcp"] } } }
```

Velloo is listed on the MCP Registry as `io.github.velloo-design/velloo`. Pick
one setup per agent, plugin or `velloo connect`, so its tools aren't loaded
twice. [All install routes →](https://velloo.design/docs/agent/install/)

## Your first design

<p align="center">
  <a href="https://velloo.design/docs/quickstart/">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="./.github/assets/quickstart-dark.webp">
      <img src="./.github/assets/quickstart.webp" alt="Three directions for the landing page of Podnotes, an app that turns podcast episodes into show notes. Each has a mood board above a full-page mock; the first, Audio to page, is circled by hand and marked 'keep!'." width="100%">
    </picture>
  </a>
</p>

1. **`velloo init`** opens a setup page in your browser. It reads your app's
   components, theme and routes, asks only what it can't tell, and never
   changes your source.
2. **Pick your agent** on that page. The canvas opens on the **Agent tab** with
   it already at work, on your own login and subscription. In an app it starts
   by setting Velloo up: your theme and fonts, a check that your components
   render, and a design language for you to approve.
3. **Ask for what you came for:**

   > Start a sketchbook for the landing page. Show me three directions before
   > you build anything.

   The sketchbook is where your agent tries ideas before it writes any code: a
   brief from your app, directions with their own colours, type and layout, and
   a mood board and full-page mock for each.
4. **Keep one.** Your agent designs it as a real screen from your components.
   Share it with `velloo publish`, then ask your agent to build it in your app.

Drawing images and sharing use a free Velloo Cloud account (`velloo login`); the
rest works without one.

Already in a terminal agent instead? Ask it to "set Velloo up for my app"
(`/velloo:setup` in Claude Code). `velloo run` reopens the canvas later, and
`velloo browser install` adds the headless browser your agent uses to see its
screenshots. [Quickstart →](https://velloo.design/docs/quickstart/)

## How it works

1. **Explore past the average.** Left alone, an agent fills every gap with the
   template, and different products come back as look-alike pages. In the
   **sketchbook**, your agent drafts a brief from your app, proposes directions
   with their colours and type, draws mood boards and page mocks, and lays out
   alternatives. You keep what you like and drop the rest.
2. **Decide together.** Directions sit side by side on one canvas, built from
   real components. Point at something and ask for a change, tune props
   yourself, or publish a share link: teammates and clients comment from their
   browser for free, and their comments come back to your agent.
3. **Build what you chose.** The chosen direction becomes screens from your
   app's own components and theme, then code in your framework's idiom. A
   **Look** keeps the direction's colours, type, images and rules, so the next
   screen follows it. Your agent can draw the page's own images in that style
   too, with your image credits.
4. **With the agent you already use.** Claude Code, Codex, Cursor, Copilot,
   Gemini CLI, Antigravity and more, in the canvas's Agent tab or from their
   own terminal. Your agent runs on your own subscription.

Each screen is saved as a readable component tree in a folder you own, so your
agent edits exactly what you see. [Concepts →](https://velloo.design/docs/concepts/)

## What's new in 0.11

- **Sketchbook.** Brief, directions, mood boards, page mocks and layouts before
  anything is built. Pick **Layout only** to explore new layouts in a board's
  current Look. [Guide →](https://velloo.design/docs/guides/sketchbook/)
- **Looks.** A theme kept with its imagery and rules, applied per board.
  [Looks →](https://velloo.design/docs/concepts/looks/)
- **Image editing.** Edit an image with a prompt, remove its background,
  upscale it, or restore an earlier version.
  [Images →](https://velloo.design/docs/guides/images/)
- **Agent plugins** for Claude Code, Codex, Cursor, Copilot, Gemini CLI,
  Antigravity and Factory Droid ([above](#or-start-from-your-agent)).
- **Frameworks:** Material UI 9, Ant Design 6 and Chakra UI 3.

Read the [release notes](https://velloo.design/docs/whats-new/) or the story
behind the sketchbook, [Past the average](https://velloo.design/blog/past-the-average/).
`velloo upgrade` updates the tool and migrates your designs.

## Works with your stack

| Your app | What the canvas renders and the agent writes |
|---|---|
| **shadcn/ui + Tailwind** | Your own component files, Tailwind `className` |
| **Material UI 9** | Real `@mui/material`, the `sx` prop |
| **Ant Design 6** | Real antd components, inline `style` |
| **Chakra UI 3** | Real Chakra components, the `css` prop |
| **React, no library** | Plain HTML primitives, Tailwind or inline `style` |
| **HTML + htmx** | Your app's CSS, native markup with `hx-*` ([guide](https://velloo.design/docs/guides/html/)) |
| **Anything else your app renders** | Mantine, Chakra UI 2, a private design system, your own `components/` ([how](https://velloo.design/docs/concepts/repository-components/)) |

## Local and yours

- **Local, free and open source.** The canvas needs no account and sends no
  telemetry. Its only request of its own is an anonymous, at most daily check
  for a new release (`VELLOO_DISABLE_UPDATE_CHECK=1` turns it off).
- **Your agent, your login.** The Agent tab starts your agent on your machine.
  Velloo holds no provider credentials, and the session never goes through
  Velloo Cloud.
- **Cloud only when you ask.** [Velloo Cloud](https://velloo.design/docs/cloud/)
  is opt-in (`velloo login`) for share links and sketchbook images. A free
  account includes 300 image credits a month; references and layout sketches
  cost nothing. `velloo publish` uploads what your machine rendered; the cloud
  never runs your app's code. [Pricing →](https://velloo.design/pricing/)

## Learn more

- **[Docs](https://velloo.design/docs/)**: guides, concepts and reference
  ([CLI](https://velloo.design/docs/reference/cli/),
  [MCP tools](https://velloo.design/docs/reference/mcp/),
  [themes](https://velloo.design/docs/guides/theme/)).
- **[Why I created Velloo](https://velloo.design/blog/why-i-created-velloo/)**,
  the thinking behind it.
- **How Velloo is built**: [architecture](./docs/architecture.md),
  [MCP surface](./docs/mcp.md), [writing a framework adapter](./docs/providers.md).

## Contributing

Bug reports, adapters, docs and design feedback are all welcome.
[`CONTRIBUTING.md`](./CONTRIBUTING.md) covers setup and the checks CI runs, and
[`AGENTS.md`](./AGENTS.md) the package layout and architecture rules. Planned
work is on the [roadmap](https://github.com/orgs/velloo-design/projects/1);
small issues are labelled
[`good first issue`](https://github.com/velloo-design/velloo/labels/good%20first%20issue).

- **Questions and ideas**: [Discussions](https://github.com/velloo-design/velloo/discussions)
- **Bugs and feature requests**: [open an issue](https://github.com/velloo-design/velloo/issues/new/choose)
- **Security issues**: [`SECURITY.md`](./SECURITY.md). Please don't file a public issue.
- **Ground rules**: [`CODE_OF_CONDUCT.md`](./CODE_OF_CONDUCT.md)

## License

Velloo is open source under the [Apache License 2.0](./LICENSE).

The **Velloo** name and the interlinked-frames mark are trademarks and aren't
covered by the code license: fork the code freely, but don't ship a derivative
under the Velloo name or logo. See [`TRADEMARK.md`](./TRADEMARK.md).
