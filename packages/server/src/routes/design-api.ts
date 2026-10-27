import { Hono } from "hono";
import type { CanvasBundler } from "../live/canvas-bundler.ts";
import type { MutationContext } from "../mutations/context.ts";
import {
  createBoardRouter,
  createComponentsRouter,
  createConfigRouter,
  createDesignRouter,
  createScreenRouter,
  createSnippetsRouter,
} from "./design.ts";
import { createDesignLanguageRouter } from "./design-language.ts";
import { createAnnotationsRouter, createNotesRouter } from "./markup.ts";
import { createMutateRouter } from "./mutate.ts";
import { createSearchRouter } from "./search.ts";
import { createThemeRouter, type LookFromSketchbook } from "./theme.ts";

/**
 * The canvas's design API: reading the design and every edit to it, over
 * velloo's validated mutations. The daemon mounts this, and so does any other
 * host that serves the canvas (Velloo cloud, behind its own auth and version
 * handling) — one set of routes, so a canvas edit means the same thing
 * wherever the design lives. Nothing here needs the repository, a browser or
 * the filesystem beyond what the folder's own store and reader provide.
 */
export function createDesignApi(
  ctxFor: () => MutationContext,
  opts: {
    canvasBundler?: CanvasBundler | undefined;
    lookFromSketchbook?: LookFromSketchbook | undefined;
  } = {},
): Hono {
  const app = new Hono();
  const folder = () => ctxFor().folder;
  app.route("/api/design", createDesignRouter(ctxFor));
  app.route("/api/config", createConfigRouter(ctxFor));
  app.route("/api/screen", createScreenRouter(folder));
  app.route("/api/board", createBoardRouter(folder));
  app.route("/api/snippets", createSnippetsRouter(folder));
  app.route("/api/search", createSearchRouter(folder));
  app.route("/api/components", createComponentsRouter(ctxFor, opts.canvasBundler));
  app.route("/api/mutate", createMutateRouter(ctxFor));
  app.route("/api/theme", createThemeRouter(ctxFor, opts));
  app.route("/api/design-language", createDesignLanguageRouter(ctxFor));
  app.route("/api/annotations", createAnnotationsRouter(ctxFor));
  app.route("/api/notes", createNotesRouter(ctxFor));
  return app;
}
