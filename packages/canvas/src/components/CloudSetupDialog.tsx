import type {
  CloudSetupManifest,
  CloudSetupOutcome,
  CloudSetupPreview,
} from "@velloo/protocol/cloud-design";
import { ChevronRight, CloudUpload, ExternalLink } from "lucide-react";
import { useEffect, useState } from "react";
import { cloudDesign } from "../api.ts";
import { useCanvas } from "../store.ts";
import { LoadingMark } from "./Loading.tsx";
import { Alert, AlertDescription } from "./ui/alert.tsx";
import { Button } from "./ui/button.tsx";
import { Checkbox } from "./ui/checkbox.tsx";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "./ui/collapsible.tsx";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "./ui/dialog.tsx";
import { Label } from "./ui/label.tsx";

/**
 * "Design in the cloud": put this design and the app's components in velloo
 * cloud, so people without the repository can design with them.
 *
 * Nothing leaves the machine until the person has seen exactly what would —
 * every file with its size, what is left out and why, what is never sent — and,
 * when the organization hasn't accepted the current cloud design terms, has
 * accepted them. The daemon keeps the reviewed plan, so "Set up" uploads what
 * was on screen.
 */

const size = (bytes: number) =>
  bytes >= 1024 * 1024
    ? `${(bytes / 1024 / 1024).toFixed(1)} MB`
    : `${Math.max(1, Math.round(bytes / 1024))} KB`;

const KINDS: Array<[CloudSetupManifest["entries"][number]["kind"], string]> = [
  ["design", "Design folder: screens, boards, snippets, theme"],
  ["asset", "Design folder: images and fonts"],
  ["bundle", "Your components, built for the browser"],
  ["catalog", "Your components' names and props"],
  ["style", "Your app's global stylesheet"],
  ["rules", "Design rules (DESIGN.md)"],
];

function ManifestList({ manifest }: { manifest: CloudSetupManifest }) {
  return (
    <div className="flex flex-col gap-1" data-testid="cloud-setup-manifest">
      {KINDS.map(([kind, label]) => {
        const files = manifest.entries.filter((e) => e.kind === kind);
        if (files.length === 0) return null;
        const bytes = files.reduce((sum, e) => sum + e.bytes, 0);
        return (
          <Collapsible key={kind}>
            <CollapsibleTrigger className="group flex w-full items-center gap-1.5 rounded px-1 py-1 text-left text-sm hover:bg-muted">
              <ChevronRight className="size-3.5 shrink-0 transition-transform group-data-[state=open]:rotate-90" />
              <span className="min-w-0 flex-1">{label}</span>
              <span className="shrink-0 text-muted-foreground tabular-nums">
                {files.length} {files.length === 1 ? "file" : "files"}, {size(bytes)}
              </span>
            </CollapsibleTrigger>
            <CollapsibleContent>
              <ul className="max-h-40 overflow-auto pl-6 font-mono text-xs text-muted-foreground">
                {files.map((f) => (
                  <li key={f.path} className="flex justify-between gap-4">
                    <span className="truncate">{f.path}</span>
                    <span className="shrink-0 tabular-nums">{size(f.bytes)}</span>
                  </li>
                ))}
              </ul>
            </CollapsibleContent>
          </Collapsible>
        );
      })}
    </div>
  );
}

