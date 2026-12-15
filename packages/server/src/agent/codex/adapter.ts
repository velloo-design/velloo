import { mkdtemp, readFile, rm } from "node:fs/promises";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import type {
  AgentAnswers,
  AgentApprovalDecision,
  AgentApprovalRequest,
  AgentCapabilities,
  AgentHistoryEntry,
  AgentMcpServer,
  AgentModelOption,
  AgentModeOption,
  AgentProviderInfo,
  AgentQuestion,
} from "@velloo/protocol/agent";
import {
  type AgentAdapter,
  type AgentConnection,
  AgentError,
  type AgentLaunch,
  type AgentSink,
} from "../adapter.ts";
import { summarize } from "../bounds.ts";
import { inCheckout, whereFrom } from "../checkout.ts";
import { asRecord } from "../json.ts";
import { JsonRpc, type RpcId } from "../json-rpc.ts";
import { findExecutable, JsonLineProcess, parseVersion, runOnce } from "../process.ts";
import {
  approvalLabel,
  displayCommand,
  fileChanges,
  normalizeItem,
  normalizeTurns,
  sandboxLabel,
  turnStatus,
} from "./normalize.ts";

const LABEL = "Codex";
const SYSTEM_ERROR = "Codex hit an internal error on this thread.";
const INSTALL =
  "Install Codex (`npm install -g @openai/codex` or `brew install codex`), then check again.";
const UPGRADE =
  "Upgrade Codex (`npm install -g @openai/codex@latest` or `brew upgrade codex`), then check again.";

/** Threads offered to continue, and how many pages of Codex's list are read to find them. */
const LISTED = 30;
const HISTORY_PAGES = 5;

/** Methods Velloo can't run a session without. */
const REQUIRED_CLIENT = [
  "initialize",
  "account/read",
  "thread/start",
  "thread/resume",
  "turn/start",
  "turn/interrupt",
];
const REQUIRED_SERVER = [
  "item/commandExecution/requestApproval",
  "item/fileChange/requestApproval",
];

/** The person's policy, when their config sets none: Codex's own interactive default. */
const DEFAULT_APPROVAL = "on-request";
const DEFAULT_SANDBOX = "workspace-write";

interface Protocol {
  client: Set<string>;
  server: Set<string>;
}

function methodsIn(schema: unknown): string[] {
  const variants = asRecord(schema).oneOf ?? asRecord(schema).anyOf;
  if (!Array.isArray(variants)) return [];
  return variants.flatMap((v) => {
    const method = asRecord(asRecord(asRecord(v).properties).method);
    return Array.isArray(method.enum)
      ? method.enum.filter((m): m is string => typeof m === "string")
      : [];
  });
}

function capabilitiesFor(protocol: Protocol): AgentCapabilities {
  return {
    resume: true,
    history: protocol.client.has("thread/list"),
    rename: protocol.client.has("thread/name/set"),
    interrupt: true,
    followUp: protocol.client.has("turn/steer") ? "steer" : "queue",
    approvals: ["allow-once", "allow-session", "allow-always", "deny", "abort"],
    turnDiff: true,
    delete: protocol.client.has("thread/delete"),
  };
}

const PLAN_LABELS: Record<string, string> = {
  free: "ChatGPT Free",
  go: "ChatGPT Go",
  plus: "ChatGPT Plus",
  pro: "ChatGPT Pro",
  team: "ChatGPT Team",
  business: "ChatGPT Business",
  enterprise: "ChatGPT Enterprise",
  edu: "ChatGPT Edu",
};

function accountLabel(raw: unknown): string | undefined {
  const account = asRecord(raw);
  if (account.type === "apiKey") return "API key";
  if (account.type === "amazonBedrock") return "Amazon Bedrock";
  if (account.type === "chatgpt") {
    const plan = typeof account.planType === "string" ? account.planType : "";
    return PLAN_LABELS[plan] ?? "ChatGPT";
  }
  return undefined;
}

export interface CodexAdapterOptions {
  /** The command that runs Codex, for tests; found on PATH otherwise. */
  command?: string[];
}

/**
 * Codex through its app-server: JSON-RPC over the child's stdio, the protocol
 * Codex's own editor integrations use. Velloo stays the only transport to the
 * browser — Codex's direct WebSocket listener is never enabled.
 *
 * Capabilities come from the installed Codex's own schema
 * (`codex app-server generate-json-schema`), so a version that lacks a method
 * degrades to a capability flag instead of a runtime failure.
 */
export class CodexAdapter implements AgentAdapter {
  readonly id = "codex";
  readonly label = LABEL;
  private readonly protocols = new Map<string, Promise<Protocol | null>>();

  constructor(private readonly options: CodexAdapterOptions = {}) {}

