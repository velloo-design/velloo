import type { AgentContextCard, AgentSessionSummary } from "@velloo/protocol/agent";
import { RefreshCw } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  boardCards,
  cardStaleness,
  languageCard,
  selectionCard,
  sketchbookCard,
  viewCard,
} from "../../agent-context.ts";
import { MODEL_PICKERS, usePreparedAgents } from "../../agent-prepare.ts";
import { agent } from "../../api/agent.ts";
import { arrivalTitle, handArrivalsToAgent } from "../../comment-arrivals.ts";
import { answersText, openQuestions } from "../../store/agent.ts";
import { useCanvas } from "../../store.ts";
import { pushToast } from "../../toast.ts";
import { SketchbookLink, SketchbookNudge } from "../Sketchbook/SketchbookNudge.tsx";
import { Alert, AlertDescription, AlertTitle } from "../ui/alert.tsx";
import { Button } from "../ui/button.tsx";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "../ui/empty.tsx";
import { ArrivalNotice } from "./arrival-notice.tsx";
import { AgentComposer } from "./composer.tsx";
import { McpPanel, ModelPanel, type VellooCommand } from "./controls.tsx";
import {
  ApprovalCard,
  type CanvasTarget,
  type SentCommentState,
  TurnView,
  targetOfCard,
} from "./conversation.tsx";
import { ProviderLogo } from "./provider-logo.tsx";
import { QuestionCard } from "./question-card.tsx";
import { AgentStart, isLive, SessionHeader } from "./session.tsx";

/** Within this many pixels of the bottom, new output keeps the transcript scrolled to it. */
const STICK_PX = 48;

/** What a screen reader hears when a session changes state — the transcript itself streams too fast to read aloud. */
function announcement(session: AgentSessionSummary, label: string): string {
  switch (session.state) {
    case "running":
      return `${label} is working.`;
    case "awaiting-approval":
      return `${label} is waiting for your approval.`;
    case "idle":
      return `${label} is ready.`;
    case "failed":
      return `${label} stopped unexpectedly.`;
    case "exited":
      return `${label} stopped.`;
    default:
      return "";
  }
}

/**
 * The Agent tab: the person's own CLI agent beside the design. Wires the
 * store to the presentational pieces in this folder, which know nothing of
 * where a session runs.
 */
const loadHistory = (provider: string) => agent.history(provider).then((r) => r.sessions);

