import {
  Eye,
  EyeOff,
  Hand,
  LayoutDashboard,
  MessageSquareText,
  Minus,
  Moon,
  MousePointer2,
  Plus,
  Redo2,
  Search,
  Share2,
  StickyNote,
  Sun,
  SwatchBook,
  Undo2,
} from "lucide-react";
import { Fragment } from "react";
import { redo as redoApi, undo as undoApi } from "../api.ts";
import { backend } from "../backend.ts";
import { type CursorMode, useCanvas } from "../store.ts";
import { toastError } from "../toast.ts";
import { AgentActivityIndicator } from "./ActivityFeed.tsx";
import { LogoLockup } from "./Logo.tsx";
import { SettingsMenu } from "./SettingsMenu.tsx";
import { SketchbookMark } from "./Sketchbook/SketchbookMark.tsx";
import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator,
} from "./ui/breadcrumb.tsx";
import { Button } from "./ui/button.tsx";
import { ButtonGroup } from "./ui/button-group.tsx";
import { Kbd } from "./ui/kbd.tsx";
import { Separator } from "./ui/separator.tsx";
import { ToggleGroup, ToggleGroupItem } from "./ui/toggle-group.tsx";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "./ui/tooltip.tsx";

function HotkeyTip({
  label,
  hotkey,
  children,
}: {
  label: string;
  hotkey?: string;
  children: React.ReactElement;
}) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>{children}</TooltipTrigger>
      <TooltipContent>
        <span className="flex items-center gap-1.5">
          {label}
          {hotkey ? (
            // Inside a tooltip the Kbd default (bg-background) is invisible
            // against the inverted surface, so the tint comes from it instead.
            <Kbd className="border-border/40 bg-background/10 text-current opacity-80">
              {hotkey}
            </Kbd>
          ) : null}
        </span>
      </TooltipContent>
    </Tooltip>
  );
}

type Mode = "boards" | "language" | "sketchbook";

/**
 * Boards, the design language and the sketchbook are the canvas's three
 * places. Leaving the language stage this way keeps its edits, as Done does:
 * a tab that silently put a theme back would lose work nobody asked to lose.
 */
function ModeSwitch() {
  const view = useCanvas((s) => s.view);
  const mode: Mode = view === "language" || view === "sketchbook" ? view : "boards";

  const go = async (next: Mode) => {
    const s = useCanvas.getState();
    if (next === "boards") {
      if (s.view === "library") s.closeLibrary();
      else if (s.view === "snippet") s.closeSnippetEditor();
    }
    if (next === mode) return;
    if (mode === "language") await s.finishLanguage();
    else if (mode === "sketchbook") s.closeSketchbook();
    if (next === "language") await s.openLanguage("review");
    else if (next === "sketchbook") await s.openSketchbook();
  };

  const modes: { value: Mode; label: string; icon: React.ReactNode }[] = [
    { value: "boards", label: "Boards", icon: <LayoutDashboard /> },
    { value: "language", label: "Language", icon: <SwatchBook /> },
    ...(backend.capabilities.sketchbook
      ? [
          {
            value: "sketchbook" as const,
            label: "Sketchbook",
            icon: <SketchbookMark className="size-4" />,
          },
        ]
      : []),
  ];

  return (
    <ToggleGroup
      type="single"
      variant="outline"
      size="sm"
      spacing={0}
      aria-label="Canvas mode"
      className="shrink-0"
      data-mode-switch
      value={mode}
      onValueChange={(v) => {
        // Radix clears the value on a second click of the pressed item: that
        // stays put, except that Boards from the library goes back to a board.
        void go((v || mode) as Mode).catch((err) => toastError(err, "Could not switch"));
      }}
    >
      {modes.map((m) => (
        <ToggleGroupItem
          key={m.value}
          value={m.value}
          aria-label={m.label}
          data-mode={m.value}
          className={
            mode === m.value
              ? "gap-1.5 px-2.5 bg-accent text-accent-foreground hover:bg-accent hover:text-accent-foreground"
              : "gap-1.5 px-2.5"
          }
        >
          {m.icon}
          <span className="max-xl:sr-only">{m.label}</span>
        </ToggleGroupItem>
      ))}
    </ToggleGroup>
  );
}

