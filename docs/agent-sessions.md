# Local agent sessions

The canvas's Agent tab runs the person's own CLI agent — Codex or Claude Code —
beside the design. This page is the runtime model: who owns what, what crosses
which boundary, and what is kept.

## Ownership

```
canvas (browser)          daemon (velloo, loopback)              provider process
────────────────          ─────────────────────────              ────────────────
Agent tab  ── HTTP ──▶    /api/agent  ─▶ AgentSessionManager ─▶  AgentAdapter ── stdio ──▶ codex app-server
           ◀── WS ───     `agent` frames ◀──── AgentSink ◀──────────────────────────────    claude -p --stream-json
                                                                    │
                                                                    └─ MCP (HTTP) ──▶ this daemon's /mcp
```

- **The daemon owns every provider process** (`packages/server/src/agent/`).
  A browser tab can close, reload or reconnect without touching a session.

## Lifetime

The daemon is what stops — after five idle minutes, or on `velloo stop`, a
signal, or its design folder disappearing — and every agent session stops
with it: each shutdown path runs `closeAll()` before the server goes down.
An agent runs in its own process group, so closing it also stops the
commands and MCP servers it started; one that ignores `SIGTERM` is killed
after three seconds.

What keeps the daemon up is a canvas tab, an MCP client from outside it, or
an agent at work (`connections()` in the idle check):

- **A session at work** — starting, or running a turn — keeps it up, so
  closing the tab mid-turn doesn't kill the work (`busyCount()`).
- **An idle session doesn't**, nor one waiting on an approval: with no tab
  open no one can answer it, and it would otherwise hold the daemon and the
  agent forever.
- **The agent's own MCP session doesn't count as a client.** Its endpoint
  carries `in-canvas=1` (the stdio bridge is `velloo mcp --in-canvas`) — the
  same mark that tells its brief the person is watching — and the MCP server leaves those sessions out of its count. Expiring idle HTTP
  sessions instead would also cut off an outside agent left idle in a
  terminal, which is a client the daemon should wait for.

The sessions stay listed afterwards, as exited, and a resumable one reopens
from its history.
- **The browser holds a projection.** It reads a snapshot
  (`GET /api/agent/sessions/:id`) and patches it from `agent` frames on the
  canvas socket. A reconnect reads the snapshot again.
- **Three adapters:** Codex over `codex app-server` (JSON-RPC on stdio),
  Claude Code over `claude -p` stream-json, and any Agent Client Protocol
  agent (JSON-RPC 2.0 on stdio — `agent/acp/`), which is offered only once it
  is installed and answers `initialize` with a compatible version.
- **Adapters normalize.** Each adapter turns its provider's own protocol into
  the contract in `@velloo/protocol/agent` — providers, capabilities,
  sessions, turns, items, approvals. The canvas never sees a provider's event
  names, so it renders Codex and Claude Code with the same components, and
  capability flags (not provider ids) decide what it offers.

## What the browser can and can't decide

The canvas names a provider, a prompt (with context cards), an approval
decision, a title, and one of the permission modes the session's controls
offer. It cannot name a working directory, an executable, a sandbox, an
environment, or credentials, nor a mode that turns approvals off (each
adapter leaves those out of `controls.modes`): the request bodies are strict
schemas, and anything else is refused. The daemon decides the
working directory (the app the design belongs to), the MCP endpoint (its own,
so edits land on the open design through the existing watcher and history,
and no second daemon starts), and the instructions that say the agent is in
the canvas.

A running session also has *controls* — what the slash menu offers: the
agent's own commands, the models it can switch to, and whether it can list its
MCP servers (`AgentSessionControls`, sent with the snapshot and as a `controls`
frame, and never stored). `/model` (`POST …/model`) takes only an id from that
list, and `/mcp` (`GET`/`POST …/mcp`) only a server name and one of the actions
the provider offered; none of them writes the person's config.

