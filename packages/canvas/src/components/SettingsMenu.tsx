import {
  AlertTriangle,
  ArrowUpCircle,
  Bug,
  CloudUpload,
  Compass,
  ExternalLink,
  FileStack,
  LogIn,
  LogOut,
  SlidersHorizontal,
  Sparkles,
  SwatchBook,
  Wallet,
} from "lucide-react";
import { useEffect } from "react";
import { auth } from "../api.ts";
import { backend } from "../backend.ts";
import { resetHints } from "../hints.ts";
import { useCanvas } from "../store.ts";
import { pushToast, toastError } from "../toast.ts";
import { compactVersion, refreshUpdateStatus, upgradeVelloo, useUpdateState } from "../updates.ts";
import { AccountTrigger } from "./account-trigger.tsx";
import { CREDIT_LEVEL_CLASS, Credits, creditLevel } from "./Credits.tsx";
import { SketchbookMark } from "./Sketchbook/SketchbookMark.tsx";
import { Alert, AlertDescription } from "./ui/alert.tsx";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "./ui/dropdown-menu.tsx";

/**
 * Top-right account menu. Signed in, the trigger is the user's avatar and
 * first name; signed out it stays a plain "Settings" button, because there is
 * no identity to show and the menu is then mostly the way in to signing up.
 *
 * The menu itself holds Settings… (the design/board/canvas dialog) and the
 * account block — identity, credits, upgrade, sign-out. App theme moved into the
 * dialog's Canvas scope, alongside the other per-browser preferences.
 *
 * Account state is served live by the CLI daemon from `~/.velloo`, so signing in
 * from a terminal shows up here on the next menu open without a reload.
 */

const PLAN_LABEL: Record<string, string> = {
  free: "Free",
  team: "Team",
  business: "Business",
  enterprise: "Enterprise",
};

/** A tier as the product names it, falling back to whatever the cloud sent. */
export function planLabel(tier: string): string {
  return PLAN_LABEL[tier] ?? tier;
}

/** The cloud's billing page, or null when we can't build a URL we trust. */
export function billingUrl(appUrl: string | undefined): string | null {
  if (!appUrl) return null;
  try {
    return new URL("/billing", appUrl).href;
  } catch {
    return null;
  }
}

/**
 * The cloud's home page, or null when we can't build a URL we trust. Never the
 * bare origin: being signed in here says nothing about the browser, and a
 * signed-out browser at the cloud's root is sent to the public site. /home asks
 * it to sign in and then lands where the menu item said it would.
 */
export function cloudHomeUrl(appUrl: string | undefined): string | null {
  if (!appUrl) return null;
  try {
    return new URL("/home", appUrl).href;
  } catch {
    return null;
  }
}

/** "api.velloo.ai" from a base URL — the whole URL is noise in a menu. */
function cloudLabel(cloudUrl: string | undefined): string {
  if (!cloudUrl) return "velloo-cloud";
  try {
    return new URL(cloudUrl).host;
  } catch {
    return cloudUrl;
  }
}

/**
 * The "there is a newer velloo" mark on the menu trigger. Purely decorative —
 * the menu item below it is the thing that is reachable and labelled — so it
 * is hidden from assistive tech rather than announced as an unlabelled dot.
 */
function UpdateDot() {
  return (
    <span
      aria-hidden="true"
      data-testid="settings-update-dot"
      className="absolute -right-0.5 -top-0.5 size-2 rounded-full bg-primary ring-2 ring-background"
    />
  );
}