export function TopBar() {
  const design = useCanvas((s) => s.design);
  const currentScreenId = useCanvas((s) => s.currentScreenId);
  const view = useCanvas((s) => s.view);
  const languageTheme = useCanvas((s) => s.languageTheme);
  const libraryItem = useCanvas((s) => s.libraryItem);
  const theme = useCanvas((s) => s.theme);
  const canvasZoom = useCanvas((s) => s.canvasZoom);
  const zoomAtViewportCenter = useCanvas((s) => s.zoomAtViewportCenter);
  const cursorMode = useCanvas((s) => s.cursorMode);
  const setCursorMode = useCanvas((s) => s.setCursorMode);
  const enterCommentMode = useCanvas((s) => s.enterCommentMode);
  const history = useCanvas((s) => s.history);
  const refreshHistory = useCanvas((s) => s.refreshHistory);
  const designMode = useCanvas((s) => s.designMode);
  const setDesignMode = useCanvas((s) => s.setDesignMode);
  const setPublishOpen = useCanvas((s) => s.setPublishOpen);
  const publishBoard = useCanvas((s) => s.publishBoard);
  const openBoard = useCanvas((s) =>
    s.view === "boards" && !s.editingSnippetId && s.currentBoardId
      ? s.boards[s.currentBoardId]
      : undefined,
  );
  // Publish what is on screen, as the board menu does; with no board open
  // (library, snippet view) the form starts empty.
  const onPublish = () =>
    openBoard ? publishBoard({ id: openBoard.id, name: openBoard.name }) : setPublishOpen(true);

  const currentScreen = design?.screens.find((s) => s.id === currentScreenId);
  const place =
    view === "library"
      ? ["Library", ...(libraryItem ? [libraryItem.id] : [])]
      : view === "language"
        ? ["Design language", ...(languageTheme === "default" ? [] : [languageTheme])]
        : view === "sketchbook"
          ? ["Sketchbook"]
          : currentScreen
            ? [currentScreen.name]
            : [];
  // The design leads the trail: a repo can hold several, each on its own canvas.
  const crumbs = [...(design?.designName ? [design.designName] : []), ...place];
  const isDesignDark = designMode === "dark";
  const hasDarkPalette = Boolean(theme?.colorsDark);

  const toggleDesignDark = () => {
    if (!hasDarkPalette) {
      toastError(
        "This theme has no dark palette. Add `colorsDark` in theme/default.json.",
        "Theme has no dark palette",
      );
      return;
    }
    setDesignMode(isDesignDark ? "light" : "dark");
  };

  const onZoomReset = () => {
    zoomAtViewportCenter({ zoom: 1 });
  };

  const onUndo = () => {
    void undoApi()
      .catch((e) => toastError(e, "Undo failed"))
      .finally(() => refreshHistory());
  };
  const onRedo = () => {
    void redoApi()
      .catch((e) => toastError(e, "Redo failed"))
      .finally(() => refreshHistory());
  };

  const cursorOptions: {
    value: CursorMode;
    icon: React.ReactNode;
    label: string;
    hotkey: string;
  }[] = [
    {
      value: "select",
      icon: <MousePointer2 size={14} strokeWidth={2} />,
      label: "Select",
      hotkey: "V",
    },
    { value: "hand", icon: <Hand size={14} strokeWidth={2} />, label: "Pan canvas", hotkey: "H" },
    {
      value: "note",
      icon: <StickyNote size={14} strokeWidth={2} />,
      label: "Drop a free note",
      hotkey: "T",
    },
    {
      value: "comment",
      icon: <MessageSquareText size={14} strokeWidth={2} />,
      label: "Comment on the design",
      hotkey: "C",
    },
  ];

  return (
    <TooltipProvider delayDuration={200}>
      <header className="h-11 shrink-0 border-b bg-card flex items-center gap-3 px-4 text-sm">
        {/* The left side gives way, never the controls: the trail truncates
            into the space the right side leaves, so the two cannot overlap. */}
        <div className="flex flex-1 items-center gap-2 min-w-0">
          <LogoLockup fontSize={15} className="shrink-0" />
          <ModeSwitch />
          {crumbs.length > 0 ? (
            <Breadcrumb className="min-w-0">
              {/* One line that truncates: wrapped, it spills out of the bar onto the mode switch. */}
              <BreadcrumbList className="min-w-0 flex-nowrap gap-1.5 overflow-hidden text-sm sm:gap-1.5">
                {crumbs.map((crumb, index) => (
                  // The separator is its own <li>, so it's a sibling of the
                  // item rather than nested inside it — an <li> cannot contain
                  // an <li>, and the trail is a list to a screen reader.
                  // Positional keys: the design and a screen may share a name.
                  // biome-ignore lint/suspicious/noArrayIndexKey: the trail is rebuilt whole on every change
                  <Fragment key={index}>
                    <BreadcrumbSeparator className="[&>svg]:size-3" />
                    <BreadcrumbItem className="min-w-0">
                      {index === crumbs.length - 1 ? (
                        <BreadcrumbPage className="truncate">{crumb}</BreadcrumbPage>
                      ) : (
                        <span className="truncate">{crumb}</span>
                      )}
                    </BreadcrumbItem>
                  </Fragment>
                ))}
              </BreadcrumbList>
            </Breadcrumb>
          ) : null}
        </div>

        <div className="ml-auto flex shrink-0 items-center gap-1.5">
          <AgentActivityIndicator />
          <SearchButton />

          <Separator orientation="vertical" className="mx-1 h-5" />

          <ToggleGroup
            type="single"
            variant="outline"
            size="sm"
            spacing={0}
            data-hint="tools"
            value={cursorMode}
            onValueChange={(v) => {
              if (!v) return;
              if (v === "comment") enterCommentMode();
              else setCursorMode(v as CursorMode);
            }}
          >
            {cursorOptions.map((opt) => (
              <HotkeyTip key={opt.value} label={opt.label} hotkey={opt.hotkey}>
                <ToggleGroupItem
                  value={opt.value}
                  aria-label={opt.label}
                  aria-pressed={cursorMode === opt.value}
                  data-state={cursorMode === opt.value ? "on" : "off"}
                  className={
                    cursorMode === opt.value
                      ? "bg-accent text-accent-foreground hover:bg-accent hover:text-accent-foreground"
                      : undefined
                  }
                >
                  {opt.icon}
                </ToggleGroupItem>
              </HotkeyTip>
            ))}
          </ToggleGroup>

          <MarkupToggle />

          <HotkeyTip
            label={
              isDesignDark
                ? "Design theme: dark — show designs in light (pinned frames keep theirs)"
                : "Design theme: light — show designs in dark (pinned frames keep theirs)"
            }
          >
            <Button
              variant="outline"
              size="icon-sm"
              onClick={toggleDesignDark}
              aria-label={isDesignDark ? "Show designs in light" : "Show designs in dark"}
            >
              {isDesignDark ? <Sun /> : <Moon />}
            </Button>
          </HotkeyTip>

          <ButtonGroup className="ml-2">
            <HotkeyTip
              label={`Undo${history.undo > 0 ? ` — ${history.undo} step${history.undo === 1 ? "" : "s"}` : ""}`}
              hotkey="⌘Z"
            >
              <Button
                variant="outline"
                size="icon-sm"
                onClick={onUndo}
                aria-label="Undo"
                disabled={history.undo === 0}
              >
                <Undo2 />
              </Button>
            </HotkeyTip>
            <HotkeyTip
              label={`Redo${history.redo > 0 ? ` — ${history.redo} step${history.redo === 1 ? "" : "s"}` : ""}`}
              hotkey="⌘⇧Z"
            >
              <Button
                variant="outline"
                size="icon-sm"
                onClick={onRedo}
                aria-label="Redo"
                disabled={history.redo === 0}
              >
                <Redo2 />
              </Button>
            </HotkeyTip>
          </ButtonGroup>

          <Separator orientation="vertical" className="mx-1 h-5" />

          <ButtonGroup>
            <HotkeyTip label="Zoom out" hotkey="−">
              <Button
                variant="outline"
                size="icon-sm"
                onClick={() => zoomAtViewportCenter({ factor: 1 / 1.1 })}
                aria-label="Zoom out"
              >
                <Minus />
              </Button>
            </HotkeyTip>
            <HotkeyTip label="Reset zoom" hotkey="0">
              <Button
                variant="outline"
                size="sm"
                onClick={onZoomReset}
                className="min-w-[3rem] tabular-nums text-muted-foreground"
              >
                {Math.round(canvasZoom * 100)}%
              </Button>
            </HotkeyTip>
            <HotkeyTip label="Zoom in" hotkey="+">
              <Button
                variant="outline"
                size="icon-sm"
                onClick={() => zoomAtViewportCenter({ factor: 1.1 })}
                aria-label="Zoom in"
              >
                <Plus />
              </Button>
            </HotkeyTip>
          </ButtonGroup>

          <Separator orientation="vertical" className="mx-1 h-5" />

          {backend.capabilities.publish ? (
            <HotkeyTip label="Publish this board as a share link">
              <Button variant="outline" size="sm" data-hint="publish" onClick={onPublish}>
                <Share2 />
                <span className="max-xl:sr-only">Publish</span>
              </Button>
            </HotkeyTip>
          ) : null}

          <SettingsMenu />
        </div>
      </header>
    </TooltipProvider>
  );
}

function SearchButton() {
  const setSearchOpen = useCanvas((s) => s.setSearchOpen);
  return (
    <HotkeyTip label="Search boards, screens & text" hotkey="⌘K">
      <Button
        variant="outline"
        size="icon-sm"
        onClick={() => setSearchOpen(true)}
        aria-label="Search"
      >
        <Search />
      </Button>
    </HotkeyTip>
  );
}

function MarkupToggle() {
  const visible = useCanvas((s) => s.markupVisible);
  const setVisible = useCanvas((s) => s.setMarkupVisible);
  return (
    <HotkeyTip label={visible ? "Hide notes + comments" : "Show notes + comments"}>
      <Button
        variant="outline"
        size="icon-sm"
        onClick={() => setVisible(!visible)}
        aria-label={visible ? "Hide notes and comments" : "Show notes and comments"}
      >
        {visible ? <Eye /> : <EyeOff />}
      </Button>
    </HotkeyTip>
  );
}