Each provider keeps its own login, settings, MCP servers and approval rules.
Velloo adds its MCP server to the session and otherwise inherits what the
person configured; it never widens a sandbox. The one approval it settles in
advance is its own server's tools — the design open beside the agent, edited
through the canvas's history — through each provider's own config
(`--allowedTools mcp__velloo` for Claude Code, `default_tools_approval_mode`
for Codex). The person's deny rules, and a Velloo tool they set to ask, still
win; commands, file edits and every other server ask as they always did, and
Velloo never answers an approval itself.

## What is kept

Normalized history only, per design folder and per checkout of it, outside
the checkout: `~/.velloo/agents/<folder id>/<checkout>/<session id>.json`,
where `<checkout>` hashes the design folder's real path (`VELLOO_AGENTS_DIR`
overrides the root). The folder id is checked in, so a git worktree or a
clone shares it; the checkout key keeps each one from listing sessions whose
directory and provider conversation belong to another. Sessions an earlier
version kept directly under `<folder id>/` move to the checkout whose agent
directory matches the `cwd` they recorded. It holds the session summary and its turns, bounded by
`agent/bounds.ts` — command output keeps its tail, diffs their head, and old
turns fall off. No raw provider payloads, environment or credentials are
written. The provider keeps its own full record in its own store, which is
what resuming a session reopens.

After a daemon restart the sessions are listed as exited; a resumable one can
be reopened, which starts a new process on the provider's saved conversation.

## The terminal hand-off

A session summary carries `terminalCommand` — the command that continues the
conversation in a terminal (`codex resume <id>`, `claude --resume <id>`). When
the embedded terminal exists, it runs that command; until then the tab offers
to copy it. Terminal bytes never travel through the agent protocol: the
terminal resumes from the provider's own store, so the two surfaces never
share a PTY.

The other way works too. A provider with `capabilities.history` lists the
sessions it kept for the agent's checkout (`GET /api/agent/history`): Codex
through `thread/list`, Claude Code from the transcripts it keeps under
`~/.claude/projects/<directory>` (the Desktop app's Code sessions included).
The checkout (`agent/checkout.ts`) is the git repository the agent's directory
is in, so a design bound to `packages/web` still offers the sessions started at
the repository root, in a sibling package or in a worktree; each is kept only
if the directory it recorded is inside the checkout and still exists. The tab
offers them under "Continue from your terminal", leaving out the ones it
already lists, and starting one sends its id as `resume`. Both providers find
a session only from the directory it ran in, so the session is continued
there, its sandbox with it — a directory the daemon reads from the provider's
own record (`thread/read`, the transcript's `cwd`) and checks against the
checkout, never one the browser names. Codex replays the thread itself;
Claude Code doesn't, so its earlier turns are read from the transcript.

A replayed prompt is the one the agent read, with the attached cards spelled
out after the person's text. `splitPrompt` (`agent/context.ts`, the reverse of
`expandPrompt`) splits it back, and the user item carries Velloo's part as
`attached`, which the tab shows folded under the message.

## Stopping and removing

A running session stops from its header or its row in Recent sessions
(`POST …/stop`); it stays listed, and a resumable one reopens. Removing one
(`DELETE /api/agent/sessions/<id>`) asks how far:

- **Archive** forgets it in Velloo: the process stops and the local history is
  deleted. The provider keeps its own copy, so it can still be continued from a
  terminal or from "Continue from your terminal".
- **Delete** (`?from=agent`) has the provider delete its copy first, so it
  can't be resumed anywhere: Claude Code's transcript and the folder beside it,
  Codex's `thread/delete`. If the provider fails, Velloo keeps the session.
  Offered only when `capabilities.delete` says the provider can — ACP has no
  method that deletes a stored session, so ACP agents get Archive alone.

## Local sessions and the hosted agent

This runtime is **local execution**: the person's machine, their installed
CLI, their subscription or key. Velloo holds no provider credentials and pays
for no inference here.

A hosted design agent (a separate, later initiative) runs elsewhere and owns
its own execution, credentials and billing. What it may share with this work
is presentation only: the contract in `@velloo/protocol/agent` is zod-only and
names no process, and the conversation components in the canvas consume only
that contract — so a cloud run that produces turns and items renders through
them. Process management, adapters, approvals routed to a local CLI and the
local history store stay here.