  private command(): string[] | null {
    if (this.options.command) return this.options.command;
    const exe = findExecutable("codex");
    return exe ? [exe] : null;
  }

  async discover(): Promise<AgentProviderInfo> {
    const base = { id: this.id, label: LABEL };
    const unknown: AgentCapabilities = {
      resume: false,
      history: false,
      rename: false,
      interrupt: false,
      followUp: "none",
      approvals: ["deny"],
      turnDiff: false,
      delete: false,
    };
    const command = this.command();
    if (!command)
      return {
        ...base,
        status: "not-installed",
        message: `Codex isn't installed. ${INSTALL}`,
        capabilities: unknown,
      };
    const version = parseVersion(await runOnce([...command, "--version"]));
    if (!version) {
      return {
        ...base,
        status: "error",
        message: "`codex --version` didn't answer. Check that Codex runs in a terminal.",
        capabilities: unknown,
      };
    }
    const protocol = await this.protocol(command, version);
    const missing = protocol
      ? [
          ...REQUIRED_CLIENT.filter((m) => !protocol.client.has(m)),
          ...REQUIRED_SERVER.filter((m) => !protocol.server.has(m)),
        ]
      : REQUIRED_CLIENT;
    if (!protocol || missing.length > 0) {
      return {
        ...base,
        status: "incompatible",
        version,
        message: protocol
          ? `Codex ${version} doesn't support ${missing.join(", ")}. ${UPGRADE}`
          : `Codex ${version} has no app-server protocol Velloo can read. ${UPGRADE}`,
        capabilities: unknown,
      };
    }
    const capabilities = capabilitiesFor(protocol);
    const account = await this.account(command, version);
    if (account.error)
      return { ...base, status: "error", version, message: account.error, capabilities };
    if (account.signedOut) {
      return {
        ...base,
        status: "logged-out",
        version,
        message: "Codex isn't signed in. Run `codex login` in a terminal, then check again.",
        capabilities,
      };
    }
    return {
      ...base,
      status: "ready",
      version,
      ...(account.label ? { account: account.label } : {}),
      capabilities,
    };
  }

  async start(launch: AgentLaunch, sink: AgentSink): Promise<AgentConnection> {
    const command = this.command();
    if (!command) throw new AgentError("unavailable", `Codex isn't installed. ${INSTALL}`);
    const version = parseVersion(await runOnce([...command, "--version"])) ?? undefined;
    const protocol = version ? await this.protocol(command, version) : null;
    if (!protocol)
      throw new AgentError("unavailable", `This Codex can't run in Velloo. ${UPGRADE}`);
    const session = new CodexSession(command, launch, sink, protocol, version);
    await session.open();
    return session;
  }

  /**
   * Threads Codex kept for this checkout, newest first. `thread/list` filters
   * only on exact directories, and a checkout's can't be listed up front, so
   * the pages are read unfiltered and each thread is kept by its own `cwd`.
   */
  async history(cwd: string): Promise<AgentHistoryEntry[]> {
    const command = this.command();
    if (!command) return [];
    return withAppServer(command, cwd, async (rpc) => {
      const entries: AgentHistoryEntry[] = [];
      let cursor: string | undefined;
      for (let page = 0; page < HISTORY_PAGES && entries.length < LISTED; page++) {
        const result = asRecord(
          await rpc.request("thread/list", {
            limit: 100,
            sortKey: "updated_at",
            ...(cursor ? { cursor } : {}),
          }),
        );
        for (const raw of Array.isArray(result.data) ? result.data : []) {
          const thread = asRecord(raw);
          if (typeof thread.id !== "string" || entries.length >= LISTED) continue;
          if (typeof thread.cwd !== "string" || !inCheckout(cwd, thread.cwd)) continue;
          const title =
            typeof thread.name === "string" && thread.name
              ? thread.name
              : String(thread.preview ?? "");
          const updated =
            typeof thread.updatedAt === "number" ? thread.updatedAt * 1000 : Date.now();
          entries.push({
            providerSessionId: thread.id,
            title: title.split("\n")[0]?.slice(0, 120) || "Untitled",
            updatedAt: new Date(updated).toISOString(),
            ...whereFrom(cwd, thread.cwd),
          });
        }
        cursor = typeof result.nextCursor === "string" ? result.nextCursor : undefined;
        if (!cursor) break;
      }
      return entries;
    }).catch(() => []);
  }

  async deleteSession(cwd: string, threadId: string): Promise<void> {
    const command = this.command();
    if (!command) throw new AgentError("unavailable", `Codex isn't installed. ${INSTALL}`);
    try {
      await withAppServer(command, cwd, (rpc) => rpc.request("thread/delete", { threadId }));
    } catch (error) {
      // Codex writes a thread's rollout with its first turn: one never used has nothing to delete.
      if (error instanceof Error && /no rollout found/i.test(error.message)) return;
      throw error;
    }
  }

