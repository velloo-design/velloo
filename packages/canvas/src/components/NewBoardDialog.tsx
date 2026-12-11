import { LayoutDashboard } from "lucide-react";
import { useEffect, useState } from "react";
import { type Choice, Choices } from "./Choices.tsx";
import { useHasApp } from "./Sketchbook/PagePicker.tsx";
import { type StartKind, startKindsFor } from "./start-kinds.ts";
import { Button } from "./ui/button.tsx";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "./ui/dialog.tsx";
import { Field, FieldLabel, FieldLegend, FieldSet } from "./ui/field.tsx";
import { Input } from "./ui/input.tsx";

type How = "empty" | StartKind;

/**
 * A new board, and how it starts: empty, or one of the sketchbook's starts.
 * A sketchbook makes its own boards when the agent designs screens from it,
 * so a sketchbook start makes no board here — it opens the start page, and
 * nothing is left behind empty to ask the same question again.
 */
export function NewBoardDialog({
  open,
  maxLength,
  onCreate,
  onSketchbook,
  onCancel,
}: {
  open: boolean;
  maxLength: number;
  onCreate(name: string): void;
  onSketchbook(kind: StartKind): void;
  onCancel(): void;
}) {
  const hasApp = useHasApp();
  const [name, setName] = useState("New board");
  const [how, setHow] = useState<How>("empty");
  useEffect(() => {
    if (open) {
      setName("New board");
      setHow("empty");
    }
  }, [open]);

  const choices: Choice<How>[] = [
    {
      value: "empty",
      label: "An empty board",
      hint: "Add screens yourself, or ask your agent to design here",
      icon: <LayoutDashboard />,
    },
    ...startKindsFor(hasApp).map((s) => ({
      value: s.kind,
      label: s.title,
      hint: s.body,
      icon: <s.Icon />,
    })),
  ];
  const sketchbook = how !== "empty";
  const submit = () => {
    if (how !== "empty") onSketchbook(how);
    else if (name.trim()) onCreate(name.trim());
  };

  return (
    <Dialog open={open} onOpenChange={(next) => (next ? null : onCancel())}>
      <DialogContent className="sm:max-w-lg" data-new-board>
        <DialogHeader>
          <DialogTitle>New board</DialogTitle>
          <DialogDescription>
            {sketchbook
              ? "The sketchbook makes its boards when your agent designs screens from the directions you choose."
              : "Name it, then add screens or ask your agent."}
          </DialogDescription>
        </DialogHeader>
        <form
          className="grid gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            submit();
          }}
        >
          {sketchbook ? null : (
            <Field>
              <FieldLabel htmlFor="new-board-name">Name</FieldLabel>
              <Input
                id="new-board-name"
                autoFocus
                value={name}
                onChange={(e) => setName(e.target.value)}
                onFocus={(e) => e.currentTarget.select()}
                maxLength={maxLength}
                placeholder="Board name"
              />
            </Field>
          )}
          <FieldSet>
            <FieldLegend variant="label">How to start</FieldLegend>
            <Choices<How>
              label="How to start"
              columns={2}
              value={how}
              onChange={setHow}
              choices={choices}
            />
          </FieldSet>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onCancel}>
              Cancel
            </Button>
            <Button type="submit" disabled={!sketchbook && name.trim().length === 0}>
              {sketchbook ? "Continue in the sketchbook" : "Create"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