export function AgentPanel() {
  const providers = useCanvas((s) => s.agentProviders);
  const sessions = useCanvas((s) => s.agentSessions);
  const activeId = useCanvas((s) => s.agentActiveSessionId);
  const transcripts = useCanvas((s) => s.agentTranscripts);
  const draft = useCanvas((s) => s.agentDraft);
  const mismatch = useCanvas((s) => s.agentProtocolMismatch);
  const loadError = useCanvas((s) => s.agentLoadError);
  const commentThreads = useCanvas((s) => s.agentCommentThreads);
  const boards = useCanvas((s) => s.boards);
  const screens = useCanvas((s) => s.screens);
  const currentBoardId = useCanvas((s) => s.currentBoardId);
  const selection = useCanvas((s) => s.selection);
  const notes = useCanvas((s) => s.notes);
  const arrivals = useCanvas((s) => s.commentArrivals);
  // On the design-language stage there is no board on screen to point into.
  const languageTheme = useCanvas((s) => (s.view === "language" ? s.languageTheme : null));
  // Nor on the sketchbook, which names its step instead.
  const sketchbookStep = useCanvas((s) =>
    s.view === "sketchbook" && s.sketchbookId
      ? (s.sketchbookStep ?? s.sketchbook?.sketchbook.stage ?? "brief")
      : null,
  );
  const sketchbookId = useCanvas((s) => s.sketchbookId);
  const actions = useCanvas.getState;
  const [starting, setStarting] = useState<string | null>(null);
  const prepare = usePreparedAgents();
  // The way into the sketchbook has nowhere to lead while it is open.
  const onSketchbook = useCanvas((s) => s.view === "sketchbook");
  const preparing = useCanvas((s) => s.agentPreparing);
  // A session started only to read an agent's models isn't one of the person's yet.
  const listed = useMemo(
    () => sessions.filter((s) => !preparing.includes(s.id)),
    [sessions, preparing],
  );
  /** The Velloo panel `/model` or `/mcp` opened over the prompt box. */
  const [control, setControl] = useState<VellooCommand | null>(null);
  /** The session whose first message was just sent here, so its composer moves down at once. */
  const [sentIn, setSentIn] = useState<string | null>(null);
  const loadMcp = useCallback(() => useCanvas.getState().loadAgentMcpServers(), []);

  useEffect(() => {
    if (useCanvas.getState().agentProviders === null) void useCanvas.getState().loadAgent();
  }, []);

  const session = sessions.find((s) => s.id === activeId);
  const transcript = activeId ? transcripts[activeId] : undefined;
  const questionsClosed = useCanvas((s) => s.agentQuestionsClosed);
  // Asked without stopping: the agent works on, and the answers are the next message.
  const askedLive = session ? isLive(session) : false;
  const asked = useMemo(
    () => (askedLive ? openQuestions(transcript, questionsClosed) : null),
    [askedLive, transcript, questionsClosed],
  );
  const provider = providers?.find((p) => p.id === session?.provider);
  const label = provider?.label ?? session?.provider ?? "Agent";
  const controls = transcript?.controls;

  // A panel belongs to the session it was opened in.
  // biome-ignore lint/correctness/useExhaustiveDependencies: closing on a switch is the point.
  useEffect(() => setControl(null), [activeId]);

  // Comment cards — drafted or sent — say whether their thread is still open.
  const commentIds = useMemo(() => {
    const cards = [
      ...draft.context,
      ...(transcript?.turns.flatMap((t) =>
        t.items.flatMap((i) => (i.kind === "user" ? (i.context ?? []) : [])),
      ) ?? []),
    ];
    return [...new Set(cards.filter((c) => c.kind === "comment").map((c) => c.ref.threadId ?? ""))]
      .filter(Boolean)
      .sort()
      .join(",");
  }, [draft.context, transcript?.turns]);
  useEffect(() => {
    if (commentIds) void useCanvas.getState().refreshAgentCommentThreads(commentIds.split(","));
  }, [commentIds]);

  const where = useMemo(
    () => ({
      board:
        currentBoardId && languageTheme === null && sketchbookStep === null
          ? boards[currentBoardId]
          : undefined,
      screens,
      selection,
      notes,
    }),
    [boards, screens, selection, currentBoardId, notes, languageTheme, sketchbookStep],
  );
  const selected = useMemo(() => selectionCard(where), [where]);
  const attachable = useMemo(() => boardCards(where), [where]);

  const view = useMemo(
    () =>
      sketchbookStep !== null
        ? sketchbookCard(sketchbookStep, sketchbookId ?? undefined)
        : languageTheme === null
          ? viewCard(where)
          : languageCard(languageTheme),
    [where, languageTheme, sketchbookStep, sketchbookId],
  );

  const staleness = useCallback(
    (card: AgentContextCard) => cardStaleness(card, { boards, screens, threads: commentThreads }),
    [boards, screens, commentThreads],
  );

  const cwd = session?.environment?.cwd;
  const callbacks = useMemo(
    () => ({
      cwd,
      onReveal: (target: CanvasTarget) => {
        const s = useCanvas.getState();
        if (target.screenId) {
          void s.locateNode(target.screenId, target.path ?? "", {
            preserveTab: true,
            ...(target.frameId ? { frameId: target.frameId } : {}),
            ...(target.boardId ? { hostBoards: [target.boardId] } : {}),
          });
        } else if (target.boardId) void s.selectBoard(target.boardId);
      },
      onResolveComment: async (threadId: string) => {
        await useCanvas.getState().setCommentResolved(threadId, true);
        await useCanvas.getState().refreshAgentCommentThreads([threadId]);
      },
      commentState: (threadId: string): SentCommentState | undefined => {
        if (!(threadId in commentThreads)) return undefined;
        const thread = commentThreads[threadId];
        return !thread ? "gone" : thread.status === "resolved" ? "resolved" : "open";
      },
    }),
    [commentThreads, cwd],
  );

  // Follow new output while the reader is at the bottom; leave them be when
  // they've scrolled up to read something.
  const scroller = useRef<HTMLDivElement>(null);
  const stuck = useRef(true);
  const shownSession = useRef(activeId);
  // Every render, not on chosen deps: streamed text grows the transcript
  // without changing any one value worth listing.
  useEffect(() => {
    const el = scroller.current;
    if (shownSession.current !== activeId) {
      shownSession.current = activeId;
      stuck.current = true;
    }
    if (el && stuck.current) el.scrollTop = el.scrollHeight;
  });

  const notices =
    arrivals.length > 0 ? (
      <section
        className="flex flex-col gap-2 border-b border-border px-3 py-2"
        aria-label="New comments"
      >
        {arrivals.map((arrival) => (
          <ArrivalNotice
            key={arrival.boardId}
            title={arrivalTitle(arrival)}
            onAdd={() => void handArrivalsToAgent([arrival])}
            onDismiss={() => void actions().acknowledgeCommentArrivals(arrival.messageIds)}
          />
        ))}
      </section>
    ) : null;

  if (mismatch) {
    return (
      <div className="p-3">
        <Alert>
          <AlertTitle className="text-xs">Velloo was updated</AlertTitle>
          <AlertDescription className="flex flex-col items-start gap-1.5 text-[11px]">
            <span>Reload the canvas to keep following the agent.</span>
            <Button variant="outline" size="xs" onClick={() => window.location.reload()}>
              <RefreshCw size={12} aria-hidden />
              Reload
            </Button>
          </AlertDescription>
        </Alert>
      </div>
    );
  }

  if (!session) {
    const waiting = draft.context.length;
    return (
      <>
        {notices}
        {waiting > 0 ? (
          <p className="border-b border-border px-3 py-2 text-[11px] text-muted-foreground">
            {waiting} {waiting === 1 ? "card is" : "cards are"} waiting in the composer — start a
            session to send {waiting === 1 ? "it" : "them"}.
          </p>
        ) : null}
        <AgentStart
          providers={providers}
          loadError={loadError}
          onRetry={() => void actions().loadAgent()}
          // A session that never got going (not signed in, say) isn't "used".
          preferred={listed.find((s) => s.state !== "failed")?.provider}
          recent={listed}
          starting={starting}
          onStart={async (id) => {
            setStarting(id);
            await actions().launchAgent(prepare.launch(id));
            setStarting(null);
          }}
          models={{
            pickers: MODEL_PICKERS,
            prepared: prepare.prepared,
            onRead: (id) => void prepare.read(id),
            onPick: prepare.pick,
          }}
          more={
            onSketchbook ? null : (
              <section className="flex flex-col gap-1" aria-label="Start from a sketchbook">
                <h3 className="px-1 text-[11px] font-medium text-muted-foreground">
                  Or start from a sketchbook
                </h3>
                <SketchbookNudge />
              </section>
            )
          }
          onCheckAgain={() => void actions().refreshAgentProviders()}
          onOpen={(id) => void actions().selectAgentSession(id)}
          onReopen={(id) => actions().reopenAgentSession(id)}
          onStopSession={(id) => actions().stopAgentSession(id)}
          onRemove={(id, fromAgent) => void actions().removeAgentSession(id, fromAgent)}
          loadHistory={loadHistory}
          onResume={async (id, providerSessionId) => {
            setStarting(id);
            await actions().startAgentSession(id, providerSessionId);
            setStarting(null);
          }}
        />
      </>
    );
  }

  const live = isLive(session);
  const modelLabel =
    controls?.models.find((m) => m.id === controls.model)?.label ?? session.environment?.model;
  const running = session.state === "running" || session.state === "awaiting-approval";
  const followUp = provider?.capabilities.followUp ?? "none";
  const runningTurn = running
    ? transcript?.turns.findLast((t) => t.status === "running")
    : undefined;
  // A session with nothing said yet asks in the middle of the pane; the first
  // message sends the composer down to where the conversation will run. One
  // whose history is still loading isn't known to be empty.
  const fresh =
    live && transcript !== undefined && transcript.turns.length === 0 && sentIn !== session.id;

  return (
    <div className="flex min-h-0 flex-1 flex-col" data-agent-panel>
      <SessionHeader
        session={session}
        sessions={sessions}
        provider={provider}
        runningSince={runningTurn?.startedAt}
        onSwitch={(id) => void actions().selectAgentSession(id)}
        onNew={() => void actions().selectAgentSession(null)}
        model={
          live && modelLabel
            ? { label: modelLabel, id: controls?.model, options: controls?.models ?? [] }
            : undefined
        }
        onModel={(model) => void actions().setAgentModel(model)}
        onRename={(title) => void actions().renameAgentSession(session.id, title)}
        onCopyResume={() => {
          const command = session.terminalCommand?.join(" ") ?? "";
          const cwd = session.environment?.cwd;
          const line = cwd ? `cd ${JSON.stringify(cwd)} && ${command}` : command;
          void navigator.clipboard?.writeText(line).then(
            () =>
              pushToast({
                kind: "success",
                message: "Copied — paste it in a terminal to continue there.",
              }),
            () => pushToast({ kind: "error", message: "Couldn't copy the command." }),
          );
        }}
        onStop={() => void actions().stopAgentSession(session.id)}
        onReopen={() => void actions().reopenAgentSession(session.id)}
        onRemove={(fromAgent) => void actions().removeAgentSession(session.id, fromAgent)}
      />
      {notices}
      <SketchbookLink sessionId={session.id} />
      <p className="sr-only" aria-live="polite">
        {announcement(session, label)}
      </p>
      <div
        ref={scroller}
        className="scroll-stable min-h-0 flex-1 overflow-y-auto"
        onScroll={(e) => {
          const el = e.currentTarget;
          stuck.current = el.scrollHeight - el.scrollTop - el.clientHeight < STICK_PX;
        }}
      >
        <div
          className={`flex flex-col gap-4 px-3 py-4 ${fresh ? "min-h-full justify-end" : ""}`}
          role="log"
          aria-live="off"
          aria-label={`Conversation with ${label}`}
        >
          {transcript && transcript.turnsDropped > 0 ? (
            <p className="text-center text-[11px] text-muted-foreground">
              {transcript.turnsDropped} earlier {transcript.turnsDropped === 1 ? "turn" : "turns"}{" "}
              not shown
            </p>
          ) : null}
          {transcript?.turns.length ? (
            transcript.turns.map((turn) => (
              <TurnView
                key={turn.id}
                turn={turn}
                provider={session.provider}
                providerLabel={label}
                waiting={turn.status === "running" && (transcript.approvals.length ?? 0) > 0}
                callbacks={callbacks}
              />
            ))
          ) : fresh ? (
            <Empty
              className="flex-none p-0 animate-in fade-in-0 motion-reduce:animate-none"
              data-agent-welcome
            >
              <EmptyHeader>
                <EmptyMedia>
                  <ProviderLogo provider={session.provider} size={36} />
                </EmptyMedia>
                <EmptyTitle className="text-xl">{label}</EmptyTitle>
                <EmptyDescription className="text-xs">
                  {session.state === "starting"
                    ? `Starting ${label}…`
                    : "Works on this design with you. Attach anything from the canvas to point at it."}
                </EmptyDescription>
              </EmptyHeader>
            </Empty>
          ) : null}
        </div>
      </div>
      {transcript?.approvals.length || asked ? (
        <section
          // Shrinks with the pane, so the column never overflows it: an
          // overflowing pane gets scrolled whole when anything takes focus.
          // The top padding keeps the cards' outer ring inside the scroll box.
          className="flex max-h-[60%] min-h-0 flex-col gap-2 overflow-y-auto px-3 pt-1 pb-3"
          aria-label="Waiting for your approval"
        >
          {asked ? (
            <QuestionCard
              key={asked.itemId}
              id={asked.itemId}
              questions={asked.questions}
              providerLabel={label}
              onAnswer={(answers) =>
                actions().answerAgentQuestions(asked.itemId, answersText(asked.questions, answers))
              }
              onSkip={() => actions().skipAgentQuestions(asked.itemId)}
            />
          ) : null}
          {transcript?.approvals.map((request) => (
            <ApprovalCard
              key={request.id}
              request={request}
              providerLabel={label}
              onAnswer={(decision, answers) =>
                void actions().answerAgentApproval(request.id, decision, answers)
              }
            />
          ))}
        </section>
      ) : null}
      {live && control === "model" && controls?.models.length ? (
        <div className="px-3 pt-2">
          <ModelPanel
            controls={controls}
            providerLabel={label}
            onPick={(model) => actions().setAgentModel(model)}
            onClose={() => setControl(null)}
          />
        </div>
      ) : null}
      {live && control === "mcp" && controls?.mcp ? (
        <div className="px-3 pt-2">
          <McpPanel
            providerLabel={label}
            actions={controls.mcp.actions}
            load={loadMcp}
            act={(server, action) => actions().agentMcpAction(server, action)}
            onClose={() => setControl(null)}
          />
        </div>
      ) : null}
      {live ? (
        <AgentComposer
          controls={controls}
          modeFallback={session.environment?.sandbox}
          onMode={(mode) => void actions().setAgentMode(mode)}
          modelLabel={modelLabel}
          onControl={setControl}
          text={draft.text}
          cards={draft.context}
          selection={selected}
          attachable={attachable}
          staleness={staleness}
          providerLabel={label}
          running={running}
          followUp={followUp}
          queued={transcript?.queued ?? []}
          disabled={session.state === "starting"}
          centered={fresh}
          onText={(text) => actions().setAgentDraftText(text)}
          onSend={() => {
            stuck.current = true;
            setSentIn(session.id);
            void actions()
              .sendAgentPrompt(view)
              .then((sent) => {
                if (!sent) setSentIn((was) => (was === session.id ? null : was));
              });
          }}
          onStop={() => void actions().interruptAgent()}
          onAttach={(card) => actions().addAgentContext([card])}
          onRemove={(card) => actions().removeAgentContext(card)}
          onClearComments={() => actions().clearAgentComments()}
          onDequeue={(id) => void actions().dequeueAgentPrompt(id)}
          onReveal={(card) => callbacks.onReveal(targetOfCard(card))}
          view={view}
        />
      ) : (
        <div className="flex flex-col gap-2 border-t border-border p-3 text-xs text-muted-foreground">
          <span>
            {session.resumable
              ? `${label} isn't running. Reopen the session to continue it, or start a new one.`
              : "This session has ended. Start a new one to keep going."}
          </span>
          <div className="flex gap-1.5">
            {session.resumable ? (
              <Button size="xs" onClick={() => void actions().reopenAgentSession(session.id)}>
                Reopen
              </Button>
            ) : null}
            <Button
              size="xs"
              variant="outline"
              onClick={() => void actions().selectAgentSession(null)}
            >
              New session
            </Button>
          </div>
        </div>
      )}
      {live ? (
        // Below the composer, as tall as the conversation above while there is
        // none, which centres it; it shrinks away when the first message goes.
        <div
          className={`flex min-h-0 basis-0 flex-col items-center overflow-y-auto px-3 transition-[flex-grow] duration-300 ease-out motion-reduce:transition-none ${fresh ? "grow" : "grow-0"}`}
          aria-hidden={!fresh}
          data-agent-below-composer
        >
          {fresh && session.state !== "starting" ? <SketchbookNudge collapsed /> : null}
        </div>
      ) : null}
    </div>
  );
}
