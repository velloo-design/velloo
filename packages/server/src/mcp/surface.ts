import { isDeepStrictEqual } from "node:util";
import type { McpServer, RegisteredTool } from "@modelcontextprotocol/server";
import { z } from "zod";
import { summarizeIssues, unambiguousRenames } from "./argument-issues.ts";
import { wrapRegisterTool } from "./register-tool.ts";
import { leanSchema } from "./tool-policy.ts";
import { errorResult, jsonResult, type McpContent, type McpResult } from "./tools/result.ts";

export const MCP_SURFACE_MODES = ["guided", "full"] as const;
export type McpSurfaceMode = (typeof MCP_SURFACE_MODES)[number];

export type McpSurfaceSelection = {
  mode: McpSurfaceMode;
};

export const DEFAULT_MCP_SURFACE: McpSurfaceSelection = { mode: "guided" };

export type SurfaceParseResult =
  { ok: true; selection: McpSurfaceSelection } | { ok: false; error: string };

/**
 * Workflow profiles are gone: their allow-lists amputated operations their own
 * recipes needed (`code-to-design` forbade the `add_board` its bare-folder
 * setup order calls for), and a session's surface is immutable, so a blocked
 * agent had no way back. Legacy selections still parse rather than failing the
 * handshake — a stale MCP URL in a client config keeps working, and the old
 * `profile` mode meant "native schemas, no façade", which is what `full` is.
 */
const LEGACY_SURFACE_ALIASES: Record<string, McpSurfaceMode> = { profile: "full" };

export function parseMcpSurfaceSelection(modeValue?: string | null): SurfaceParseResult {
  const raw = modeValue || DEFAULT_MCP_SURFACE.mode;
  const mode = (LEGACY_SURFACE_ALIASES[raw] ?? raw) as McpSurfaceMode;
  if (!(MCP_SURFACE_MODES as readonly string[]).includes(mode)) {
    return {
      ok: false,
      error: `unknown MCP surface "${raw}"; expected ${MCP_SURFACE_MODES.join(", ")}`,
    };
  }
  return { ok: true, selection: { mode } };
}

export function parseMcpSurfaceUrl(url: string | undefined): SurfaceParseResult {
  const parsed = new URL(url ?? "/mcp", "http://velloo.local");
  return parseMcpSurfaceSelection(parsed.searchParams.get("surface"));
}

export function withMcpSurfaceUrl(url: string, selection: McpSurfaceSelection): string {
  const parsed = new URL(url);
  parsed.searchParams.set("surface", selection.mode);
  parsed.searchParams.delete("profile");
  return parsed.toString();
}

const SCHEMA_TOOL = "operation_schema";

/**
 * Names an agent guesses for an operation that has another, unambiguously:
 * a person asks for "the Park poster look", and a Look is read with
 * `get_theme`. Taken by the façade but never listed, so they cost no context.
 * The full surface calls native tools by name and doesn't take them.
 */
const OPERATION_ALIASES: Record<string, string> = {
  get_look: "get_theme",
};

const currentName = (name: unknown): unknown =>
  typeof name === "string" ? (OPERATION_ALIASES[name] ?? name) : name;

/** An operation enum that also takes an alias; its JSON Schema is the enum's. */
const operationEnum = <T extends z.ZodType>(names: T) => z.preprocess(currentName, names);

/**
 * The arguments of the operations nearly every session calls, so the façade's
 * opaque `arguments` object doesn't send a careful model to
 * `operation_schema` first: the eval tapes showed five to eight of those
 * lookups a run, almost all for these. In the tool's own description because
 * that is the one text every client shows whole. Required arguments, and the
 * one optional worth knowing.
 */
const CORE_CALLS =
  'The changes most sessions make, with their arguments: `compose { screenId, mode: "append" | "replace", jsx | file, parentPath?, path?, boardId? }` (`file`: an app page to read instead of sending `jsx`; a whole-tree "replace" creates and frames the screen) · `import_theme { cssPath, apply: true }` · `set_theme { tokens?: { "colors.primary.DEFAULT": "#4f46e5" }, fonts?: [{ role: "sans", family: "Inter", google: true }] }` (`google` loads the face from Google Fonts) · `update_props { screenId, patches: [{ path, propPatch?, style? }] }` · `update_frame { screenId, h }` (a frame follows the height of its screen until you set one) · `add_board { name }` · `add_screen { name, id? }` · `add_frame { boardId, screenId }` · `connect_frames { edges: [{ from, to, label?, state? }] }` (arrows between frames, a board as a flow: `state` — "loading", "empty", "error", "success" — makes `to` that state of `from`\'s step instead of a next step).';

/** The reads most sessions make — `read_velloo`'s counterpart of {@link CORE_CALLS}. */
const CORE_READS =
  'The reads most sessions make: `get_screen { screenId, mode?: "jsx" | "outline" }` · `list_components { filter? }` · `screenshot { screenId }` · `compare_to_url { screenId, source: { url } }` · `emit_code { screenId }` · `get_sketchbook {}` when someone wants to see options for a redesign or a new look before anything is built: start there, and its `next` says what to do and what is theirs to choose.';

