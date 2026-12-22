import { creditAmount, MICROS_PER_CREDIT } from "@velloo/protocol";
import { useState } from "react";
import { useCanvas } from "../../store.ts";
import { toastError } from "../../toast.ts";
import { Button } from "../ui/button.tsx";
import { Field, FieldDescription, FieldLabel } from "../ui/field.tsx";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
  InputGroupText,
} from "../ui/input-group.tsx";
import { Popover, PopoverContent, PopoverTrigger } from "../ui/popover.tsx";
import { decideForMe } from "./prompts.ts";

/** Room for a couple of mood boards and a mock or two, whatever the model. */
const DEFAULT_CAP = 300;
const MAX_CAP = 100_000;

/**
 * "Decide for me": the person hands the rest of the sketchbook to the agent,
 * with the most it may spend on images. Nothing is drawn by opening it; the
 * cap is what they agree to.
 */
export function DecideForMe({ disabled }: { disabled?: boolean }) {
  const update = useCanvas((s) => s.updateSketchbook);
  const ask = useCanvas((s) => s.askSketchbookAgent);
  const [open, setOpen] = useState(false);
  const [cap, setCap] = useState(String(DEFAULT_CAP));
  const [starting, setStarting] = useState(false);
  const credits = /^\d+$/.test(cap.trim()) ? Number(cap) : Number.NaN;
  const valid = credits >= 0 && credits <= MAX_CAP;
  const start = async () => {
    setStarting(true);
    const id = useCanvas.getState().sketchbookId ?? undefined;
    let handed = false;
    try {
      // Before the message, so the agent's first read already says to go on.
      await update({ agentDecides: { maxCredits: credits } });
      handed = true;
      // With no agent on it nobody is deciding, so the choices stay the person's.
      await ask(decideForMe(credits), null, () => update({ agentDecides: null }, id));
      setOpen(false);
    } catch (err) {
      if (handed) await update({ agentDecides: null }, id).catch(() => undefined);
      toastError(err, "Could not hand the sketchbook to your agent");
    } finally {
      setStarting(false);
    }
  };
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button variant="outline" size="sm" disabled={disabled}>
          Decide for me
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-72">
        <form
          className="flex flex-col gap-3"
          onSubmit={(event) => {
            event.preventDefault();
            if (valid && !starting) void start();
          }}
        >
          <Field data-invalid={valid ? undefined : true}>
            <FieldLabel htmlFor="sb-decide-cap">Spend at most</FieldLabel>
            <InputGroup>
              <InputGroupInput
                id="sb-decide-cap"
                inputMode="numeric"
                value={cap}
                aria-invalid={valid ? undefined : true}
                onChange={(event) => setCap(event.target.value)}
              />
              <InputGroupAddon align="inline-end">
                <InputGroupText>credits</InputGroupText>
              </InputGroupAddon>
            </InputGroup>
            <FieldDescription>
              Your agent picks the direction, draws what it needs and designs the screens, then
              tells you why. 0 draws no paid images.
            </FieldDescription>
          </Field>
          <Button type="submit" size="sm" disabled={!valid || starting}>
            Let it decide
          </Button>
        </form>
      </PopoverContent>
    </Popover>
  );
}

/** Says the agent is deciding and what it has spent, with the way to take the choices back. */
export function AgentDeciding() {
  const decides = useCanvas((s) => s.sketchbook?.sketchbook.agentDecides);
  const update = useCanvas((s) => s.updateSketchbook);
  if (!decides) return null;
  const cap = creditAmount(decides.maxCredits * MICROS_PER_CREDIT);
  return (
    <section
      aria-label="Your agent is deciding"
      data-agent-deciding
      className="mx-2 mt-2 flex items-center gap-2 rounded-md border bg-muted/50 p-2"
    >
      <div className="min-w-0 flex-1">
        <p className="text-xs font-medium">Your agent is deciding</p>
        <p className="text-[11px] text-muted-foreground tabular-nums">
          {decides.maxCredits === 0
            ? "No paid images"
            : `${creditAmount(decides.spentMicros)} of ${cap} credits used`}
        </p>
      </div>
      <Button
        variant="outline"
        size="sm"
        onClick={() =>
          void update({ agentDecides: null }).catch((err) =>
            toastError(err, "Could not take the choices back"),
          )
        }
      >
        Take over
      </Button>
    </section>
  );
}
