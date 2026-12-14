import {
  type FreePlan,
  guestsAllowed,
  protectedSharesAllowed,
  storageSize,
  teamOnlyAllowed,
} from "@velloo/protocol";
import type { CommentThreadView } from "@velloo/schema";
import { Share2 } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { preflightBoards, type ScreenRenderFailure } from "../api/preflight.ts";
import {
  comments,
  type PublishRequest,
  type PublishState,
  type PublishTargets,
  publish,
} from "../api.ts";
import { useCanvas } from "../store.ts";
import { toastError } from "../toast.ts";
import { commentsElsewhere, MigrateComments } from "./Publish/MigrateComments.tsx";
import { PublishForm, type PublishVisibility } from "./Publish/PublishForm.tsx";
import { PublishDone, PublishFailed, PublishRunning } from "./Publish/PublishOutcome.tsx";
import { canvasLatestMatchingSlot } from "./Publish/slot-matching.ts";
import { RenderFailureDialog } from "./RenderFailureDialog.tsx";
import { billingUrl } from "./SettingsMenu.tsx";
import { Button } from "./ui/button.tsx";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "./ui/dialog.tsx";

/**
 * Publish boards to velloo-cloud as a share link.
 *
 * The work runs in the daemon (Tailwind, a screenshot pass, an upload), so this
 * starts a run and then polls it — the dialog can be closed and reopened
 * mid-publish without losing it. Everything a board carries into the cloud is
 * decided here: which boards, the link title, whether it's world-readable, and
 * — when the account's organization has more than one team — which team owns it.
 *
 * There is no workspace choice to make: an account belongs to at most one
 * organization (the cloud enforces that with a unique index on membership) and
 * publishing outside it is refused, so the only open question is the team.
 *
 * A board-menu publish ticks its board but still stops here: the access and
 * destination must never be inferred merely because the menu was a shortcut.
 */

/** Progress polling: fast enough that per-screenshot counters actually animate. */
const POLL_MS = 700;

/** What a free account has room for, in the amounts this cloud states. */
function freeAmounts(plan: FreePlan | undefined): string {
  const { shareLinks, storageBytes } = plan ?? {};
  const links = shareLinks
    ? `${shareLinks} live share ${shareLinks === 1 ? "link" : "links"}`
    : "live share links";
  return storageBytes ? `${links} and ${storageSize(storageBytes)} of storage` : links;
}