/**
 * Claude Code defers MCP tools behind its tool search by default: a session
 * starts with their names only, so the argument lists in `read_velloo`'s and
 * `call_velloo`'s descriptions would cost a search before they are read. The
 * three tools a session works through load upfront (~1.3k tokens);
 * `operation_schema` stays deferred, since both façades answer it too.
 */
const LOAD_UPFRONT = { "anthropic/alwaysLoad": true };

type CallableHandler = (args: unknown, extra: unknown) => McpResult | Promise<McpResult>;
type RegisteredNative = RegisteredTool & { handler: CallableHandler };

function schemaJson(tool: RegisteredNative): Record<string, unknown> {
  if (!tool.inputSchema) return { type: "object", properties: {}, additionalProperties: false };
  try {
    // `io: "input"` because this schema tells the agent what to *send*. Without
    // it every jsonTolerant() argument (a string-or-object union carrying a
    // transform) throws "Transforms cannot be represented in JSON Schema", and
    // the tree-taking operations — add_screen among them — answer
    // operation_schema and their own correction hint with nothing.
    return leanSchema(z.toJSONSchema(tool.inputSchema as z.ZodType, { io: "input" })) as Record<
      string,
      unknown
    >;
  } catch {
    return { type: "object", description: "Schema is not representable as JSON Schema" };
  }
}

/** Top-level argument names an operation accepts, for a rejection's hint. */
function acceptedKeys(schema: Record<string, unknown>): string[] {
  const properties = schema.properties;
  return properties && typeof properties === "object" ? Object.keys(properties) : [];
}

function operationHelp(
  operation: string,
  tool: RegisteredNative,
  schema = schemaJson(tool),
): Record<string, unknown> {
  return {
    operation,
    description: tool.description ?? "",
    inputSchema: schema,
  };
}

/** The failing call's own error text, for the plan summary. */
function errorTextOf(result: McpResult): string {
  return result.content
    .filter((part): part is McpContent & { type: "text"; text: string } => part.type === "text")
    .map((part) => part.text)
    .join(" ")
    .slice(0, 400);
}

function appendSchemaHelp(result: McpResult, operation: string, tool: RegisteredNative): McpResult {
  if (result.isError !== true) return result;
  return {
    ...result,
    content: [
      ...result.content,
      {
        type: "text",
        text: JSON.stringify({ kind: "OperationSchemaHelp", ...operationHelp(operation, tool) }),
      },
    ],
  };
}

/**
 * A native result as the façade passes it on: its text. The structured copy
 * answers the native tool's output schema, which the façade doesn't declare —
 * left on, a client is free to hand the model the same payload twice.
 */
function textOnly(result: McpResult): McpResult {
  const { structuredContent: _structured, ...rest } = result;
  return rest;
}

function withRenameNote(result: McpResult, renamed: Record<string, string>): McpResult {
  const names = Object.entries(renamed).map(([from, to]) => `\`${from}\` as \`${to}\``);
  return {
    ...result,
    content: [
      ...result.content,
      {
        type: "text",
        text: JSON.stringify({
          kind: "ArgumentsRenamed",
          renamed,
          note: `Read ${names.join(", ")}; use the documented name next time.`,
        }),
      },
    ],
  };
}

/**
 * What a rewritten call was read as, so the next one is sent that way. Long
 * values are cut: the agent wrote them, and only the shape is news.
 */
function withReadingNote(result: McpResult, read: unknown): McpResult {
  const short = JSON.stringify(read, (_key, value: unknown) => {
    if (typeof value === "string" && value.length > 60) return `${value.slice(0, 59)}…`;
    return Array.isArray(value) && value.length > 3 ? [...value.slice(0, 3), "…"] : value;
  });
  return {
    ...result,
    content: [
      ...result.content,
      {
        type: "text",
        text: JSON.stringify({
          kind: "ArgumentsRead",
          note:
            short.length <= MAX_READING_CHARS
              ? `Read as ${short}; send that form next time.`
              : `Read as { ${Object.keys(read as object).join(", ")} }; send those arguments next time.`,
        }),
      },
    ],
  };
}

const MAX_READING_CHARS = 400;

/** Short forms {@link CORE_CALLS} teaches: rewritten like a guess, but right as sent. */
const DOCUMENTED_SHORT_FORMS: Record<string, readonly string[]> = {
  update_frame: ["screenId", "h"],
};

function isDocumentedForm(operation: string, args: unknown): boolean {
  const keys = DOCUMENTED_SHORT_FORMS[operation];
  return (
    keys !== undefined &&
    typeof args === "object" &&
    args !== null &&
    Object.keys(args).every((key) => keys.includes(key))
  );
}

/**
 * Install a registration gate before policy/trace wrappers are added. Native
 * tools still register internally so the façade can call their real handlers,
 * but tools outside the selected public surface are disabled before listTools.
 */