export function SettingsMenu() {
  const status = useCanvas((s) => s.authStatus);
  const openSignIn = useCanvas((s) => s.openSignIn);
  const setSettingsScope = useCanvas((s) => s.setSettingsScope);
  const openLanguage = useCanvas((s) => s.openLanguage);
  const openSketchbook = useCanvas((s) => s.openSketchbook);
  const setPublishedBoardsOpen = useCanvas((s) => s.setPublishedBoardsOpen);
  const setCloudSetupOpen = useCanvas((s) => s.setCloudSetupOpen);
  const setFeedbackOpen = useCanvas((s) => s.setFeedbackOpen);
  const setHintsSeen = useCanvas((s) => s.setHintsSeen);
  const showTips = () => {
    setHintsSeen([]);
    void resetHints();
  };
  const { status: update, upgrading } = useUpdateState();
  const updateReady =
    backend.capabilities.updates && Boolean(update?.available && update.upgradable);

  // Fired, never subscribed: the action is reached through getState so this
  // stays a mount-only (and menu-open) refresh with no reactive dependencies.
  const refresh = () => {
    void useCanvas.getState().refreshAuth();
    void refreshUpdateStatus();
  };
  useEffect(refresh, []);

  const loggedIn = status?.loggedIn ?? false;
  const account = status?.account;
  // A token the cloud rejected still has a local email, so the menu can name
  // the account it can no longer use instead of just claiming "signed out".
  const expired = loggedIn && status?.verified === false;
  const plan = account?.tier ? `${planLabel(account.tier)} plan` : null;
  // Only nudge on a tier the cloud actually reported as free — an absent tier
  // means it didn't say, and guessing would show an upgrade to paid users.
  const upgradeUrl = account?.tier === "free" ? billingUrl(status?.appUrl) : null;
  const homeUrl = cloudHomeUrl(status?.appUrl);
  const billing = billingUrl(status?.appUrl);

  const creditBalance =
    typeof account?.creditMicros === "number" ? (
      <Credits
        micros={account.creditMicros}
        className={`text-xs font-medium ${CREDIT_LEVEL_CLASS[creditLevel(account.creditMicros)]}`}
      />
    ) : (
      <span
        className="text-xs text-muted-foreground"
        title={
          account?.creditMicros === null
            ? "velloo-cloud couldn't read the balance just now."
            : "This velloo-cloud doesn't report a credit balance."
        }
      >
        —
      </span>
    );

  const onLogout = async () => {
    try {
      await auth.logout();
      await useCanvas.getState().refreshAuth();
      pushToast({ kind: "success", message: "Signed out of velloo-cloud." });
    } catch (err) {
      toastError(err, "Could not sign out.");
    }
  };

  return (
    <DropdownMenu onOpenChange={(open) => open && refresh()}>
      <DropdownMenuTrigger asChild>
        <AccountTrigger
          account={loggedIn && account ? account : null}
          compact="below-xl"
          expired={expired}
          badge={updateReady ? <UpdateDot /> : null}
        />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-64">
        <DropdownMenuLabel className="font-normal">
          {loggedIn ? (
            <span className="flex flex-col gap-0.5">
              <span className="text-[11px] text-muted-foreground">
                Signed in to {cloudLabel(status?.cloudUrl)}
              </span>
              <span className="truncate text-sm">
                {account?.name ?? account?.email ?? "Signed in"}
              </span>
              {account?.name && account.email ? (
                <span className="truncate text-[11px] text-muted-foreground">{account.email}</span>
              ) : null}
              {plan ? <span className="text-[11px] text-muted-foreground">{plan}</span> : null}
            </span>
          ) : (
            <span className="flex flex-col gap-0.5">
              <span className="text-[11px] text-muted-foreground">Not signed in</span>
              <span className="text-[11px] text-muted-foreground">
                Sign in to publish boards and pull comments.
              </span>
            </span>
          )}
        </DropdownMenuLabel>
        {expired ? (
          <Alert variant="destructive" className="mb-1 gap-1.5 border-0 bg-transparent px-2 py-0">
            <AlertTriangle size={12} className="mt-px shrink-0" />
            <AlertDescription className="text-[11px] text-destructive">
              This credential expired — sign in again.
            </AlertDescription>
          </Alert>
        ) : null}
        {loggedIn ? (
          <>
            <DropdownMenuSeparator />
            {/* Image generation spends real money per click, and the panel
                  that spends it only reports the balance in a toast that has
                  already gone. This is the standing answer to "how much is
                  left" — it re-reads on every menu open, and opens Billing,
                  where more are bought. */}
            {billing ? (
              <DropdownMenuItem asChild>
                <a
                  href={billing}
                  target="_blank"
                  rel="noreferrer"
                  className="text-inherit no-underline"
                  data-testid="settings-credits"
                >
                  <Wallet />
                  Credits
                  <span className="ml-auto">{creditBalance}</span>
                </a>
              </DropdownMenuItem>
            ) : (
              <div
                className="flex items-center gap-1.5 px-1.5 py-1 text-sm"
                data-testid="settings-credits"
              >
                <Wallet size={16} className="shrink-0 text-muted-foreground" />
                Credits
                <span className="ml-auto">{creditBalance}</span>
              </div>
            )}
          </>
        ) : null}
        <DropdownMenuSeparator />
        {/* The folder/board/canvas settings live in their own dialog; the
              rest of this menu is the account surface. Settings sits next to
              the cloud link because both are "go somewhere", not "do something". */}
        <DropdownMenuItem onSelect={() => setSettingsScope("design")}>
          <SlidersHorizontal />
          Settings…
        </DropdownMenuItem>
        <DropdownMenuItem
          onSelect={() =>
            void openLanguage("review").catch((err) =>
              toastError(err, "Could not open the design language"),
            )
          }
        >
          <SwatchBook />
          Design language
        </DropdownMenuItem>
        {backend.capabilities.sketchbook ? (
          <DropdownMenuItem
            onSelect={() =>
              void openSketchbook().catch((err) => toastError(err, "Could not open the sketchbook"))
            }
          >
            <SketchbookMark />
            Sketchbook
          </DropdownMenuItem>
        ) : null}
        {/* Publishing was one-way from the canvas: the board menu made links
              and nothing here ever showed them again. This is the way back. */}
        {loggedIn && backend.capabilities.publish ? (
          <DropdownMenuItem
            data-testid="settings-published-boards"
            onSelect={() => setPublishedBoardsOpen(true)}
          >
            <FileStack />
            Published boards…
          </DropdownMenuItem>
        ) : null}
        {loggedIn && backend.capabilities.cloudSetup ? (
          <DropdownMenuItem
            data-testid="settings-cloud-setup"
            onSelect={() => setCloudSetupOpen(true)}
          >
            <CloudUpload />
            Design in the cloud…
          </DropdownMenuItem>
        ) : null}
        {loggedIn && homeUrl ? (
          <DropdownMenuItem asChild>
            <a
              href={homeUrl}
              target="_blank"
              rel="noreferrer"
              className="text-inherit no-underline"
              data-testid="settings-open-cloud"
            >
              <ExternalLink />
              Open Velloo Cloud
            </a>
          </DropdownMenuItem>
        ) : null}
        {/* Deliberately not next to "Upgrade plan": one buys a tier, the
              other replaces the binary, and adjacent "Upgrade …" items read as
              two halves of the same thing. */}
        {updateReady ? (
          <>
            <DropdownMenuItem
              disabled={upgrading}
              data-testid="settings-upgrade-velloo"
              title={`You're on ${update?.current}`}
              onSelect={(event) => {
                // Keep the menu's own close out of it: the upgrade runs for
                // seconds and reports through toasts, not through this menu.
                event.preventDefault();
                void upgradeVelloo();
              }}
            >
              <ArrowUpCircle className="text-primary" />
              {upgrading ? "Updating velloo…" : "Update velloo"}
            </DropdownMenuItem>
            {/* A local build's stamp carries a timestamp, which is far too
                  long for a right-aligned chip — it gets its own line. */}
            <div className="truncate px-2 pb-1 pl-8 text-[11px] text-muted-foreground">
              {compactVersion(update?.latest)}
            </div>
          </>
        ) : null}
        {/* Open to everyone: signed out, the dialog explains why sending
              needs an account and offers the sign-in, keeping the draft. */}
        {backend.capabilities.feedback ? (
          <DropdownMenuItem
            data-testid="settings-feedback"
            onSelect={() => setFeedbackOpen(true)}
            title={
              loggedIn && !expired
                ? undefined
                : "Sending feedback needs a velloo cloud account — you can sign in from the dialog."
            }
          >
            <Bug />
            Send feedback…
          </DropdownMenuItem>
        ) : null}
        <DropdownMenuItem data-testid="settings-hints" onSelect={showTips}>
          <Compass />
          Show tips again
        </DropdownMenuItem>
        {upgradeUrl ? (
          <DropdownMenuItem asChild>
            <a
              href={upgradeUrl}
              target="_blank"
              rel="noreferrer"
              className="text-inherit no-underline"
              data-testid="settings-upgrade"
            >
              <Sparkles className="text-primary" />
              Upgrade plan
              <span className="ml-auto text-[10px] text-muted-foreground">Free</span>
            </a>
          </DropdownMenuItem>
        ) : null}
        {backend.capabilities.accountSignIn ? <DropdownMenuSeparator /> : null}
        {!backend.capabilities.accountSignIn ? null : loggedIn && !expired ? (
          <DropdownMenuItem onSelect={onLogout}>
            <LogOut />
            Log out
          </DropdownMenuItem>
        ) : (
          <DropdownMenuItem onSelect={() => openSignIn(expired ? { expired: true } : {})}>
            <LogIn />
            {expired ? "Sign in again…" : "Sign in to velloo-cloud…"}
          </DropdownMenuItem>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