export function CloudSetupDialog() {
  const open = useCanvas((s) => s.cloudSetupOpen);
  const setOpen = useCanvas((s) => s.setCloudSetupOpen);
  const openSignIn = useCanvas((s) => s.openSignIn);
  const [preview, setPreview] = useState<CloudSetupPreview | null>(null);
  const [accepted, setAccepted] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [outcome, setOutcome] = useState<CloudSetupOutcome | null>(null);

  useEffect(() => {
    if (!open) return;
    let live = true;
    setPreview(null);
    setAccepted(false);
    setFailure(null);
    setOutcome(null);
    cloudDesign
      .preview()
      .then((p) => live && setPreview(p))
      .catch(
        (e: unknown) =>
          live &&
          setPreview({ state: "error", message: e instanceof Error ? e.message : String(e) }),
      );
    return () => {
      live = false;
    };
  }, [open]);

  const ready = preview?.state === "ready" ? preview : null;
  const needsAcceptance = ready ? !ready.terms.current : false;
  const blocked = ready ? needsAcceptance && !ready.terms.canAccept : false;

  const start = async () => {
    if (!ready) return;
    setBusy(true);
    setFailure(null);
    try {
      setOutcome(await cloudDesign.start({ planId: ready.planId, acceptTerms: accepted }));
    } catch (e) {
      setFailure(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent className="sm:max-w-xl" data-testid="cloud-setup-dialog">
        <DialogHeader>
          <DialogTitle>Design in the cloud</DialogTitle>
          <DialogDescription>
            Put this design and your app's components in Velloo Cloud, so people without the
            repository can design with them in the browser.
          </DialogDescription>
        </DialogHeader>

        {preview === null ? (
          <div className="flex items-center gap-2 py-6 text-sm text-muted-foreground">
            <LoadingMark />
            Building your components for the browser to see what would upload…
          </div>
        ) : preview.state === "signed-out" || preview.state === "expired" ? (
          <Alert>
            <AlertDescription>
              {preview.state === "expired"
                ? "Your Velloo Cloud sign-in expired. Sign in again to set up."
                : "Sign in to Velloo Cloud to set up a cloud design."}
            </AlertDescription>
          </Alert>
        ) : preview.state === "unavailable" ? (
          <Alert>
            <AlertDescription>
              This canvas can't reach Velloo Cloud. Run it through the velloo CLI, or use{" "}
              <code>velloo cloud setup</code>.
            </AlertDescription>
          </Alert>
        ) : preview.state === "error" ? (
          <Alert variant="destructive">
            <AlertDescription>{preview.message}</AlertDescription>
          </Alert>
        ) : outcome ? (
          <div className="flex flex-col gap-3 text-sm" data-testid="cloud-setup-done">
            <p>
              {outcome.created ? "Set up" : "Found"} <strong>{outcome.design.name}</strong> in{" "}
              {preview.terms.organizationName}.
            </p>
            <p className="text-muted-foreground" data-testid="cloud-setup-upload">
              Uploaded {outcome.upload.uploadedFiles}{" "}
              {outcome.upload.uploadedFiles === 1 ? "file" : "files"} (
              {size(outcome.upload.uploadedBytes)}); {outcome.upload.reusedFiles} were already in
              the cloud.
            </p>
            {outcome.upload.keptCloudEdits ? (
              <p>
                People edited this design in the cloud since it was last set up, so the cloud kept
                their work. Open a design pull request from the cloud to bring it into the
                repository.
              </p>
            ) : null}
            {outcome.notes.map((note) => (
              <p key={note} className="text-muted-foreground">
                {note}
              </p>
            ))}
            <a
              href={outcome.design.url}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1.5"
            >
              Open the cloud design <ExternalLink className="size-3.5" />
            </a>
          </div>
        ) : (
          <div className="flex max-h-[60vh] flex-col gap-4 overflow-y-auto text-sm">
            <section className="flex flex-col gap-1.5">
              <h3 className="font-medium">
                What will be uploaded{" "}
                <span className="font-normal text-muted-foreground">
                  ({preview.manifest.entries.length} files, {size(preview.manifest.totalBytes)})
                </span>
              </h3>
              <ManifestList manifest={preview.manifest} />
            </section>

            {preview.manifest.skipped.length > 0 ? (
              <section className="flex flex-col gap-1">
                <h3 className="font-medium">Left out of the design folder</h3>
                <ul className="flex flex-col gap-0.5 text-muted-foreground">
                  {preview.manifest.skipped.map((s) => (
                    <li key={s.path}>
                      <span className="font-mono text-xs">{s.path}</span> ({s.reason})
                    </li>
                  ))}
                </ul>
              </section>
            ) : null}

            <section className="flex flex-col gap-1">
              <h3 className="font-medium">Never uploaded</h3>
              <ul className="list-disc pl-5 text-muted-foreground">
                {preview.manifest.neverUploaded.map((item) => (
                  <li key={item}>{item}</li>
                ))}
              </ul>
            </section>

            {preview.manifest.problems.length > 0 ? (
              <Alert>
                <AlertDescription>
                  <ul className="list-disc pl-4">
                    {preview.manifest.problems.map((p) => (
                      <li key={p}>{p}</li>
                    ))}
                  </ul>
                </AlertDescription>
              </Alert>
            ) : null}

            <section
              className="flex flex-col gap-2 rounded-md border p-3"
              data-testid="cloud-setup-terms"
            >
              <h3 className="font-medium">Cloud design terms</h3>
              <p className="text-muted-foreground">
                Version {preview.terms.version}.{" "}
                <a href={preview.terms.url} target="_blank" rel="noreferrer">
                  Read the terms
                </a>
              </p>
              {!needsAcceptance && preview.terms.accepted ? (
                <p className="text-muted-foreground">
                  {preview.terms.organizationName} accepted them on{" "}
                  {preview.terms.accepted.acceptedAt.slice(0, 10)}
                  {preview.terms.accepted.acceptedBy.name
                    ? ` (${preview.terms.accepted.acceptedBy.name})`
                    : ""}
                  .
                </p>
              ) : blocked ? (
                <p>
                  {preview.terms.organizationName} hasn't accepted these terms, and only its owner
                  or an admin can. Ask one of them to set this design up.
                </p>
              ) : (
                <div className="flex items-start gap-2">
                  <Checkbox
                    id="cloud-setup-accept"
                    checked={accepted}
                    onCheckedChange={(v) => setAccepted(v === true)}
                  />
                  <Label htmlFor="cloud-setup-accept" className="font-normal leading-snug">
                    I accept the cloud design terms (version {preview.terms.version}) for{" "}
                    {preview.terms.organizationName}.
                  </Label>
                </div>
              )}
            </section>

            {failure ? (
              <Alert variant="destructive">
                <AlertDescription>{failure}</AlertDescription>
              </Alert>
            ) : null}
          </div>
        )}

        <DialogFooter>
          {preview?.state === "signed-out" || preview?.state === "expired" ? (
            <Button onClick={() => openSignIn()}>Sign in</Button>
          ) : outcome ? (
            <Button onClick={() => setOpen(false)}>Done</Button>
          ) : (
            <>
              <Button variant="outline" onClick={() => setOpen(false)}>
                Cancel
              </Button>
              <Button
                onClick={start}
                disabled={!ready || busy || blocked || (needsAcceptance && !accepted)}
                data-testid="cloud-setup-start"
              >
                <CloudUpload />
                {busy ? "Setting up…" : "Set up"}
              </Button>
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