export function applyMcpToolSurface(
  mcp: McpServer,
  selection: McpSurfaceSelection,
  frames?: FrameIndex,
): { finish(): void; nativeTools(): ReadonlyMap<string, RegisteredTool> } {
  const native = new Map<string, RegisteredNative>();
  let registeringNative = true;

  wrapRegisterTool(mcp, (original) => (name, config, handler) => {
    const registered = original(name, config, handler) as RegisteredNative;
    if (registeringNative) {
      native.set(name, registered);
      if (selection.mode !== "full") registered.disable();
    }
    return registered;
  });

  const describe = (asked: string): McpResult => {
    const name = currentName(asked) as string;
    const tool = native.get(name);
    return tool
      ? jsonResult(operationHelp(name, tool))
      : errorResult({ kind: "UnknownOperation", operation: name });
  };

  const invoke = async (asked: string, args: unknown, extra: unknown): Promise<McpResult> => {
    const operation = currentName(asked) as string;
    // Agents reach for the schema tool through the façade they already hold;
    // answering beats a -32602 enum rejection that names neither tool.
    if (operation === SCHEMA_TOOL) {
      const target = (args as { operation?: unknown } | undefined)?.operation;
      return typeof target === "string"
        ? describe(target)
        : errorResult({
            kind: "InvalidOperationArguments",
            operation: SCHEMA_TOOL,
            problem: 'Pass the operation to describe: { "operation": "<name>" }.',
          });
    }
    const tool = native.get(operation);
    if (!tool) return errorResult({ kind: "UnknownOperation", operation });
    if (tool.inputSchema) {
      const normalized = normalizeArguments(operation, args, frames);
      const rewritten = !isDeepStrictEqual(normalized, args) && !isDocumentedForm(operation, args);
      let parsed = await (tool.inputSchema as z.ZodType).safeParseAsync(normalized);
      let renamed: Record<string, string> = {};
      if (
        !parsed.success &&
        normalized &&
        typeof normalized === "object" &&
        !Array.isArray(normalized)
      ) {
        // A near-miss argument name (`screen` for `screenId`) with only one
        // possible reading costs the agent a round trip for nothing: take it,
        // and say so, so the next call uses the documented name.
        const input = normalized as Record<string, unknown>;
        renamed = unambiguousRenames(parsed.error.issues, acceptedKeys(schemaJson(tool)), input);
        if (Object.keys(renamed).length > 0) {
          const retried = await (tool.inputSchema as z.ZodType).safeParseAsync(
            Object.fromEntries(
              Object.entries(input).map(([key, value]) => [renamed[key] ?? key, value]),
            ),
          );
          if (retried.success) parsed = retried;
          else renamed = {};
        }
      }
      if (!parsed.success) {
        // One JSON Schema build answers both the hint and the help beside it.
        const schema = schemaJson(tool);
        const problem = summarizeIssues(
          parsed.error.issues,
          acceptedKeys(schema),
          operation,
          normalized && typeof normalized === "object" && !Array.isArray(normalized)
            ? (normalized as Record<string, unknown>)
            : undefined,
        );
        return errorResult({
          kind: "InvalidOperationArguments",
          operation,
          // One readable sentence first; the raw issues stay for exactness.
          ...(problem ? { problem } : {}),
          issues: parsed.error.issues,
          ...operationHelp(operation, tool, schema),
        });
      }
      const result = appendSchemaHelp(
        textOnly(await tool.handler(parsed.data, extra)),
        operation,
        tool,
      );
      // A refused call has its own advice; this would send the agent back to it.
      const noted =
        rewritten && result.isError !== true ? withReadingNote(result, normalized) : result;
      return Object.keys(renamed).length > 0 ? withRenameNote(noted, renamed) : noted;
    }
    return appendSchemaHelp(textOnly(await tool.handler(extra, undefined)), operation, tool);
  };

  return {
    nativeTools: () => native,
    finish() {
      registeringNative = false;
      if (selection.mode !== "guided") return;
      const nativeOperation = z.enum([...native.keys()] as [string, ...string[]]);
      const operation = operationEnum(
        z.enum([SCHEMA_TOOL, ...native.keys()] as [string, ...string[]]),
      );
      // Reads and changes are two tools so a host can tell them apart before
      // the call: one tool carrying both is, by MCP's defaults, destructive,
      // and every screenshot asked the same permission `remove_screen` does.
      const isRead = (name: string) => native.get(name)?.annotations?.readOnlyHint === true;
      const reads = [SCHEMA_TOOL, ...[...native.keys()].filter(isRead)];
      // operation_schema stays callable from both: an agent asks for a schema
      // through whichever tool it is holding.
      const changes = [SCHEMA_TOOL, ...[...native.keys()].filter((name) => !isRead(name))];
      const sentToTheOther = (tool: string, other: string, belongs: (name: string) => boolean) =>
        ({
          error: (issue: { input?: unknown }) =>
            typeof issue.input === "string" && belongs(issue.input)
              ? `"${issue.input}" is called with ${other}, not ${tool}: ${other} { operation: "${issue.input}", arguments }`
              : undefined,
        }) as const;

      mcp.registerTool(
        "read_velloo",
        {
          title: "Read the Velloo design",
          _meta: LOAD_UPFRONT,
          description: `Run one Velloo operation that only reads: the design, a render, a comparison, the code it emits. Changes go through call_velloo. Failed calls include the exact correction schema. ${CORE_READS}`,
          inputSchema: {
            operation: operationEnum(
              z.enum(
                reads as [string, ...string[]],
                sentToTheOther("read_velloo", "call_velloo", (name) => changes.includes(name)),
              ),
            ),
            arguments: z
              .record(z.string(), z.unknown())
              .optional()
              .describe("Arguments object for the native operation"),
          },
        },
        async ({ operation: name, arguments: args }, extra) => invoke(name, args ?? {}, extra),
      );

      mcp.registerTool(
        "call_velloo",
        {
          title: "Change the Velloo design",
          _meta: LOAD_UPFRONT,
          description: `Run one Velloo operation that changes the design. Reads go through read_velloo. Failed calls include the exact correction schema. ${CORE_CALLS}`,
          inputSchema: {
            operation: operationEnum(
              z.enum(
                changes as [string, ...string[]],
                sentToTheOther("call_velloo", "read_velloo", (name) => reads.includes(name)),
              ),
            ),
            arguments: z
              .record(z.string(), z.unknown())
              .optional()
              .describe("Arguments object for the native operation"),
          },
        },
        async ({ operation: name, arguments: args }, extra) => invoke(name, args ?? {}, extra),
      );

      mcp.registerTool(
        "run_velloo_plan",
        {
          title: "Run several Velloo calls",
          _meta: LOAD_UPFRONT,
          description:
            "Run up to eight native Velloo calls sequentially, stopping on the first error by default.",
          inputSchema: {
            calls: z
              .array(
                // Strict, so a value given twice is refused rather than stripped.
                z.strictObject({
                  operation,
                  arguments: z.record(z.string(), z.unknown()).optional(),
                }),
              )
              .min(1)
              .max(8),
            stopOnError: z.boolean().default(true),
          },
        },
        async ({ calls, stopOnError }, extra) => {
          const content: McpContent[] = [];
          let failedAt: number | null = null;
          const failures: { index: number; operation: string; error: string }[] = [];
          for (const [index, call] of calls.entries()) {
            // A switch retargets every call after it, and the plan's results
            // would silently describe two designs — it has to stand alone.
            const result =
              call.operation === "switch_design"
                ? errorResult({
                    kind: "SwitchDesignInPlan",
                    message: "Call switch_design on its own, then plan against the new design.",
                  })
                : await invoke(call.operation, call.arguments ?? {}, extra);
            content.push({
              type: "text",
              text: JSON.stringify({
                index,
                operation: call.operation,
                isError: result.isError === true,
              }),
            });
            content.push(...result.content);
            if (result.isError === true) {
              failures.push({ index, operation: call.operation, error: errorTextOf(result) });
              if (stopOnError !== false) {
                failedAt = index;
                break;
              }
            }
          }
          const failure = failures.at(-1);
          const summary =
            failedAt === null
              ? {
                  kind: "PlanCompleted",
                  // `completed` is what landed here too: a `stopOnError: false`
                  // plan runs every call, and some of them can still have failed.
                  completed: calls.length - failures.length,
                  ...(failures.length > 0 ? { failed: failures } : {}),
                }
              : {
                  kind: "PlanFailed",
                  failedAt,
                  // The failed call is not one of them: `completed` is what landed.
                  completed: failedAt,
                  operation: failure?.operation,
                  error: failure?.error,
                  remaining: calls.length - failedAt - 1,
                };
          return {
            ...(failedAt === null ? {} : { isError: true as const }),
            content: [{ type: "text", text: JSON.stringify(summary) }, ...content],
          };
        },
      );

      mcp.registerTool(
        SCHEMA_TOOL,
        {
          title: "Describe a Velloo operation",
          description:
            "Return the exact schema and description for one native operation. Not a step before calling it: a failed call returns the same schema.",
          inputSchema: { operation: operationEnum(nativeOperation) },
        },
        async ({ operation: name }) => describe(name),
      );
      takeFacadeCalls(mcp);
    },
  };
}

