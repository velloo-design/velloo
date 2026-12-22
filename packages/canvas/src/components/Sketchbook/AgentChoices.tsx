import { Copy } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { MODEL_PICKERS, usePreparedAgents } from "../../agent-prepare.ts";
import { type AgentLaunch, liveAgentSession } from "../../store/agent.ts";
import { useCanvas } from "../../store.ts";
import { pushToast, toastError } from "../../toast.ts";
import { ModelChoice } from "../Agent/model-choice.tsx";
import { ProviderLogo } from "../Agent/provider-logo.tsx";
import { Button } from "../ui/button.tsx";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "../ui/dialog.tsx";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "../ui/item.tsx";
import { SketchbookChatDialog } from "./SketchbookChatDialog.tsx";

/**
 * An agent outside the canvas gets no sketchbook card with the message, so
 * the copied prompt says where to start.
 */
const ELSEWHERE =
  "Call get_sketchbook on the velloo MCP server first: its `next` says what to do, and velloo://guide/sketchbook is the whole flow.";

/**
 * Which agent runs the sketchbook: one click starts it in the Agent tab.
 * The session already open comes first, when there is one. Claude Code and
 * Codex offer their model, quietly: reading it means starting the agent, so
 * that happens only when asked, and the session it starts is the one used.
 * With no agent on this computer, the prompt is offered to copy into one
 * elsewhere; the canvas follows as soon as that agent writes.
 */
export function AgentChoices({
  prompt,
  onPick,
  blocked,
  elsewhere,
}: {
  prompt: string;
  /** Null is the session already open. */
  onPick: (start: AgentLaunch | null) => Promise<void>;
  /** What is still to fill in before an agent can start, said in place of starting one. */
  blocked?: string | null | undefined;
  /** For work that isn't a sketchbook's: what the copied prompt adds, and what happens once pasted. */
  elsewhere?: { suffix: string; then: string } | undefined;
}) {
  const providers = useCanvas((s) => s.agentProviders);
  const sessions = useCanvas((s) => s.agentSessions);
  const activeId = useCanvas((s) => s.agentActiveSessionId);
  const live = liveAgentSession({ agentSessions: sessions, agentActiveSessionId: activeId });
  const liveSession = sessions.find((s) => s.id === live);
  const { prepared, read, pick, launch } = usePreparedAgents();

  useEffect(() => {
    if (useCanvas.getState().agentProviders === null) void useCanvas.getState().loadAgent();
  }, []);

  // One pick starts one sketchbook and one agent: a double-click must not start two.
  const starting = useRef(false);
  const [busy, setBusy] = useState(false);
  const go = (start: () => AgentLaunch | null) => {
    if (starting.current) return;
    starting.current = true;
    setBusy(true);
    void (async () => {
      try {
        await onPick(start());
      } catch (err) {
        toastError(err, "Could not start the agent");
      } finally {
        starting.current = false;
        setBusy(false);
      }
    })();
  };

  const ready = (providers ?? []).filter((p) => p.status === "ready");
  const off = busy || Boolean(blocked);
  const label = (id: string) => providers?.find((p) => p.id === id)?.label ?? id;

  if (providers !== null && ready.length === 0 && !liveSession) {
    return (
      <div className="flex flex-col gap-2 rounded-lg border bg-muted/40 p-3 text-sm">
        <p>
          No coding agent is installed on this computer. Paste the prompt into the agent you use;{" "}
          {elsewhere?.then ?? "this page moves on as soon as it writes the brief."}
        </p>
        <Button
          size="sm"
          variant="outline"
          className="self-start"
          onClick={() =>
            void navigator.clipboard
              .writeText(`${prompt} ${elsewhere?.suffix ?? ELSEWHERE}`)
              .then(() => pushToast({ kind: "success", message: "Prompt copied." }))
              .catch(() => pushToast({ kind: "info", message: "Copy failed." }))
          }
        >
          <Copy />
          Copy the prompt
        </Button>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-1.5" data-sketchbook-agents>
      {blocked ? (
        <p className="text-xs text-muted-foreground" data-sketchbook-blocked>
          {blocked}
        </p>
      ) : null}
      {liveSession ? (
        <Item
          asChild
          variant="outline"
          size="sm"
          className="cursor-pointer hover:bg-muted/50 disabled:cursor-not-allowed disabled:opacity-50"
        >
          <button type="button" disabled={off} onClick={() => go(() => null)}>
            <ItemMedia>
              <ProviderLogo provider={liveSession.provider} size={18} />
            </ItemMedia>
            <ItemContent className="text-left">
              <ItemTitle>{label(liveSession.provider)}, in the open session</ItemTitle>
              <ItemDescription>Carries on the conversation you have going.</ItemDescription>
            </ItemContent>
          </button>
        </Item>
      ) : null}
      {ready.map((p) => {
        const prep = prepared[p.id];
        return (
          <Item key={p.id} variant="outline" size="sm" className="hover:bg-muted/50">
            <button
              type="button"
              className="flex min-w-0 flex-1 cursor-pointer items-center gap-3 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50"
              disabled={off || prep?.state === "loading"}
              onClick={() => go(() => launch(p.id))}
              data-agent-choice={p.id}
            >
              <ItemMedia>
                <ProviderLogo provider={p.id} size={18} />
              </ItemMedia>
              <ItemContent>
                <ItemTitle>{liveSession ? `A new ${p.label} session` : p.label}</ItemTitle>
                {p.account ? <ItemDescription>{p.account}</ItemDescription> : null}
              </ItemContent>
            </button>
            {MODEL_PICKERS.has(p.id) ? (
              <ItemActions>
                <ModelChoice
                  label={p.label}
                  state={prep}
                  onRead={() => void read(p.id)}
                  onPick={(model) => pick(p.id, model)}
                />
              </ItemActions>
            ) : null}
          </Item>
        );
      })}
      {providers === null ? (
        <p className="text-xs text-muted-foreground">Looking for agents on this computer…</p>
      ) : null}
    </div>
  );
}

/** Asked when the sketchbook needs an agent and none is open in the Agent tab. */
export function AgentPickerDialog() {
  const prompt = useCanvas((s) => s.sketchbookAsk);
  const cancel = useCanvas((s) => s.cancelSketchbookAsk);
  const run = useCanvas((s) => s.runSketchbookAgent);
  const finish = useCanvas((s) => s.finishSketchbookAsk);
  const cards = useCanvas((s) => s.sketchbookAskCards);
  const handoff = useCanvas((s) => s.sketchbookChatHandoff);
  const pick = async (start: AgentLaunch | null) => {
    if (prompt) await run(start, prompt);
  };
  if (prompt && handoff) {
    return (
      <SketchbookChatDialog
        key={handoff.prompt}
        prompt={handoff.prompt}
        unconfirmed={handoff.unconfirmed}
        waiting={handoff.waiting !== null}
        cancel={cancel}
        finish={finish}
        agentChoices={<AgentChoices prompt={prompt} onPick={pick} />}
      />
    );
  }
  return (
    <Dialog open={prompt !== null} onOpenChange={(open) => (open ? null : cancel())}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Which agent should do this?</DialogTitle>
          <DialogDescription>
            It starts in the Agent tab, beside the {cards ? "board" : "sketchbook"}.
          </DialogDescription>
        </DialogHeader>
        {prompt ? <AgentChoices prompt={prompt} onPick={pick} /> : null}
      </DialogContent>
    </Dialog>
  );
}
