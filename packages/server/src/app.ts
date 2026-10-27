import { HOST_FILES_PREFIX } from "@velloo/renderer";
import { Hono } from "hono";
import { activityLog } from "./activity.ts";
import type { AgentSessionManager } from "./agent/sessions.ts";
import type { CanvasAuth, CloudAuth } from "./cloud.ts";
import type { DesignFolder } from "./design-folder.ts";
import type { CanvasBundler } from "./live/canvas-bundler.ts";
import type { LiveBundler } from "./live/component-bundler.ts";
import { LocalCommentsService } from "./local-comments.ts";
import type { MutationContext } from "./mutations/index.ts";
import type { PublishRequests } from "./publish-request.ts";
import type { PublishRunner } from "./publish-run.ts";
import { createAgentRouter } from "./routes/agent.ts";
import { createAssetsRouter } from "./routes/assets.ts";
import { createAuthRouter } from "./routes/auth.ts";
import { createCanvasRouter, createLiveRouter } from "./routes/bundles.ts";
import { createCapturesRouter } from "./routes/captures.ts";
import { type CanvasCloudSetup, createCloudSetupRouter } from "./routes/cloud-design.ts";
import { createCommentsRouter } from "./routes/comments.ts";
import {
  createBoardRouter,
  createComponentsRouter,
  createConfigRouter,
  createDesignRouter,
  createScreenRouter,
  createSnippetsRouter,
} from "./routes/design.ts";
import { createDesignLanguageRouter } from "./routes/design-language.ts";
import { createExportRouter } from "./routes/export.ts";
import { createFeedbackRouter } from "./routes/feedback.ts";
import { hostFilesFetch } from "./routes/host-files.ts";
import { createAnnotationsRouter, createNotesRouter } from "./routes/markup.ts";
import { createMutateRouter } from "./routes/mutate.ts";
import { createPreflightRouter } from "./routes/preflight.ts";
import { createPrefsRouter } from "./routes/prefs.ts";
import { createPublishRouter } from "./routes/publish.ts";
import { createRenderRouter } from "./routes/render.ts";
import { createRepoRouter } from "./routes/repo.ts";
import { createSearchRouter } from "./routes/search.ts";
import { type AppRoutes, createSketchbookRouter } from "./routes/sketchbook.ts";
import { createThemeRouter } from "./routes/theme.ts";
import { createUndoRouter } from "./routes/undo.ts";
import { createUpdatesRouter } from "./routes/updates.ts";
import { localOnlyMiddleware } from "./security.ts";
import type { TailwindJit } from "./styles/tailwind-jit.ts";
import type { CanvasUpdates } from "./updates.ts";

/**
 * Build the Hono app. WS upgrade and static SPA serving are attached at
 * server bind time (in index.ts) since they need the Bun runtime.
 */
export function createApp(
  ctxFor: () => MutationContext,
  jit: TailwindJit,
  bundler: LiveBundler,
  canvasBundler: CanvasBundler,
  auth?: CanvasAuth,
  publish?: PublishRunner,
  cloud?: CloudAuth,
  comments?: LocalCommentsService,
  updates?: CanvasUpdates,
  agents?: AgentSessionManager,
  appRoutes?: AppRoutes,
  publishRequests?: PublishRequests,
  cloudSetup?: CanvasCloudSetup,
): Hono {
  const app = new Hono();
  const folder: () => DesignFolder = () => ctxFor().folder;

  // The daemon is unauthenticated and loopback-bound; reject anything that
  // isn't a genuinely local request so a browser page (cross-origin POST or
  // DNS-rebinding) can't drive the API. See security.ts.
  app.use("*", localOnlyMiddleware());
  // Identity, not just liveness: `ensureDaemon` confirms a process answering
  // on a port is *our* daemon for *this* folder before attaching to it.
  app.get("/api/health", (c) =>
    c.json({ ok: true, app: "velloo", root: ctxFor().folder.root, pid: process.pid }),
  );
  // Recent agent/canvas activity — the bounded in-memory log the canvas
  // backfills from on open; live entries ride the WS as `activity` events.
  app.get("/api/activity", (c) => c.json({ events: activityLog(ctxFor().folder.root) }));
  app.route("/api/design", createDesignRouter(ctxFor));
  app.route("/api/config", createConfigRouter(ctxFor));
  app.route("/api/screen", createScreenRouter(folder));
  app.route("/api/board", createBoardRouter(folder));
  app.route("/api/snippets", createSnippetsRouter(folder));
  app.route("/api/search", createSearchRouter(folder));
  app.route("/api/captures", createCapturesRouter(folder));
  app.route("/api/comments", createCommentsRouter(comments ?? new LocalCommentsService(ctxFor)));
  app.route("/api/assets", createAssetsRouter(folder, cloud));
  app.route("/api/agent", createAgentRouter(agents));
  app.route("/api/render", createRenderRouter(ctxFor, jit, bundler, canvasBundler));
  const hostFiles = hostFilesFetch(() => folder().root);
  app.get(`${HOST_FILES_PREFIX}/*`, (c) => hostFiles(c.req.raw) ?? c.notFound());
  app.route("/api/export", createExportRouter(ctxFor, jit, bundler, canvasBundler));
  app.route("/api/preflight", createPreflightRouter(ctxFor));
  app.route("/api/live", createLiveRouter(bundler));
  app.route(
    "/api/canvas",
    createCanvasRouter(canvasBundler, () => ctxFor().folder.config.defaultLibrary),
  );
  app.route("/api/components", createComponentsRouter(ctxFor, canvasBundler));
  app.route("/api/repo", createRepoRouter(ctxFor, canvasBundler));
  app.route("/api/mutate", createMutateRouter(ctxFor));
  app.route("/api/theme", createThemeRouter(ctxFor));
  app.route("/api/design-language", createDesignLanguageRouter(ctxFor));
  app.route("/api/sketchbook", createSketchbookRouter(ctxFor, cloud, appRoutes));
  app.route("/api/annotations", createAnnotationsRouter(ctxFor));
  app.route("/api/notes", createNotesRouter(ctxFor));
  app.route("/api/auth", createAuthRouter(auth));
  app.route("/api/publish", createPublishRouter(publish, publishRequests));
  app.route(
    "/api/cloud-design",
    createCloudSetupRouter(() => ctxFor().folder.root, cloudSetup),
  );
  app.route("/api/updates", createUpdatesRouter(updates));
  app.route("/api/prefs", createPrefsRouter());
  app.route(
    "/api/feedback",
    createFeedbackRouter(cloud, () => ctxFor().folder.config.toolVersion),
  );
  app.route(
    "/api/undo",
    createUndoRouter(folder, (e) => ctxFor().broadcast(e)),
  );

  return app;
}