/**
 * Shapes agents send that mean one thing unambiguously, rewritten to the one
 * the operation takes. Anything else passes through untouched and is judged by
 * the schema as before.
 */
/**
 * A patch addressed by a node's bare id (`path: "hero-title"`): both eval
 * models wrote it so on a screen whose ids they had just read. A locator is an
 * index path or `@id`, so a bare id can only mean the `@` one.
 */
function atId(patch: unknown): unknown {
  if (typeof patch !== "object" || patch === null) return patch;
  const { path } = patch as { path?: unknown };
  // "" is the root, as `innerPath` spells it.
  if (path === "") return { ...patch, path: [] };
  return typeof path === "string" && /^[a-zA-Z][a-zA-Z0-9_-]*$/.test(path)
    ? { ...patch, path: `@${path}` }
    : patch;
}

/** `{ do: [...], dont: [...] }` as the two lists it holds; undefined when it is anything else. */
const ruleLists = (rules: unknown) => {
  if (typeof rules !== "object" || rules === null || Array.isArray(rules)) return undefined;
  const {
    do: one,
    dont: other,
    dos = one,
    donts = other,
    ...rest
  } = rules as Record<string, unknown>;
  const lists = [dos, donts].filter((list) => list !== undefined);
  if (Object.keys(rest).length > 0 || lists.length === 0 || !lists.every(Array.isArray)) {
    return undefined;
  }
  return { dos, donts };
};

