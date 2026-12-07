import { Import, Plus, SwatchBook, WandSparkles } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useCanvas } from "../../store.ts";
import { toastError } from "../../toast.ts";
import { EmptyState } from "../EmptyState.tsx";
import { useHasApp } from "../Sketchbook/PagePicker.tsx";
import { SketchbookStartMenu } from "../Sketchbook/SketchbookStartMenu.tsx";
import { themeLabel } from "../theme-label.ts";
import { Button } from "../ui/button.tsx";
import { AddScreenDialog } from "./AddScreenDialog.tsx";
import { designInLook, type ScreenStart } from "./ways.ts";

/**
 * A board with no frames yet: the ways its first screen can start. A board on
 * a Look leads with the next step — an agent designing a first screen in it,
 * in the conversation of the sketchbook the Look came from while that runs.
 */
export function EmptyBoard({ board }: { board: { id: string; name: string } }) {
  const hasApp = useHasApp();
  const [start, setStart] = useState<ScreenStart | null>(null);
  // Asked once, the agent is on it: the board fills as it works, so the step
  // stays spent until the session it went to stops working with the board still
  // empty (interrupted, failed, or it answered without designing), when it is
  // offered again.
  const [asked, setAsked] = useState<"no" | "asking" | "yes">("no");
  const [askedOf, setAskedOf] = useState<string | null>(null);
  const askedBusy = useCanvas((s) => {
    const state = askedOf ? s.agentSessions.find((a) => a.id === askedOf)?.state : undefined;
    return state === "running" || state === "awaiting-approval";
  });
  const sawBusy = useRef(false);
  useEffect(() => {
    if (asked !== "yes") return;
    if (askedBusy) sawBusy.current = true;
    else if (sawBusy.current) {
      sawBusy.current = false;
      setAsked("no");
    }
  }, [asked, askedBusy]);
  const theme = useCanvas((s) => s.boards[board.id]?.theme);
  const looks = useCanvas((s) => s.looks);
  const look = theme && theme !== "default" ? looks?.find((l) => l.name === theme) : undefined;
  const origin = look?.look?.origin?.sketchbook;
  // The sketchbook's own session already at work (asked before a reload, or
  // from the Agent tab): asking again would set it the same job twice.
  const agentBusy = useCanvas((s) => {
    const session = origin ? s.sketchbooks?.find((b) => b.id === origin)?.agentSession : null;
    const state = session ? s.agentSessions.find((a) => a.id === session)?.state : undefined;
    return state === "running" || state === "awaiting-approval";
  });
  useEffect(() => {
    if (origin && useCanvas.getState().sketchbooks === null) {
      void useCanvas
        .getState()
        .loadSketchbooks()
        .catch(() => {});
    }
  }, [origin]);
  useEffect(() => {
    if (theme && theme !== "default" && useCanvas.getState().looks === null) {
      void useCanvas
        .getState()
        .refreshLooks()
        .catch(() => {});
    }
  }, [theme]);
  const ask = () => {
    if (!theme || asked !== "no" || agentBusy) return;
    setAsked("asking");
    void designInLook(board.id, theme, "", origin)
      // With no session open the ask waits in the agent picker: not sent until one is picked.
      .then(() => {
        const s = useCanvas.getState();
        setAskedOf(s.agentActiveSessionId);
        setAsked(s.sketchbookAsk === null ? "yes" : "no");
      })
      .catch((err) => {
        setAsked("no");
        toastError(err, "Could not ask the agent");
      });
  };
  const named = theme ? themeLabel(theme) : "";
  return (
    <>
      <EmptyState
        title={`Board "${board.name}" is empty`}
        hint={
          look
            ? `It is on the “${named}” look. Your agent can design a first screen in it, from its tokens and images, or start one yourself.`
            : hasApp
              ? "Start a screen blank, from one of your looks or a page of your app, or explore directions in a sketchbook first. Your agent can also design here whenever you ask."
              : "Start a screen blank or from one of your looks, or explore directions in a sketchbook first. Your agent can also design here whenever you ask."
        }
        action={
          <div className="flex flex-wrap justify-center gap-2" data-empty-board-starts>
            {look ? (
              <Button
                onClick={ask}
                disabled={asked !== "no" || agentBusy}
                data-design-in-look={look.name}
              >
                <WandSparkles />
                {asked === "yes" || agentBusy
                  ? "Your agent is designing it…"
                  : `Design a first screen in ${named}`}
              </Button>
            ) : null}
            <Button variant="outline" onClick={() => setStart("blank")}>
              <Plus />
              Blank
            </Button>
            <Button variant="outline" onClick={() => setStart("look")}>
              <SwatchBook />
              From a theme look
            </Button>
            {hasApp ? (
              <Button variant="outline" onClick={() => setStart("port")}>
                <Import />
                Port from app
              </Button>
            ) : null}
            <SketchbookStartMenu size="default" label="Design with a sketchbook" />
          </div>
        }
      />
      <AddScreenDialog
        boardId={start ? board.id : null}
        start={start ?? "blank"}
        onClose={() => setStart(null)}
      />
    </>
  );
}