export function PublishDialog() {
  const open = useCanvas((s) => s.publishOpen);
  const setOpen = useCanvas((s) => s.setPublishOpen);
  const signInToPublish = useCanvas((s) => s.signInToPublish);
  const openPublishedBoards = useCanvas((s) => s.setPublishedBoardsOpen);
  const openGuests = useCanvas((s) => s.openGuests);
  const settlePublish = useCanvas((s) => s.settlePublish);
  const design = useCanvas((s) => s.design);
  const scope = useCanvas((s) => s.publishScope);
  const request = useCanvas((s) => s.publishRequest);
  const freePlan = useCanvas((s) => s.authStatus?.freePlan);
  /**
   * A free plan publishes public links only. The form says so — visibility
   * read-only, the protected modes offered as an upgrade — rather than letting
   * the choice fail after the upload.
   */
  const protectedShares = useCanvas((s) => protectedSharesAllowed(s.authStatus?.account?.tier));
  const teamOnlyPlan = useCanvas((s) => teamOnlyAllowed(s.authStatus?.account?.tier));
  const guestsPlan = useCanvas((s) => guestsAllowed(s.authStatus?.account?.tier));
  /**
   * The cloud's own billing page (local, dev or prod) — which plan unlocks
   * what, and what it costs, is that page's job to say. Null when the cloud
   * advertised no app URL we can trust, and the upsells then drop the link
   * rather than sending anyone somewhere invented.
   */
  const upgradeUrl = useCanvas((s) => billingUrl(s.authStatus?.appUrl));

  const [targets, setTargets] = useState<PublishTargets | null>(null);
  const [run, setRun] = useState<PublishState>({ state: "idle" });
  const [title, setTitle] = useState("");
  const [ticked, setTicked] = useState<string[]>([]);
  /** Null until it is chosen here: an existing link then keeps its own. */
  const [visibility, setVisibility] = useState<PublishVisibility | null>(null);
  /** Never persisted anywhere: typed here, sent once, forgotten on close. */
  const [password, setPassword] = useState("");
  /** Null until the teams load, and stays null when there's nothing to choose. */
  const [teamId, setTeamId] = useState<string | null>(null);
  const [destinationSlug, setDestinationSlug] = useState("new");
  const [destinationTouched, setDestinationTouched] = useState(false);
  const [publicComments, setPublicComments] = useState(false);
  /** An existing link keeps its own setting unless this was flipped here. */
  const [publicCommentsTouched, setPublicCommentsTouched] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failures, setFailures] = useState<ScreenRenderFailure[] | null>(null);
  /** Open cloud threads on the chosen boards, wherever they live. */
  const [cloudThreads, setCloudThreads] = useState<CommentThreadView[]>([]);
  /** The links whose comments were asked to come along. */
  const [bring, setBring] = useState<string[]>([]);

  const boards = design?.boards ?? [];
  // Only what the form lists: a board archived or deleted since an agent asked
  // for it would otherwise go out ticked where nobody can see it.
  const boardIds = useMemo(
    () => ticked.filter((id) => design?.boards.some((board) => board.id === id)),
    [ticked, design?.boards],
  );

  const startRun = useCallback(async (request: PublishRequest) => {
    setBusy(true);
    try {
      setRun(await publish.start(request));
    } catch (err) {
      toastError(err, "Could not start publishing");
    } finally {
      setBusy(false);
    }
  }, []);

  // Fresh form on open, and adopt whatever the daemon is already doing — a
  // publish started before the dialog was closed is still running.
  // biome-ignore lint/correctness/useExhaustiveDependencies: a newer request starts the form over
  useEffect(() => {
    if (!open) return;
    // An agent's request is read once, as it opens: its later states (the run it
    // led to) must not wipe what the person has changed here since.
    const asked = useCanvas.getState().publishRequest;
    const only = scope ?? (asked?.boards.length === 1 ? asked.boards[0] : null);
    setTitle(
      asked?.title ?? only?.name ?? (design?.designName ? `${design.designName} designs` : ""),
    );
    // A board menu and the toolbar name the open board; opened with no board
    // in view, nothing is ticked, so what leaves the canvas is always chosen.
    setTicked(asked ? asked.boards.map((board) => board.id) : scope ? [scope.id] : []);
    setBring([]);
    setVisibility(null);
    setPassword("");
    setPublicComments(false);
    setPublicCommentsTouched(false);
    setTeamId(null);
    setDestinationSlug("new");
    setDestinationTouched(false);
    setBusy(false);
    setFailures(null);

    let cancelled = false;
    void (async () => {
      const [found, state] = await Promise.all([
        publish.targets().catch(() => ({ ready: false, teams: [], slots: [] }) as PublishTargets),
        publish.status().catch(() => ({ state: "idle" }) as PublishState),
      ]);
      if (cancelled) return;
      setTargets(found);
      // Only offer a choice when there is one; a lone team is where the cloud
      // would put the publish anyway, so it needs no control and no request field.
      setTeamId(
        found.effectiveTeamId ??
          (found.teams.find((team) => team.isDefault) ?? found.teams[0])?.id ??
          null,
      );
      // A settled run from last time would show as a result over a form the
      // user came here to fill in — clear it and start clean.
      let current = state;
      if (state.state === "done" || state.state === "error") {
        await publish.reset().catch(() => undefined);
        if (cancelled) return;
        current = { state: "idle" };
      }
      setRun(current);
    })();
    return () => {
      cancelled = true;
    };
  }, [open, design?.designName, scope, request?.id]);

  // A publish that something is waiting on (a cloud comment needs its board to
  // have a link) hands back the moment the run lands, rather than when the
  // user gets around to closing the result — the waiting work shouldn't sit
  // behind a dialog it has no more questions for.
  useEffect(() => {
    if (run.state === "done") settlePublish(true);
  }, [run.state, settlePublish]);

  // Poll while the daemon is working.
  useEffect(() => {
    if (!open || run.state !== "running") return;
    const timer = setInterval(() => {
      void publish
        .status()
        .then(setRun)
        .catch(() => undefined);
    }, POLL_MS);
    return () => clearInterval(timer);
  }, [open, run.state]);

  // Published from another tab: follow that run, or show how it ended, instead
  // of offering a second one.
  const answered =
    request?.outcome.state === "publishing" || request?.outcome.state === "published";
  const underWay = open && answered && run.state === "idle" && !busy;
  useEffect(() => {
    if (!underWay) return;
    void publish
      .status()
      .then(setRun)
      .catch(() => undefined);
  }, [underWay]);

  const effectiveTeamId = teamId ?? targets?.effectiveTeamId ?? null;
  const currentSource = useMemo(
    () => ({
      boardIds,
      teamId: effectiveTeamId,
      repo: targets?.provenance?.repo ?? null,
      branch: targets?.provenance?.branch ?? null,
    }),
    [boardIds, effectiveTeamId, targets?.provenance],
  );
  const matchingSlots = useMemo(() => {
    const latest = canvasLatestMatchingSlot(targets?.slots ?? [], currentSource);
    return latest ? [latest] : [];
  }, [targets?.slots, currentSource]);
  const selectedSlot = matchingSlots.find((slot) => slot.slug === destinationSlug) ?? null;
  const elsewhere = useMemo(
    () => commentsElsewhere(cloudThreads, selectedSlot?.slug ?? null),
    [cloudThreads, selectedSlot],
  );

  useEffect(() => {
    if (!open || boardIds.length === 0) {
      setCloudThreads([]);
      return;
    }
    let live = true;
    void Promise.all(boardIds.map((id) => comments.list(id, "open", "shared")))
      .then((lists) => {
        if (live) setCloudThreads(lists.flat());
      })
      .catch(() => {
        if (live) setCloudThreads([]);
      });
    return () => {
      live = false;
    };
  }, [open, boardIds]);
  const recommendedSlug = matchingSlots[0]?.slug ?? "new";

  useEffect(() => {
    if (!destinationTouched) setDestinationSlug(recommendedSlug);
  }, [destinationTouched, recommendedSlug]);

  useEffect(() => {
    if (destinationSlug !== "new" && !matchingSlots.some((slot) => slot.slug === destinationSlug)) {
      setDestinationTouched(false);
      setDestinationSlug(recommendedSlug);
    }
  }, [destinationSlug, matchingSlots, recommendedSlug]);

  // Team-only is worth offering only where there are teams to tell apart, on
  // a plan that has it — the same test `velloo publish` puts to its prompt.
  const teams = targets?.teams ?? [];
  const teamOnlyName =
    protectedShares && teamOnlyPlan && teams.length > 1
      ? (teams.find((team) => team.id === teamId)?.name ?? null)
      : null;

  // Derived rather than reset: a plan read that lands after the form opened,
  // or a team list that no longer offers team-only, must not send what can't
  // be honored — and must not wipe the rest of the form either.
  const chosenVisibility = visibility ?? selectedSlot?.visibility ?? "public";
  const effectiveVisibility: PublishVisibility = !protectedShares
    ? "public"
    : chosenVisibility === "team" && !teamOnlyName
      ? "private"
      : chosenVisibility;
  const effectivePassword = protectedShares ? password : "";
  // Outsiders only ever reach a public link or one behind a password.
  const reachableOutside = effectiveVisibility === "public" || effectivePassword.length >= 3;

  const migrateThreadIds = elsewhere
    .filter((group) => bring.includes(group.slug))
    .flatMap((group) => group.threadIds);

  const buildRequest = (): PublishRequest => {
    const destination: PublishRequest["destination"] = selectedSlot
      ? {
          mode: "update",
          slug: selectedSlot.slug,
          expectedVersionId: selectedSlot.latestVersionId,
        }
      : { mode: "new" };
    // A new link says what it wants; an existing one keeps its setting
    // unless it was changed here, since the form can't know what it was.
    const sendPublicComments = reachableOutside && (!selectedSlot || publicCommentsTouched);
    return {
      boardIds,
      ...(title.trim() ? { title: title.trim() } : {}),
      visibility: effectiveVisibility === "public" ? "public" : "private",
      ...(effectiveVisibility === "team" ? { teamOnly: true } : {}),
      ...(effectivePassword.length >= 3 ? { password: effectivePassword } : {}),
      ...(teamId ? { teamId } : {}),
      ...(sendPublicComments ? { publicComments } : {}),
      destination,
      ...(migrateThreadIds.length > 0 ? { migrateThreadIds } : {}),
      ...(request ? { requestId: request.id } : {}),
    };
  };

  const start = async () => {
    setBusy(true);
    // The publish renders a placeholder where a component threw rather than
    // failing, so ask before that lands on a link someone else opens. Checking
    // here rather than in the daemon is what lets the answer still be "no":
    // the run goes asynchronous the moment it starts. A pre-flight that itself
    // fails is not a reason to block the publish.
    const found = await preflightBoards(boardIds).catch(() => []);
    // Closed while it checked: that was a no, whoever asked for the publish.
    if (!useCanvas.getState().publishOpen) {
      setBusy(false);
      return;
    }
    if (found.length > 0) {
      setBusy(false);
      setFailures(found);
      return;
    }
    await startRun(buildRequest());
  };

  // `access` names *why* publishing is closed; `ready` is the fallback for a
  // daemon too old to send it, where the only knowable reason is no credential.
  const access =
    targets === null ? null : (targets.access ?? (targets.ready ? "ready" : "signed-out"));
  const signedOut = access !== null && access !== "ready";
  // Said on open, not after a capture and upload the cloud would then refuse.
  const blocked = !signedOut && run.state === "idle" ? (targets?.blocked ?? null) : null;
  const expired = access === "expired";
  const unavailable = run.state === "unavailable";
  // No boards is legitimate — a board-less folder publishes all its screens.
  const nothingSelected = boards.length > 0 && boardIds.length === 0;

  const signInAgain = (opts: { expired: boolean }) => {
    signInToPublish({ action: "publish these boards", ...(opts.expired ? { expired: true } : {}) });
  };

  return (
    <>
      <RenderFailureDialog
        failures={failures}
        verb="Publish"
        onCancel={() => setFailures(null)}
        onConfirm={() => {
          setFailures(null);
          void startRun(buildRequest());
        }}
      />
      <Dialog open={open} onOpenChange={(next) => !next && setOpen(false)}>
        {/* The form is taller than a small laptop's window: it scrolls, so Publish stays in reach. */}
        <DialogContent className="max-h-[calc(100dvh-2rem)] grid-rows-[auto_minmax(0,1fr)_auto] sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Publish to velloo-cloud</DialogTitle>
            <DialogDescription>
              {request && run.state === "idle"
                ? `Your agent asked to publish ${
                    request.boards.length === 1
                      ? `“${request.boards[0]?.name}”`
                      : `${request.boards.length} boards`
                  }. Nothing is shared until you publish it here.`
                : scope
                  ? `Share a rendered, commentable copy of “${scope.name}” by link.`
                  : "Share a rendered, commentable copy of these boards by link."}
            </DialogDescription>
          </DialogHeader>

          <div className="-mx-4 -my-1 grid gap-4 overflow-y-auto px-4 py-1">
            {unavailable ? (
              <p className="py-4 text-sm text-muted-foreground">
                This canvas isn't running through the velloo CLI, so it has no account to publish
                with.
              </p>
            ) : signedOut ? (
              <div className="flex flex-col gap-3 py-2">
                <p className="text-sm text-muted-foreground">
                  {expired
                    ? "Your velloo-cloud session has ended. Sign in again to publish these boards."
                    : `Publishing needs a velloo-cloud account. A free one includes ${freeAmounts(freePlan)}.`}
                </p>
                <Button onClick={() => signInAgain({ expired })} className="self-start">
                  {expired ? "Sign in again…" : "Sign in or create an account…"}
                </Button>
              </div>
            ) : blocked ? (
              <p className="py-4 text-sm text-muted-foreground" data-testid="publish-blocked">
                {blocked.charAt(0).toUpperCase() + blocked.slice(1)}.
              </p>
            ) : run.state === "running" ? (
              <PublishRunning run={run} />
            ) : run.state === "done" ? (
              <PublishDone
                run={run}
                upgradeUrl={upgradeUrl}
                // A new link has no guests yet, and only a plan with guests can
                // take them; the publisher manages what they just created.
                onInviteGuests={
                  run.result.created && guestsPlan && run.result.slug
                    ? () => {
                        setOpen(false);
                        openGuests({
                          slug: run.result.slug,
                          title: title.trim() || run.result.slug,
                        });
                      }
                    : null
                }
              />
            ) : run.state === "error" ? (
              <PublishFailed
                run={run}
                upgradeUrl={upgradeUrl}
                onSeePublished={() => {
                  setOpen(false);
                  openPublishedBoards(true);
                }}
                onSignIn={() => signInAgain({ expired: run.signInRequired === "expired" })}
              />
            ) : (
              <>
                <PublishForm
                  title={title}
                  onTitleChange={setTitle}
                  boards={boards}
                  boardIds={boardIds}
                  onToggleBoard={(id, on) =>
                    setTicked((ids) =>
                      on ? [...new Set([...ids, id])] : ids.filter((x) => x !== id),
                    )
                  }
                  destinationSlug={destinationSlug}
                  onDestinationChange={(slug) => {
                    setDestinationTouched(true);
                    setDestinationSlug(slug);
                  }}
                  matchingSlots={matchingSlots}
                  selectedSlot={selectedSlot}
                  destinationError={targets?.destinationError}
                  protectedShares={protectedShares}
                  visibility={effectiveVisibility}
                  onVisibilityChange={setVisibility}
                  teamOnlyName={teamOnlyName}
                  password={effectivePassword}
                  hasPassword={selectedSlot?.passwordProtected === true}
                  onPasswordChange={setPassword}
                  upgradeUrl={upgradeUrl}
                  teams={teams}
                  teamId={teamId}
                  onTeamChange={setTeamId}
                  publicComments={
                    reachableOutside
                      ? {
                          on: publicComments,
                          keepsExisting: Boolean(selectedSlot) && !publicCommentsTouched,
                        }
                      : null
                  }
                  onPublicCommentsChange={(on) => {
                    setPublicCommentsTouched(true);
                    setPublicComments(on);
                  }}
                />
                <MigrateComments
                  groups={elsewhere}
                  chosen={bring}
                  onToggle={(slug, on) =>
                    setBring((slugs) => (on ? [...slugs, slug] : slugs.filter((s) => s !== slug)))
                  }
                />
              </>
            )}
          </div>

          <DialogFooter>
            <Button variant="outline" onClick={() => setOpen(false)}>
              {run.state === "done" ? "Done" : "Close"}
            </Button>
            {run.state === "idle" && !signedOut && !unavailable && !blocked ? (
              <Button
                onClick={() => void start()}
                disabled={busy || nothingSelected || Boolean(targets?.destinationError)}
              >
                <Share2 />
                {busy ? "Starting…" : "Publish"}
              </Button>
            ) : null}
            {run.state === "error" ? (
              <Button onClick={() => setRun({ state: "idle" })}>Back</Button>
            ) : null}
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
