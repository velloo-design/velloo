# Designing from the cloud

People without the repository — a designer, a PM — design in Velloo cloud with
the app's own components. A developer with the repository sets this up once per
design folder; CI can keep it current. This page covers that setup, editing,
the design agent, sharing, design pull requests and deletion, and the design
core the cloud runs. (Product spec: velloo-biz doc-38; architecture decision:
doc-40.)

## Setup

```sh
velloo cloud setup [design]
```

From the canvas: the account menu → **Design in the cloud…** does the same.

1. **Build the kit locally.** The app's components are bundled for the browser
   with the same bundler the canvas uses (`CanvasBundler`), as one *palette
   bundle* per library over every component the library and the app offer — not
   only the ones the screens use today. The cloud's palette is exactly what that
   bundle mounts. The kit also holds the components' names and props
   (`catalog.json`), the app's compiled global stylesheet and the repository's
   `DESIGN.md`.
2. **Show what would upload.** Every design-folder file and kit file with its
   size; design-folder files left out and why (secret-shaped names such as
   `.env` or `*.pem`, symlinks, source code, caches); and what is never uploaded
   (app source beyond the bundle, secrets, `node_modules`, Git history).
   `--list` lists every design-folder file.
3. **Terms.** The organization must have accepted the current cloud design
   terms. An owner or admin accepts them here (or with
   `--accept-terms <version>`); anyone else is told who can. A terms change
   asks again.
4. **Upload.** Files are content-addressed (sha256 of the bytes setup read): the
   cloud is asked which hashes it lacks and only those are sent. The kit and the
   design folder are then named by hash. Running setup again with nothing
   changed uploads nothing.
5. **Compare.** A few sample screens are rendered locally and in the cloud and
   compared pixel by pixel. Each reads *matches* (≤1% of pixels differ),
   *close* (≤5%) or *differs*; a side-by-side picture of anything that isn't a
   match is written to `.design/cache/cloud-fidelity/`. `--no-fidelity` skips
   it; without Velloo's capture browser it is skipped with a note.

The design folder becomes the cloud design's newest version — unless people
have edited the design in the cloud since the last setup. Then the cloud keeps
their work and setup says so; a design pull request brings the two together.
The component kit is always replaced.

### What stops setup

Setup refuses, naming the file and the fix, when a palette bundle:

- fails to build for the browser;
- imports a module that only runs on a server (`fs`, `node:*`, …);
- is over 10 MB.

Components the bundler leaves out — server-only components, ones with no
browser source — don't stop setup. They show a stand-in in the cloud, as they
do on the local canvas, and setup lists them.

## Keeping it current from CI

```sh
VELLOO_CLOUD_TOKEN=… velloo cloud sync [design]
```

`sync` is setup without prompts: it builds and uploads the kit, refreshes the
design folder (unless it was edited in the cloud), runs the comparison when a
browser is available, and prints only what changed. The organization must
already have accepted the current terms; `sync` never accepts them unless given
`--accept-terms <version>` by an owner or admin token.

A GitHub Actions job on merge to main:

```yaml
on:
  push:
    branches: [main]
jobs:
  velloo-cloud:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: oven-sh/setup-bun@v2
      - run: bun install
      - run: npx velloo cloud sync --no-fidelity
        env:
          VELLOO_CLOUD_TOKEN: ${{ secrets.VELLOO_CLOUD_TOKEN }}
```

Create the token with `velloo login` on a machine, or from the account page,
and store it as a repository secret.

## Editing in the browser

Velloo cloud lists an organization's cloud designs under **Cloud designs**;
**Open** starts the editor at `/designs/<id>`. It is the canvas you know —
boards, layers, inspector, theme, annotations — with the app's components drawn
in sandboxed frames from the uploaded kit. Every change is saved as a new
version of the design.

- **Several people at once.** An edit is refused only when someone else changed
  the same node after you last read it; the editor then shows their version and
  says so. Edits elsewhere on the screen go through.
- **Undo** puts back the version before your own latest edit while it is still
  the newest.
- **Reviewers** can open a design and comment, but not change it.
- A screen that uses a component the uploaded bundle doesn't have shows a
  static preview with a notice naming it; `velloo cloud sync` uploads it.

## The design agent

The editor's **Agent** tab runs Velloo's design agent in the cloud. It reads and
changes the open design through the same operations `velloo mcp` offers, limited
to the design: it can't read files, the app's code or a browser, and never sees
or changes application code. Like a person, it is refused a change to a node
someone edited after it read it, and reads again. Attach the board, screen or
node you mean as context, and pick any of the offered models.

Runs use the organization's AI & automation credits; each conversation stops at
a spending limit and says so. Your conversations are yours; others in the
organization don't see them.

## Sharing

**Publish** in the editor publishes the design's newest version to a share link,
the same way a board published from the CLI is: the same viewer, visibility
choices, plan limits and comments. The share records the design version and
component kit it shows, and its viewers see those screens drawn by the cloud, in
sandboxed frames. Comments left on the share appear in the editor's comments
panel, and replies from there go back to the share.

## Design pull requests

Once an owner or admin connects the Velloo GitHub App (Cloud designs → **Connect
GitHub**, choosing repositories on GitHub), **Open pull request** on a cloud
design opens a pull request on the app's repository with the design-folder files
the design changed since setup, on a new branch from the commit setup came from.
It writes nothing outside the design folder. Its description lists the changed
boards and screens and links a share preview. If the repository changed one of
the same files since that commit, you see the conflict first; `velloo cloud
sync` brings the change in. Merge it, then implement the design with your local
agent.

The App asks only for contents and pull requests (write) and metadata (read).
Disconnecting it in Velloo doesn't uninstall it from GitHub, and removing a
member or revoking a cloud design never changes GitHub permissions.

## Deleting

An owner or admin can **Revoke and delete** a cloud design under Cloud designs:
the design, its whole version history, its component kits and every uploaded
file no share link still uses are deleted, and the page confirms nothing of it
remains. Published share links stay up until you take them down.

## The design core

The cloud edits and renders designs with velloo's own code, imported from
`@velloo/server/core` (see `packages/server/src/core.ts`):

- `loadDesignFolderFromFiles` loads a folder from a file map;
- writes go through `folder.store`; `collectingFolderStore` turns a mutation
  into a changeset (path → new text, or null for a removal);
- `MutationContext.repo` is a four-method view (`catalog`, `resolveName`,
  `host`, `preview`) a host backs with the uploaded catalog; the daemon keeps
  the full repository index as `DaemonContext`;
- `renderFrame` is the frame document, shared with the daemon's `/api/render`;
  `paletteMount` decides a screen's client mount from an uploaded palette;
- `TailwindJit` takes the design's files from memory (`designFiles`). A host
  never passes the app's `tailwind.config`: it is app code.

Importing the core loads neither Playwright nor the code generator
(`__tests__/core-imports.test.ts`).

The cloud never runs the app's code on a server. Frames are served from the
untrusted share origin and embedded in sandboxed iframes without
`allow-same-origin`, so each has an opaque origin: the uploaded bundle mounts,
but cannot read cookies, storage, the editor or another frame.