  /** The methods this Codex version speaks, read once per version from its own schema. */
  private protocol(command: string[], version: string): Promise<Protocol | null> {
    const key = `${command.join(" ")}@${version}`;
    let cached = this.protocols.get(key);
    if (!cached) {
      cached = readProtocol(command);
      this.protocols.set(key, cached);
      // A probe that failed (a slow first run, say) is asked again next time.
      void cached.then((found) => {
        if (found === null) this.protocols.delete(key);
      });
    }
    return cached;
  }

  private async account(
    command: string[],
    version: string,
  ): Promise<{ label?: string; signedOut?: boolean; error?: string }> {
    try {
      return await withAppServer(
        command,
        tmpdir(),
        async (rpc) => {
          const result = asRecord(await rpc.request("account/read", {}, 15_000));
          if (!result.account && result.requiresOpenaiAuth) return { signedOut: true };
          const label = accountLabel(result.account);
          return label ? { label } : {};
        },
        version,
      );
    } catch (error) {
      return {
        error: `Codex's app-server didn't start: ${error instanceof Error ? error.message : String(error)}`,
      };
    }
  }
}

async function readProtocol(command: string[]): Promise<Protocol | null> {
  const dir = await mkdtemp(join(tmpdir(), "velloo-codex-schema-"));
  try {
    const out = await runOnce(
      [...command, "app-server", "generate-json-schema", "--out", dir],
      undefined,
      20_000,
    );
    if (out === null) return null;
    const read = async (name: string) => {
      try {
        return methodsIn(JSON.parse(await readFile(join(dir, name), "utf8")));
      } catch {
        return [];
      }
    };
    const [client, server] = await Promise.all([
      read("ClientRequest.json"),
      read("ServerRequest.json"),
    ]);
    return client.length ? { client: new Set(client), server: new Set(server) } : null;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** Run a short exchange with a throwaway app-server. */
async function withAppServer<T>(
  command: string[],
  cwd: string,
  run: (rpc: JsonRpc) => Promise<T>,
  version = "0.0.0",
): Promise<T> {
  let rpc: JsonRpc | undefined;
  let exitError: string | undefined;
  const proc = new JsonLineProcess([...command, "app-server"], cwd, {
    message: (value) => {
      const incoming = rpc?.handle(value);
      if (incoming?.kind === "request")
        rpc?.respondError(incoming.id, -32601, "Not supported by Velloo.");
    },
    malformed: () => undefined,
    exit: (code, stderr) => {
      exitError = stderr.split("\n").at(-1) || `exited with code ${code}`;
      rpc?.failAll(new Error(exitError));
    },
  });
  rpc = new JsonRpc((value) => proc.write(value));
  try {
    await initialize(rpc, version);
    return await run(rpc);
  } finally {
    await proc.close();
  }
}

async function initialize(rpc: JsonRpc, version: string): Promise<void> {
  await rpc.request(
    "initialize",
    { clientInfo: { name: "velloo", title: "Velloo", version }, capabilities: null },
    20_000,
  );
  rpc.notify("initialized");
}

/**
 * Codex's approval presets, as its own `/permissions` names them. Full access
 * (no sandbox, never ask) is left out: that stays a choice made in Codex.
 */
const MODES: AgentModeOption[] = [
  {
    id: "read-only",
    label: "Read only",
    description: "Reads the project; asks before editing or running anything",
  },
  {
    id: "ask-first",
    label: "Ask first",
    description: "Asks before running anything not known to be safe",
  },
  {
    id: "workspace",
    label: "Workspace",
    description: "Edits and runs commands in the project; asks to go outside it",
  },
];
const MODE_POLICY: Record<string, { approval: string; sandbox: string }> = {
  "read-only": { approval: "on-request", sandbox: "readOnly" },
  "ask-first": { approval: "untrusted", sandbox: "workspaceWrite" },
  workspace: { approval: "on-request", sandbox: "workspaceWrite" },
};

/** Which preset a thread's sandbox and approval policy are, if they're one. */
function modeOf(sandbox: unknown, approval: unknown): string | undefined {
  const type = asRecord(sandbox).type;
  return Object.entries(MODE_POLICY).find(
    ([, p]) => p.sandbox === type && (type === "readOnly" || p.approval === approval),
  )?.[0];
}

const MCP_STATUS: Record<string, AgentMcpServer["status"]> = {
  connected: "connected",
  starting: "starting",
  notStarted: "starting",
  authenticationRequired: "needs-auth",
  failed: "failed",
  cancelled: "failed",
  disabled: "disabled",
};

interface PendingApproval {
  rpcId: RpcId;
  method: string;
  params: Record<string, unknown>;
}

// `allow-always` is offered only where Codex proposed a rule, and answered with it.
const APPROVAL_DECISION: Record<Exclude<AgentApprovalDecision, "allow-always">, string> = {
  "allow-once": "accept",
  "allow-session": "acceptForSession",
  deny: "decline",
  abort: "cancel",
};
const LEGACY_DECISION: Record<Exclude<AgentApprovalDecision, "allow-always">, string> = {
  "allow-once": "approved",
  "allow-session": "approved_for_session",
  deny: "denied",
  abort: "abort",
};

class CodexSession implements AgentConnection {
  private readonly rpc: JsonRpc;
  private readonly proc: JsonLineProcess;
  private threadId = "";
  /**
   * Where the thread works: the app's directory, or for a resumed thread the
   * directory of this checkout it ran in, which its sandbox is scoped to.
   */
  private cwd: string;
  private readonly approvals = new Map<string, PendingApproval>();
  /** Files each file-change item touches, for naming them in its approval. */
  private readonly itemPaths = new Map<string, string[]>();
  /**
   * What this turn has already said went wrong. Codex reports one failure up
   * to three times (a thread `systemError`, an `error`, the failed turn's own
   * error), and only the `error` carries the reason, such as a usage limit.
   */
  private turnError: { said?: string; systemError?: boolean } = {};
  private closing = false;
  private warnedMalformed = false;
  /** `/model` options, with the model name `turn/start` takes for each. */
  private models: (AgentModelOption & { model: string })[] = [];
  private model: string | undefined;
  /** Chosen with `/model`, sent with the next turn; Codex keeps it for the ones after. */
  private nextModel: string | undefined;
  /** The thread's own sandbox, kept so "Workspace" returns to the person's settings for it. */
  private workspace: Record<string, unknown> = { type: "workspaceWrite" };
  private mode: string | undefined;
  /** A mode chosen since the last turn, sent with the next one like the model. */
  private nextPolicy: { approvalPolicy: string; sandboxPolicy: unknown } | undefined;

  constructor(
    command: string[],
    private readonly launch: AgentLaunch,
    private readonly sink: AgentSink,
    private readonly protocol: Protocol,
    private readonly version: string | undefined,
  ) {
    this.proc = new JsonLineProcess([...command, "app-server"], launch.cwd, {
      message: (value) => this.onMessage(value),
      malformed: () => {
        if (this.warnedMalformed) return;
        this.warnedMalformed = true;
        this.sink.notice("warning", "Codex sent a message Velloo couldn't read; it was skipped.");
      },
      exit: (code, stderr) => {
        const reason = this.closing
          ? undefined
          : stderr.split("\n").filter(Boolean).at(-1) ||
            `Codex exited with code ${code ?? "unknown"}.`;
        this.rpc.failAll(new AgentError("unavailable", reason ?? "Codex stopped."));
        this.sink.exited(reason);
      },
    });
    this.rpc = new JsonRpc((value) => this.proc.write(value));
    this.cwd = launch.cwd;
  }

  /** The directory a thread ran in, when it is in this checkout and still there. */
  private async threadCwd(threadId: string): Promise<string | undefined> {
    if (!this.protocol.client.has("thread/read")) return undefined;
    const result = await this.rpc
      .request("thread/read", { threadId, includeTurns: false })
      .catch(() => undefined);
    const where = asRecord(asRecord(result).thread).cwd;
    return typeof where === "string" && inCheckout(this.launch.cwd, where) ? where : undefined;
  }

  async open(): Promise<void> {
    try {
      await initialize(this.rpc, this.version ?? "0.0.0");
      if (this.launch.resume) this.cwd = (await this.threadCwd(this.launch.resume)) ?? this.cwd;
      const config = this.protocol.client.has("config/read")
        ? asRecord(
            asRecord(await this.rpc.request("config/read", { cwd: this.cwd }).catch(() => ({})))
              .config,
          )
        : {};
      const params = {
        cwd: this.cwd,
        approvalPolicy: config.approval_policy ?? DEFAULT_APPROVAL,
        sandbox: config.sandbox_mode ?? DEFAULT_SANDBOX,
        developerInstructions: this.launch.instructions,
        ...(this.launch.mcp ? { config: mcpOverride(this.launch.mcp, config) } : {}),
      };
      const resumed = this.launch.resume;
      const result = asRecord(
        resumed
          ? await this.rpc.request("thread/resume", { threadId: resumed, ...params })
          : await this.rpc.request("thread/start", { ...params, ephemeral: false }),
      );
      const thread = asRecord(result.thread);
      if (typeof thread.id !== "string")
        throw new AgentError("unavailable", "Codex didn't start a thread.");
      this.threadId = thread.id;
      const model = typeof result.model === "string" ? result.model : undefined;
      const version = this.version;
      if (asRecord(result.sandbox).type === "workspaceWrite")
        this.workspace = asRecord(result.sandbox);
      this.mode = modeOf(result.sandbox, result.approvalPolicy);
      this.sink.ready({
        providerSessionId: thread.id,
        environment: {
          execution: "local",
          host: hostname(),
          cwd: typeof result.cwd === "string" ? result.cwd : this.cwd,
          sandbox: sandboxLabel(result.sandbox),
          approvalMode: approvalLabel(result.approvalPolicy),
          ...(model ? { model } : {}),
          ...(version ? { providerVersion: version } : {}),
        },
        ...(typeof thread.name === "string" && thread.name ? { title: thread.name } : {}),
        resumable: thread.ephemeral !== true,
        terminalCommand: ["codex", "resume", thread.id],
      });
      if (resumed) this.sink.history(normalizeTurns(thread.turns));
      await this.loadModels(model);
      this.publishControls();
    } catch (error) {
      await this.close();
      if (error instanceof AgentError) throw error;
      throw new AgentError(
        "unavailable",
        `Codex couldn't start: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  async startTurn(text: string): Promise<string> {
    const model = this.nextModel;
    const policy = this.nextPolicy;
    const result = asRecord(
      await this.rpc.request("turn/start", {
        threadId: this.threadId,
        input: [textInput(text)],
        ...(model ? { model } : {}),
        ...policy,
      }),
    );
    if (model === this.nextModel) this.nextModel = undefined;
    if (policy === this.nextPolicy) this.nextPolicy = undefined;
    const id = asRecord(result.turn).id;
    if (typeof id !== "string") throw new AgentError("unavailable", "Codex didn't start a turn.");
    return id;
  }

  async steer(turnId: string, text: string): Promise<void> {
    await this.rpc.request("turn/steer", {
      threadId: this.threadId,
      input: [textInput(text)],
      expectedTurnId: turnId,
    });
  }

  async interrupt(turnId: string): Promise<void> {
    await this.rpc.request("turn/interrupt", { threadId: this.threadId, turnId });
  }

  async rename(title: string): Promise<void> {
    if (!this.protocol.client.has("thread/name/set")) return;
    await this.rpc.request("thread/name/set", { threadId: this.threadId, name: title });
  }

  async answer(
    approvalId: string,
    decision: AgentApprovalDecision,
    answers?: AgentAnswers,
  ): Promise<void> {
    const pending = this.approvals.get(approvalId);
    if (!pending) throw new AgentError("not-found", "That request is no longer waiting.");
    this.approvals.delete(approvalId);
    this.rpc.respond(pending.rpcId, approvalResponse(pending, decision, answers));
  }

  async close(): Promise<void> {
    this.closing = true;
    await this.proc.close();
  }

  async setModel(model: string): Promise<string | undefined> {
    const option = this.models.find((m) => m.id === model);
    if (!option) throw new AgentError("invalid", "Codex doesn't offer that model.");
    this.model = model;
    this.nextModel = option.model;
    return option.model;
  }

  async setMode(mode: string): Promise<{ sandbox: string; approvalMode: string }> {
    const preset = MODE_POLICY[mode];
    if (!preset) throw new AgentError("invalid", "Codex doesn't have that mode.");
    const sandboxPolicy =
      preset.sandbox === "workspaceWrite" ? this.workspace : { type: preset.sandbox };
    this.nextPolicy = { approvalPolicy: preset.approval, sandboxPolicy };
    this.mode = mode;
    return { sandbox: sandboxLabel(sandboxPolicy), approvalMode: approvalLabel(preset.approval) };
  }

  async mcpServers(): Promise<AgentMcpServer[]> {
    const servers: AgentMcpServer[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < 10; page++) {
      const result = asRecord(
        await this.rpc.request("mcpServerStatus/list", {
          threadId: this.threadId,
          detail: "toolsAndAuthOnly",
          ...(cursor ? { cursor } : {}),
        }),
      );
      for (const raw of Array.isArray(result.data) ? result.data : []) {
        const server = asRecord(raw);
        const error = typeof server.toolsError === "string" ? server.toolsError : undefined;
        const signedOut = server.authStatus === "notLoggedIn";
        const status = MCP_STATUS[String(server.runtimeStatus)] ?? "unknown";
        servers.push({
          name: String(server.name ?? ""),
          status: signedOut && status === "unknown" ? "needs-auth" : status,
          ...(error ? { detail: error } : signedOut ? { detail: "Not signed in" } : {}),
          tools: Object.keys(asRecord(server.tools)).length,
        });
      }
      cursor = typeof result.nextCursor === "string" ? result.nextCursor : undefined;
      if (!cursor) break;
    }
    return servers;
  }

  /** The models Codex offers in its own picker, and which of them this thread runs. */
  private async loadModels(current: string | undefined): Promise<void> {
    if (!this.protocol.client.has("model/list")) return;
    try {
      const result = asRecord(await this.rpc.request("model/list", {}));
      this.models = (Array.isArray(result.data) ? result.data : []).flatMap((raw) => {
        const m = asRecord(raw);
        if (m.hidden === true || typeof m.id !== "string" || typeof m.model !== "string") return [];
        return [
          {
            id: m.id,
            model: m.model,
            label: typeof m.displayName === "string" && m.displayName ? m.displayName : m.model,
            ...(typeof m.description === "string" && m.description
              ? { description: m.description }
              : {}),
          },
        ];
      });
      this.model = this.models.find((m) => m.model === current)?.id;
    } catch {
      // An older or unreachable catalog only means /model isn't offered.
      this.models = [];
    }
  }

  private publishControls(): void {
    this.sink.controls({
      commands: [],
      models: this.models.map(({ model: _model, ...option }) => option),
      ...(this.model ? { model: this.model } : {}),
      modes: MODES,
      ...(this.mode ? { mode: this.mode } : {}),
      ...(this.protocol.client.has("mcpServerStatus/list") ? { mcp: { actions: [] } } : {}),
    });
  }

  private onMessage(value: unknown): void {
    const incoming = this.rpc.handle(value);
    if (!incoming || incoming.kind === "response") return;
    if (incoming.kind === "request") this.onRequest(incoming.id, incoming.method, incoming.params);
    else this.onNotification(incoming.method, incoming.params);
  }

  private ours(params: Record<string, unknown>): boolean {
    return (
      params.threadId === undefined || params.threadId === null || params.threadId === this.threadId
    );
  }

  private onNotification(method: string, p: Record<string, unknown>): void {
    if (!this.ours(p)) return;
    const turnId = typeof p.turnId === "string" ? p.turnId : "";
    switch (method) {
      case "turn/started": {
        const id = asRecord(p.turn).id;
        if (typeof id === "string") this.sink.turnStarted(id);
        return;
      }
      case "turn/completed": {
        const turn = asRecord(p.turn);
        if (typeof turn.id !== "string") return;
        const status = turnStatus(turn.status);
        const raw = asRecord(turn.error).message;
        const message = typeof raw === "string" && raw !== this.turnError.said ? raw : undefined;
        if (this.turnError.systemError && !this.turnError.said && !message) {
          this.sink.notice("error", SYSTEM_ERROR);
        }
        this.turnError = {};
        this.sink.turnCompleted(turn.id, status === "running" ? "completed" : status, message);
        return;
      }
      case "item/started":
      case "item/completed": {
        const raw = asRecord(p.item);
        if (raw.type === "fileChange" && typeof raw.id === "string") {
          this.itemPaths.set(
            raw.id,
            fileChanges(raw.changes).map((c) => c.path),
          );
        }
        const item = normalizeItem(raw);
        if (item && turnId) this.sink.item(turnId, item);
        return;
      }
      case "item/agentMessage/delta":
      case "item/reasoning/summaryTextDelta":
      case "item/plan/delta":
        if (typeof p.itemId === "string" && typeof p.delta === "string") {
          this.sink.delta(turnId, p.itemId, "text", p.delta);
        }
        return;
      case "item/commandExecution/outputDelta":
        if (typeof p.itemId === "string" && typeof p.delta === "string") {
          this.sink.delta(turnId, p.itemId, "output", p.delta);
        }
        return;
      case "turn/diff/updated":
        if (typeof p.diff === "string") this.sink.turnDiff(turnId, p.diff);
        return;
      case "turn/plan/updated": {
        const plan = Array.isArray(p.plan) ? p.plan : [];
        this.sink.item(turnId, {
          kind: "plan",
          id: `plan-${turnId}`,
          steps: plan.map((raw) => {
            const step = asRecord(raw);
            return {
              text: String(step.step ?? ""),
              status:
                step.status === "completed"
                  ? "completed"
                  : step.status === "inProgress"
                    ? "in-progress"
                    : "pending",
            };
          }),
        });
        return;
      }
      case "thread/name/updated":
        if (typeof p.threadName === "string" && p.threadName) this.sink.titled(p.threadName);
        return;
      case "serverRequest/resolved": {
        for (const [approvalId, pending] of this.approvals) {
          if (pending.rpcId === p.requestId) {
            this.approvals.delete(approvalId);
            this.sink.approvalWithdrawn(approvalId);
          }
        }
        return;
      }
      case "error": {
        const message = asRecord(p.error).message;
        if (typeof message !== "string") return;
        this.sink.notice(
          p.willRetry ? "warning" : "error",
          p.willRetry ? `${message} Retrying…` : message,
        );
        if (!p.willRetry) this.turnError.said = message;
        return;
      }
      case "mcpServer/startupStatus/updated":
        if (p.name === this.launch.mcp?.name && p.status === "failed") {
          this.sink.notice(
            "error",
            `The Velloo MCP server didn't start in Codex${typeof p.error === "string" ? `: ${p.error}` : "."} Design edits won't reach the canvas.`,
          );
        }
        return;
      case "warning":
      case "configWarning":
      case "deprecationNotice":
        if (typeof p.message === "string") this.sink.notice("warning", p.message);
        return;
      case "thread/status/changed":
        // Said when the turn ends, and only if nothing more specific was.
        if (asRecord(p.status).type === "systemError") this.turnError.systemError = true;
        return;
      default:
        return;
    }
  }

  private onRequest(id: RpcId, method: string, p: Record<string, unknown>): void {
    const request = approvalRequest(method, p, this.itemPaths, this.cwd);
    if (!request) {
      // Nothing Velloo registered asks for these (dynamic tools, external auth,
      // attestation); refusing is the safe answer and Codex reports it.
      this.rpc.respondError(id, -32601, `Velloo doesn't handle ${method}.`);
      return;
    }
    const approvalId = `codex-${String(id)}`;
    this.approvals.set(approvalId, { rpcId: id, method, params: p });
    this.sink.approval({ ...request, id: approvalId });
  }
}

function textInput(text: string) {
  return { type: "text", text, text_elements: [] };
}

/**
 * Point this session's `velloo` server at the open design. Codex merges a
 * config override into the person's own entry, so the override must keep that
 * entry's transport: a stdio entry gets a command for this design, an HTTP
 * entry this daemon's URL. Its tools run without asking — they edit the design
 * open beside the agent, through the canvas's own history — while a tool the
 * person set to ask in their own entry still asks.
 */
function mcpOverride(mcp: NonNullable<AgentLaunch["mcp"]>, config: Record<string, unknown>) {
  const existing = asRecord(asRecord(config.mcp_servers)[mcp.name]);
  const useUrl = typeof existing.url === "string" || !mcp.command;
  const [exe, ...args] = mcp.command ?? [];
  const approve = { default_tools_approval_mode: "approve" };
  return {
    [`mcp_servers.${mcp.name}`]: useUrl
      ? { url: mcp.url, enabled: true, ...approve }
      : { command: exe, args, ...(mcp.env ? { env: mcp.env } : {}), enabled: true, ...approve },
  };
}

function approvalRequest(
  method: string,
  p: Record<string, unknown>,
  itemPaths: Map<string, string[]>,
  cwd: string,
): Omit<AgentApprovalRequest, "id"> | null {
  const base = {
    ...(typeof p.turnId === "string" ? { turnId: p.turnId } : {}),
    ...(typeof p.itemId === "string" ? { itemId: p.itemId } : {}),
    ...(typeof p.reason === "string" && p.reason ? { reason: p.reason } : {}),
    requestedAt: new Date().toISOString(),
  };
  const all: AgentApprovalDecision[] = ["allow-once", "allow-session", "deny", "abort"];
  switch (method) {
    case "item/commandExecution/requestApproval":
    case "execCommandApproval": {
      const raw = Array.isArray(p.command) ? p.command.join(" ") : String(p.command ?? "");
      const rule = proposedRule(method, p);
      return {
        ...base,
        kind: "command",
        title: p.kind === "writeStdin" ? "Send input to a running command" : "Run a command",
        command: displayCommand(raw),
        cwd: typeof p.cwd === "string" ? p.cwd : cwd,
        decisions: rule ? ["allow-once", "allow-session", "allow-always", "deny", "abort"] : all,
        ...(rule
          ? {
              always: `Don't ask again for commands that start with \`${rule.join(" ")}\` — saved to your Codex rules.`,
            }
          : {}),
      };
    }
    case "item/fileChange/requestApproval":
    case "applyPatchApproval": {
      const paths =
        (typeof p.itemId === "string" ? itemPaths.get(p.itemId) : undefined) ??
        Object.keys(asRecord(p.fileChanges));
      return {
        ...base,
        kind: "file-change",
        title:
          typeof p.grantRoot === "string" ? `Allow writes under ${p.grantRoot}` : "Change files",
        ...(paths.length ? { paths } : {}),
        cwd,
        decisions: all,
      };
    }
    case "item/permissions/requestApproval": {
      const input = summarize(p.permissions);
      return {
        ...base,
        kind: "permissions",
        title: "Grant more access",
        ...(input ? { input } : {}),
        cwd: typeof p.cwd === "string" ? p.cwd : cwd,
        decisions: ["allow-once", "allow-session", "deny"],
      };
    }
    case "item/tool/requestUserInput": {
      const questions = userInputQuestions(p);
      return {
        ...base,
        kind: "question",
        title: questions[0]?.question ?? "Codex has a question",
        ...(questions.length ? { questions } : {}),
        decisions: questions.length ? ["allow-once", "deny"] : ["deny"],
      };
    }
    case "mcpServer/elicitation/request": {
      const answer = confirmationAnswer(p);
      return {
        ...base,
        kind: "tool",
        title: typeof p.message === "string" ? p.message : "An MCP server is asking for input",
        ...(typeof p.serverName === "string"
          ? { tool: p.serverName, reason: `Asked by the ${p.serverName} MCP server.` }
          : {}),
        ...(typeof p.url === "string" ? { input: p.url } : {}),
        // A yes/no question can be answered here; a form asking for values
        // can't, and is only declined.
        decisions: answer ? ["allow-once", "deny", "abort"] : ["deny", "abort"],
      };
    }
    default:
      return null;
  }
}

/**
 * request_user_input's questions. One with no options is answered only in the
 * person's own words; `isOther` adds that to one that has them.
 */
function userInputQuestions(p: Record<string, unknown>): AgentQuestion[] {
  const questions = Array.isArray(p.questions) ? p.questions.map(asRecord) : [];
  return questions.flatMap((q) => {
    const question =
      typeof q.question === "string" && q.question ? q.question : String(q.header ?? "");
    if (typeof q.id !== "string" || !question) return [];
    const options = (Array.isArray(q.options) ? q.options.map(asRecord) : []).flatMap((o) =>
      typeof o.label === "string" && o.label
        ? [
            {
              label: o.label,
              ...(typeof o.description === "string" && o.description
                ? { description: o.description }
                : {}),
            },
          ]
        : [],
    );
    return [
      {
        id: q.id,
        question,
        ...(typeof q.header === "string" && q.header && q.header !== question
          ? { header: q.header }
          : {}),
        options,
        ...(q.isOther === true || options.length === 0 ? { other: true } : {}),
        ...(q.isSecret === true ? { secret: true } : {}),
      },
    ];
  });
}

/**
 * The content that says "yes" to an elicitation that is only a confirmation —
 * a form with nothing to fill, or whose required fields are all yes/no. Null
 * for anything that asks for values, which Velloo has no form to collect.
 */
function confirmationAnswer(p: Record<string, unknown>): Record<string, boolean> | null {
  if (p.mode === "url") return null;
  const schema = asRecord(p.requestedSchema);
  const properties = asRecord(schema.properties);
  const required = Array.isArray(schema.required)
    ? schema.required.filter((r) => typeof r === "string")
    : [];
  const answer: Record<string, boolean> = {};
  for (const name of required) {
    if (asRecord(properties[name]).type !== "boolean") return null;
    answer[name] = true;
  }
  return answer;
}

/** The rule Codex proposed to stop asking for commands like this one, if any. */
function proposedRule(method: string, p: Record<string, unknown>): string[] | null {
  if (method !== "item/commandExecution/requestApproval") return null;
  const rule = p.proposedExecpolicyAmendment;
  return Array.isArray(rule) && rule.length > 0 && rule.every((t) => typeof t === "string")
    ? (rule as string[])
    : null;
}

function approvalResponse(
  pending: PendingApproval,
  decision: AgentApprovalDecision,
  answers: AgentAnswers | undefined,
): unknown {
  if (decision === "allow-always") {
    const rule = proposedRule(pending.method, pending.params);
    if (rule)
      return { decision: { acceptWithExecpolicyAmendment: { execpolicy_amendment: rule } } };
    // Never offered without a rule; answered as the closest thing that is.
    decision = "allow-session";
  }
  switch (pending.method) {
    case "item/commandExecution/requestApproval":
    case "item/fileChange/requestApproval":
      return { decision: APPROVAL_DECISION[decision] };
    case "execCommandApproval":
    case "applyPatchApproval":
      return { decision: LEGACY_DECISION[decision] };
    case "item/permissions/requestApproval": {
      const granted = decision === "allow-once" || decision === "allow-session";
      const requested = asRecord(pending.params.permissions);
      const permissions = granted
        ? Object.fromEntries(
            Object.entries(requested).filter(([, v]) => v !== null && v !== undefined),
          )
        : {};
      return { permissions, scope: decision === "allow-session" ? "session" : "turn" };
    }
    case "item/tool/requestUserInput":
      return {
        answers: Object.fromEntries(
          Object.entries(decision === "allow-once" ? (answers ?? {}) : {}).map(([id, picked]) => [
            id,
            { answers: picked },
          ]),
        ),
      };
    case "mcpServer/elicitation/request": {
      const answer = decision === "allow-once" ? confirmationAnswer(pending.params) : null;
      if (answer) return { action: "accept", content: answer, _meta: null };
      return { action: decision === "abort" ? "cancel" : "decline", content: null, _meta: null };
    }
    default:
      return {};
  }
}
