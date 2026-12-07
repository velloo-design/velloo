import type { SketchbookPageOption } from "@velloo/protocol";
import type { SketchbookPage } from "@velloo/schema";
import { useEffect, useState } from "react";
import { sketchbook } from "../../api/sketchbook.ts";
import { PageChooser, type PageMode } from "../PageChooser.tsx";
import { Field, FieldDescription, FieldLabel } from "../ui/field.tsx";

const GROUPS: Record<SketchbookPageOption["kind"], string> = {
  route: "Pages of the app",
  capture: "Captured pages",
  screen: "Screens on the canvas",
};

/**
 * Whether the design is bound to an app that exists: only then is there a
 * page to port or redesign. Null while it is being read.
 */
export function useHasApp(): boolean | null {
  const [hasApp, setHasApp] = useState<boolean | null>(null);
  useEffect(() => {
    let alive = true;
    sketchbook
      .pages()
      .then((r) => alive && setHasApp(r.hasApp))
      .catch(() => alive && setHasApp(false));
    return () => {
      alive = false;
    };
  }, []);
  return hasApp;
}

/**
 * Which page of the app to redesign: one of its routes, a page captured from
 * the browser or a screen already on the canvas, or one typed in. Left empty,
 * the agent asks. `only` narrows the kinds listed (porting offers no screens).
 */
export function PagePicker({
  onChange,
  label = "The page to redesign",
  only,
  hint = "Your agent reads it from the code, so every mock carries its real copy.",
  allowNew = false,
  typing,
  onMode,
}: {
  onChange: (page: SketchbookPage | null) => void;
  label?: string;
  only?: SketchbookPageOption["kind"][];
  /** What the description says once a page can be picked from the list. */
  hint?: string;
  /** Offers a page the app doesn't have yet. */
  allowNew?: boolean;
  /** What typing in a page means, when it isn't a name (a URL to capture). */
  typing?:
    | {
        label: string;
        placeholder: string;
        hint: string;
        as: (text: string) => SketchbookPage | null;
      }
    | undefined;
  /** Told which way the page is being given, so a new page can drop what only an existing one asks. */
  onMode?: ((mode: PageMode) => void) | undefined;
}) {
  const [options, setOptions] = useState<SketchbookPageOption[] | null>(null);
  const [mode, setModeState] = useState<PageMode>("pick");
  const [value, setValue] = useState<string | null>(null);
  const [typed, setTyped] = useState("");
  const [named, setNamed] = useState("");
  const setMode = (next: PageMode) => {
    setModeState(next);
    onMode?.(next);
  };

  // biome-ignore lint/correctness/useExhaustiveDependencies: read once per mount; `only` is a literal at each call site
  useEffect(() => {
    let alive = true;
    sketchbook
      .pages()
      .then(({ pages: all }) => {
        if (!alive) return;
        const pages = only ? all.filter((p) => only.includes(p.kind)) : all;
        setOptions(pages);
        if (pages.length === 0) setModeState("type");
      })
      .catch(() => {
        if (!alive) return;
        setOptions([]);
        setModeState("type");
      });
    return () => {
      alive = false;
    };
  }, []);

  // biome-ignore lint/correctness/useExhaustiveDependencies: `typing` is a literal at each call site
  useEffect(() => {
    const text = typed.trim();
    if (mode === "new")
      onChange(named.trim() ? { label: named.trim().slice(0, 200), new: true } : null);
    else if (mode === "type")
      onChange(text ? (typing ? typing.as(text) : { label: text.slice(0, 200) }) : null);
    else onChange(value === null ? null : (options?.[Number(value)]?.page ?? null));
  }, [mode, value, typed, named, options, onChange]);

  return (
    <Field>
      <FieldLabel htmlFor="sketchbook-page">{label}</FieldLabel>
      <PageChooser
        id="sketchbook-page"
        options={(options ?? []).map((o, i) => ({
          value: String(i),
          label: o.page.label,
          detail: o.detail,
          group: GROUPS[o.kind],
        }))}
        mode={mode}
        onMode={(next) => (next === "new" && !allowNew ? null : setMode(next))}
        value={value}
        onValue={setValue}
        typed={mode === "new" ? named : typed}
        onTyped={mode === "new" ? setNamed : setTyped}
        typedPlaceholder={typing?.placeholder ?? "/pricing, or the settings page"}
        {...(typing ? { typeLabel: typing.label } : {})}
        {...(allowNew
          ? { newLabel: "New page", newPlaceholder: "e.g. Changelog, Team settings, Onboarding" }
          : {})}
      />
      <FieldDescription>
        {options === null
          ? "Looking for your app's pages…"
          : mode === "new"
            ? "A page your app doesn't have yet, designed to fit the ones it does."
            : mode === "type"
              ? (typing?.hint ?? "Leave it empty and your agent asks which page.")
              : hint}
      </FieldDescription>
    </Field>
  );
}
