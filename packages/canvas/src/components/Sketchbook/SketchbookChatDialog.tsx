import { type ReactNode, useRef, useState } from "react";
import { pushToast } from "../../toast.ts";
import { Button } from "../ui/button.tsx";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "../ui/dialog.tsx";
import { Textarea } from "../ui/textarea.tsx";

type Annotation = {
  request?(
    target: HTMLElement,
    options: { initialComment: string; omitScreenshot: boolean },
  ): {
    accepted: boolean;
  };
};

function browserAnnotation() {
  return typeof document === "undefined"
    ? undefined
    : (document as Document & { oai?: { annotation?: Annotation } }).oai?.annotation;
}

export function SketchbookChatDialog({
  prompt,
  unconfirmed,
  waiting,
  cancel,
  finish,
  agentChoices,
}: {
  prompt: string;
  unconfirmed: boolean;
  /** The request is in the chat's own view, one press from being sent. */
  waiting: boolean;
  cancel(): void;
  finish(): Promise<void>;
  agentChoices: ReactNode;
}) {
  const target = useRef<HTMLTextAreaElement>(null);
  const handedOff = useRef(false);
  const [pickAgent, setPickAgent] = useState(false);
  const canDraft = prompt.length <= 240 && typeof browserAnnotation()?.request === "function";

  function draft() {
    if (!target.current) return;
    try {
      const result = browserAnnotation()?.request?.(target.current, {
        initialComment: prompt,
        omitScreenshot: true,
      });
      if (result?.accepted) {
        handedOff.current = true;
        return;
      }
    } catch {}
    pushToast({
      kind: "info",
      message: "The browser couldn't open a draft. Copy the request below.",
    });
  }

  async function copy() {
    try {
      await navigator.clipboard.writeText(prompt);
      handedOff.current = true;
      pushToast({
        kind: "success",
        message: "Request copied. Paste it into your Sketchbook chat.",
      });
    } catch {
      target.current?.focus();
      target.current?.select();
    }
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (open) return;
        if (handedOff.current) void finish();
        else cancel();
      }}
    >
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Continue in chat</DialogTitle>
          <DialogDescription>
            {waiting
              ? "Your request is waiting in the chat. Go back to it and press Send to chat in the sketchbook there. You can also copy the request."
              : unconfirmed
                ? "Velloo couldn't confirm delivery. Check your original chat before sending this request again."
                : "Bring this request to the chat where you started the sketchbook."}
          </DialogDescription>
        </DialogHeader>
        <Textarea
          ref={target}
          aria-label="Sketchbook request"
          readOnly
          value={prompt}
          rows={4}
          onCopy={({ currentTarget }) => {
            if (
              currentTarget.selectionStart === 0 &&
              currentTarget.selectionEnd === prompt.length
            ) {
              handedOff.current = true;
            }
          }}
        />
        <div className="flex flex-wrap gap-2">
          {canDraft ? <Button onClick={draft}>Open chat draft</Button> : null}
          <Button variant={canDraft ? "outline" : "default"} onClick={() => void copy()}>
            Copy request
          </Button>
          <Button
            variant="ghost"
            onClick={() => setPickAgent(!pickAgent)}
            aria-expanded={pickAgent}
          >
            Use Agent tab
          </Button>
        </div>
        {pickAgent ? agentChoices : null}
      </DialogContent>
    </Dialog>
  );
}
