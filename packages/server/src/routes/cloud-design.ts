import {
  type CloudSetupOutcome,
  type CloudSetupPreview,
  type StartCloudSetupBody,
  StartCloudSetupBodySchema,
} from "@velloo/protocol/cloud-design";
import { Hono } from "hono";

/**
 * "Design in the cloud" for the canvas: preview what setup would upload, then
 * start it. The CLI provides the work (it owns the credential and the cloud
 * transport); without it, the preview says unavailable.
 */
export interface CanvasCloudSetup {
  preview(folderRoot: string): Promise<CloudSetupPreview>;
  start(
    folderRoot: string,
    body: StartCloudSetupBody,
  ): Promise<
    | { ok: true; outcome: CloudSetupOutcome }
    | { ok: false; status: 400 | 401 | 403 | 409 | 502; message: string }
  >;
}

export function createCloudSetupRouter(rootFor: () => string, setup?: CanvasCloudSetup): Hono {
  const app = new Hono();

  app.get("/setup", async (c) => {
    if (!setup) return c.json({ state: "unavailable" } satisfies CloudSetupPreview);
    return c.json(await setup.preview(rootFor()));
  });

  app.post("/setup", async (c) => {
    if (!setup) return c.json({ error: "this server can't reach velloo cloud" }, 503);
    const body = StartCloudSetupBodySchema.safeParse(await c.req.json().catch(() => ({})));
    if (!body.success) return c.json({ error: "a setup needs its plan and the terms answer" }, 400);
    const result = await setup.start(rootFor(), body.data);
    if (!result.ok) return c.json({ error: result.message }, result.status);
    return c.json(result.outcome);
  });

  return app;
}