/** Every frame of the folder, for a rewrite that has to find one. */
export type FrameIndex = () => { boardId: string; frameId: string; screenId: string }[];

const ARGUMENT_REWRITES: Record<
  string,
  (args: Record<string, unknown>, frames?: FrameIndex) => unknown
> = {
  // The single-edit form of `patches: [{ path, propPatch }]` — four OpenCRM
  // eval runs sent it, some twice in a row after being told the right shape.
  update_props: (args) => {
    const { path, props, propPatch, style, ...rest } = args;
    if (path === undefined || "patches" in rest) {
      if (!Array.isArray(rest.patches)) return args;
      const patches = rest.patches.map(atId);
      return patches.every((p, i) => p === (rest.patches as unknown[])[i])
        ? args
        : { ...args, patches };
    }
    const patch = propPatch ?? props;
    return {
      ...rest,
      patches: [
        atId({
          path,
          ...(patch !== undefined ? { propPatch: patch } : {}),
          ...(style !== undefined ? { style } : {}),
        }),
      ],
    };
  },
  // `{ boardId, name: "Sign-up flow" }` — the fields of the patch sent beside
  // the board they are for. Haiku renamed a board this way in the flow evals.
  update_board: (args) => {
    const { boardId, patch, ...fields } = args;
    if (patch !== undefined || Object.keys(fields).length === 0) return args;
    return { boardId, patch: fields };
  },
  // The same for a screen: `{ screenId, name: "Home — editorial" }`. Opus 5.5
  // and Sol 6.1 both renamed screens this way, in three of four sessions.
  update_screen: (args) => {
    const { screenId, patch, ...fields } = args;
    if (patch !== undefined || Object.keys(fields).length === 0) return args;
    return { screenId, patch: fields };
  },
  // One arrow, sent flat: `{ from, to, label, state }` with no `edges` around
  // it — GPT-6 Luna's first call in the flow evals.
  connect_frames: (args) => {
    const { edges, arrows, from, to, label, state, remove, ...rest } = args;
    if (edges !== undefined) return args;
    if (arrows !== undefined) return { ...rest, edges: arrows };
    if (from === undefined || to === undefined) return args;
    const arrow = { from, to, label, state, remove };
    for (const key of ["label", "state", "remove"] as const) {
      if (arrow[key] === undefined) delete arrow[key];
    }
    return { ...rest, edges: [arrow] };
  },
  // `directions: [{ id, name: "The Guide", description }]` — a direction's
  // title as every board, screen and theme spells it. Sonnet 5.5 and Terra 6.1
  // both start a sketchbook this way.
  update_sketchbook: (args) => {
    if (!Array.isArray(args.directions)) return args;
    let renamed = false;
    const directions = args.directions.map((direction: unknown) => {
      if (typeof direction !== "object" || direction === null) return direction;
      const { name, ...rest } = direction as Record<string, unknown>;
      if (typeof name !== "string" || rest.title !== undefined) return direction;
      renamed = true;
      return { ...rest, title: name };
    });
    return renamed ? { ...args, directions } : args;
  },
  // `{ boardId: "main" }` for a list of one, as every other board tool takes
  // it: Sonnet 5.5's first call in the publishing evals.
  request_publish: (args) => {
    const { boardId, ...rest } = args;
    return typeof boardId === "string" && rest.boardIds === undefined
      ? { ...rest, boardIds: [boardId] }
      : args;
  },
  // `{ name: "sketchbook" }`, `{ uri: "velloo://guide/sketchbook" }`.
  get_guide: (args) => {
    const { name, slug, uri, guide = name ?? slug ?? uri, ...rest } = args;
    return guide === undefined ? args : { ...rest, guide };
  },
  // `get_look { name }`: a Look is a theme, named as one.
  get_theme: (args) => {
    const { name, look, theme, ...rest } = args;
    const named = theme ?? look ?? name;
    return named === undefined ? args : { ...rest, theme: named };
  },
  // `{ boardId, frameId, h: 1200 }` — every video-collector run resized its
  // frame this way first.
  update_frame: (args, frames) => {
    const { boardId, frameId, id, screenId, patches, ...rest } = args;
    if (patches !== undefined) return args;
    // `height: 1135` is `h`, as every other box an agent has sized spells it.
    const { height, width, ...patch } = rest;
    if (height !== undefined && patch.h === undefined) patch.h = height;
    if (width !== undefined && patch.w === undefined) patch.w = width;
    // `id` beside a `boardId` can only be the frame's. A frame named by the
    // screen it shows, or with no board, is found where exactly one fits —
    // Haiku resized the frame it had just been given both ways.
    const placed = frames?.().filter(
      (frame) =>
        (boardId === undefined || frame.boardId === boardId) &&
        (frameId ?? id ?? screenId) ===
          (frameId !== undefined || id !== undefined ? frame.frameId : frame.screenId),
    );
    const only = placed?.length === 1 ? placed[0] : undefined;
    const frame = frameId ?? id ?? only?.frameId;
    if (frame === undefined) return args;
    return { boardId: boardId ?? only?.boardId, patches: [{ frameId: frame, patch }] };
  },
  // `{ frameId }` with no board: the one board that has a frame of that id.
  remove_frame: (args, frames) => {
    if (args.boardId !== undefined) return args;
    const { id, ...rest } = args;
    const frameId = rest.frameId ?? id;
    const placed = frames?.().filter((frame) => frame.frameId === frameId);
    return placed?.length === 1 ? { ...rest, boardId: placed[0]?.boardId, frameId } : args;
  },
  // The façade's own `{ operation, arguments }` vocabulary, for one call or as
  // the entries — its entries are `{ tool, args }`. Gemini sent a lone
  // `{ operation, args }` and burned steps on the correction.
  batch: (args, frames) => {
    const entry = (call: unknown): unknown => {
      if (typeof call !== "object" || call === null || Array.isArray(call)) return call;
      const {
        operation,
        tool,
        arguments: named,
        args: given,
        ...rest
      } = call as Record<string, unknown>;
      const target = tool ?? operation;
      if (target === undefined) return call;
      // An entry's args get the reading the same call would get on its own:
      // `{ path, style }` is one `update_props` edit here too.
      const own = given ?? named ?? {};
      return {
        ...rest,
        tool: target,
        args: typeof target === "string" ? normalizeArguments(target, own, frames) : own,
      };
    };
    // `operations` is the façade's word for a list of calls.
    const { operations, ...named } = args;
    const { calls = operations, atomic } = named;
    if (Array.isArray(calls)) return { ...named, calls: calls.map(entry) };
    if (calls !== undefined || (args.operation === undefined && args.tool === undefined)) {
      return args;
    }
    return { calls: [entry(args)], ...(atomic !== undefined ? { atomic } : {}) };
  },
  // `fonts: { display: "Archivo Black", sans: "Inter, system-ui, sans-serif" }`
  // — a map from role to family, which is how a theme object spells it.
  set_theme: (given) => {
    // One typeset written as the object it is (`typeset: { size, leading }`),
    // with the roles under the names a theme object gives them.
    let args = given;
    const typeset = args.typeset;
    if (typeof typeset === "object" && typeset !== null && !Array.isArray(typeset)) {
      const { heading, body, mono, leading, ...rest } = typeset as Record<string, unknown>;
      args = { ...args };
      args.typeset = [
        {
          ...rest,
          ...(leading !== undefined
            ? {
                leading:
                  typeof leading === "string" &&
                  leading.trim() !== "" &&
                  !Number.isNaN(Number(leading))
                    ? Number(leading)
                    : leading,
              }
            : {}),
          ...(heading !== undefined && rest.fontHeading === undefined
            ? { fontHeading: heading }
            : {}),
          ...(body !== undefined && rest.fontBody === undefined ? { fontBody: body } : {}),
          ...(mono !== undefined && rest.fontMono === undefined ? { fontMono: mono } : {}),
        },
      ];
    }
    const { fonts } = args;
    if (typeof fonts !== "object" || fonts === null || Array.isArray(fonts)) return args;
    const entries = Object.entries(fonts as Record<string, unknown>);
    const declared = entries.map(([role, value]) => {
      if (typeof value === "string") {
        const [family = "", ...tail] = value.split(",").map((part) => part.trim());
        const fallback = tail.join(", ");
        return {
          role,
          family: family.replace(/^["']|["']$/g, ""),
          ...(fallback ? { fallback } : {}),
        };
      }
      return typeof value === "object" && value !== null && !Array.isArray(value)
        ? { role, ...(value as Record<string, unknown>) }
        : null;
    });
    return declared.includes(null) ? args : { ...args, fonts: declared };
  },
  // `{ id, tree }` — the snippet named the way `add_snippet` names it, and the
  // fields of the patch sent beside it. Sonnet 5.5 replaced a body this way, and
  // `remove_snippet`'s own description says to clear a proxy with `proxyFor: null`.
  update_snippet: (args) => {
    const { snippetId, id, patch, name, params, tree, proxyFor, innerPatch, ...rest } = args;
    const fields = Object.fromEntries(
      Object.entries({ name, params, tree, proxyFor, innerPatch }).filter(
        ([, v]) => v !== undefined,
      ),
    );
    const given = patch ?? (Object.keys(fields).length > 0 ? fields : undefined);
    if (given === undefined || (patch !== undefined && Object.keys(fields).length > 0)) return args;
    return { ...rest, snippetId: snippetId ?? id, patch: given };
  },
  // `className: "text-5xl"` — the prop's own name for `classContains` (Sonnet, sketchbook evals).
  // `props: { c: "night.2" }` — one prop and its value, as the node holds it.
  // `query: "Get the Season Pass"` — a search box's word for the text filter (Sonnet, sketchbook evals).
  // `query: { props: { color: "text.secondary" } }` — the filters, wrapped (Sonnet, MUI handoff).
  find_nodes: (sent) => {
    const { className, ...unclassed } = sent;
    const given =
      typeof className === "string" && unclassed.classContains === undefined
        ? { ...unclassed, classContains: className }
        : sent;
    const { query, ...unqueried } = given;
    const wrapped =
      typeof query === "object" && query !== null && !Array.isArray(query)
        ? (query as Record<string, unknown>)
        : undefined;
    const args =
      typeof query === "string" && unqueried.text === undefined
        ? { ...unqueried, text: query }
        : wrapped && Object.keys(wrapped).every((key) => unqueried[key] === undefined)
          ? { ...unqueried, ...wrapped }
          : given;
    const { props, ...rest } = args;
    if (rest.prop !== undefined || typeof props !== "object" || props === null) return args;
    const entries = Object.entries(props as Record<string, unknown>);
    if (Array.isArray(props) || entries.length !== 1) return args;
    const [[prop, propValue]] = entries as [[string, unknown]];
    return { ...rest, prop, propValue };
  },
  // One component named on its own, where the operation takes a list.
  component_status: (args) => {
    const { id, name, component, names, ...rest } = args;
    // `names: ["Button", "Card"]` — the list under the word an agent has for it.
    if (rest.ids === undefined && Array.isArray(names)) return { ...rest, ids: names };
    const one = rest.ids ?? id ?? name ?? component ?? names;
    return typeof one === "string" ? { ...rest, ids: [one] } : args;
  },
  // A note's text under another word for it, and a title as its first line.
  add_note: (args) => {
    const { content, text, note, markdown, title, ...rest } = args;
    const said = [rest.body, content, text, markdown, note].find((v) => typeof v === "string");
    if (said === undefined) return args;
    const heading =
      typeof title === "string" && title.trim() !== "" ? `**${title.trim()}**\n\n` : "";
    return { ...rest, body: `${heading}${said}` };
  },
  // What a design is going for, under the word an agent has for it, and rules
  // written as sentences ("Don't round corners") or as two lists.
  set_design_language: (args) => {
    const { description, summary, overview, language, ...given } = args;
    // `rules: { do: [...], dont: [...] }` — the two lists, inside `rules` (Sonnet, Mantine handoff).
    const lists = ruleLists(given.rules);
    const { dos, donts, ...rest } = lists ? { ...given, rules: undefined, ...lists } : given;
    const said = [description, overview, summary, language].find((v) => typeof v === "string");
    const intent = rest.intent ?? said;
    const dont = /^\s*(don['’]?t|do not|never|avoid)\b/i;
    const fromLists =
      rest.rules === undefined && (Array.isArray(dos) || Array.isArray(donts))
        ? [
            ...(Array.isArray(dos) ? dos : []).map((text) => ({ kind: "do", text })),
            ...(Array.isArray(donts) ? donts : []).map((text) => ({ kind: "dont", text })),
          ]
        : rest.rules;
    const rules = Array.isArray(fromLists)
      ? fromLists.map((rule) =>
          typeof rule === "string"
            ? {
                kind: dont.test(rule) ? "dont" : "do",
                text: rule.replace(/^\s*(do|don['’]?t)\s*:\s*/i, ""),
              }
            : rule,
        )
      : fromLists;
    return {
      ...rest,
      ...(intent !== undefined ? { intent } : {}),
      ...(rules !== undefined ? { rules } : {}),
    };
  },
  // `{ screenId, boardId }` — the board the screen is on. A render takes the Look
  // of the board hosting the screen, so where that is the only one it adds nothing.
  screenshot: (args, frames) => {
    const { boardId, ...rest } = args;
    if (boardId === undefined) return args;
    const hosts = frames?.().filter((frame) => frame.screenId === rest.screenId) ?? [];
    return hosts.length > 0 && hosts.every((frame) => frame.boardId === boardId) ? rest : args;
  },
  // The live page as a top-level `url`, the way `screenshot` takes a screen.
  compare_to_url: (args) => {
    const { url, ...rest } = args;
    if (typeof url !== "string" || "source" in rest) return args;
    return { ...rest, source: { url } };
  },
};

export function normalizeArguments(
  operation: string,
  given: unknown,
  frames?: FrameIndex,
): unknown {
  // The façade's own envelope sent again inside `arguments`:
  // `{ operation: "preview_status", arguments: { operation: "preview_status", arguments: {} } }`.
  const args = unwrapEnvelope(operation, given);
  const rewrite = ARGUMENT_REWRITES[operation];
  if (!rewrite || typeof args !== "object" || args === null || Array.isArray(args)) return args;
  return rewrite(args as Record<string, unknown>, frames);
}

type CallParams = { name?: string; arguments?: Record<string, unknown> };

/**
 * Wraps the one place a call is answered, ahead of the SDK's own argument
 * check: what it refuses never reaches a handler that could have read it.
 */
function rewriteCalls(mcp: McpServer, rewrite: (params: CallParams) => CallParams): void {
  mcp.server.use("tools/call", (request, ctx, next) => {
    const params = request.params as CallParams | undefined;
    return next(params ? { ...request, params: rewrite(params) } : request, ctx);
  });
}

/**
 * Let tools listed beside the façade take its envelope: an agent that has only called
 * `read_velloo { operation, arguments }` sends `show_sketchbook { arguments: "{\"id\": …}" }`,
 * as an object or as text — every Sonnet run in the chat evals did.
 */
export function takeEnvelope(mcp: McpServer, tools: readonly string[]): void {
  rewriteCalls(mcp, (params) => {
    const given = params.arguments;
    if (!params.name || !tools.includes(params.name) || !given) return params;
    if (Object.keys(given).some((key) => key !== "arguments" && key !== "operation")) return params;
    const inner = asObject(given.arguments);
    return inner ? { ...params, arguments: { ...inner } } : params;
  });
}

/** The façade's own calls, read the same way: see {@link readEnvelope}. */
function takeFacadeCalls(mcp: McpServer): void {
  rewriteCalls(mcp, (params) => {
    const given = params.arguments;
    if (!given) return params;
    if (params.name === "read_velloo" || params.name === "call_velloo") {
      return { ...params, arguments: readEnvelope(given) };
    }
    if (params.name !== "run_velloo_plan") return params;
    const { arguments: nested, ...beside } = given;
    const inner = given.calls === undefined ? asObject(nested) : undefined;
    const plan = inner ? merged(beside, inner) : given;
    if (!plan) return params;
    const calls = typeof plan.calls === "string" ? parsed(plan.calls) : plan.calls;
    if (!Array.isArray(calls)) return params;
    const read = calls.map((call) => {
      const entry = asObject(call);
      return entry ? readEnvelope(entry) : call;
    });
    return { ...params, arguments: { ...plan, calls: read } };
  });
}

/**
 * One `{ operation, arguments }`, from the ways agents misplace it: the whole
 * envelope inside `arguments` (Sonnet 5.5, nine calls across the 0.11 evals),
 * `arguments` as JSON text, or an argument left beside it. An argument given
 * twice with different values stays for the schema to refuse.
 */
function readEnvelope(given: Record<string, unknown>): Record<string, unknown> {
  const { operation, arguments: sent, ...beside } = given;
  const inner = sent === undefined ? {} : asObject(sent);
  if (!inner) return given;
  if (operation === undefined) {
    const { operation: named, arguments: _inside, ...rest } = inner;
    const nested =
      typeof named === "string" &&
      Object.keys(rest).length === 0 &&
      Object.keys(beside).length === 0;
    return nested ? readEnvelope(inner) : given;
  }
  const keys = Object.keys(inner);
  if (
    keys.length === 2 &&
    inner.operation === operation &&
    "arguments" in inner &&
    Object.keys(beside).length === 0
  ) {
    return readEnvelope(inner);
  }
  const args = merged(beside, inner);
  return args ? { operation, arguments: args } : given;
}

/** Both sets of arguments as one, or undefined when they disagree on a value. */
function merged(
  beside: Record<string, unknown>,
  inner: Record<string, unknown>,
): Record<string, unknown> | undefined {
  const conflict = Object.entries(beside).some(
    ([key, value]) => Object.hasOwn(inner, key) && !isDeepStrictEqual(inner[key], value),
  );
  return conflict ? undefined : { ...beside, ...inner };
}

/** `value` as an object, reading JSON text; undefined for anything else. */
function asObject(value: unknown): Record<string, unknown> | undefined {
  const read = typeof value === "string" ? parsed(value) : value;
  return typeof read === "object" && read !== null && !Array.isArray(read)
    ? (read as Record<string, unknown>)
    : undefined;
}

function parsed(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function unwrapEnvelope(operation: string, args: unknown): unknown {
  if (typeof args !== "object" || args === null || Array.isArray(args)) return args;
  const { operation: named, arguments: inner, ...rest } = args as Record<string, unknown>;
  return named === operation && Object.keys(rest).length === 0 && inner !== undefined
    ? inner
    : args;
}
