/**
 * Does the cloud draw this design the way the local canvas does? After an
 * upload, setup renders a few sample screens both ways — locally with the
 * repository, and in the cloud from what was just uploaded — and compares the
 * pictures. Differences are reported, not hidden: a component the bundle
 * couldn't carry, a Tailwind utility only the app's own config defines, a font
 * that never uploaded.
 */
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { cloudFetch } from "@velloo/protocol";
import { captureUrlScreenshot, diffPngs, screenshotBuffer, sideBySidePng } from "@velloo/renderer";
import type { Screen } from "@velloo/schema";
import { orderedBoards, renderFrame, themeByName } from "@velloo/server";
import { z } from "zod";
import { withAssetServer } from "../asset-server.ts";
import { loadPipeline } from "../render-pipeline.ts";
import type { CloudTarget } from "./client.ts";

const VIEWPORT = { w: 1280, h: 800 };
const SAMPLES = 3;

interface FidelityScreen {
  screenId: string;
  name: string;
  /** Share of pixels that differ, 0–1. */
  changedRatio: number;
  /** Side-by-side local │ cloud picture, written for a person to look at. */
  comparePath: string;
}

export type FidelityReport =
  { ran: true; screens: FidelityScreen[] } | { ran: false; reason: string };

const FrameTokenSchema = z.object({
  token: z.string(),
  base: z.string(),
  headVersionId: z.string().nullable(),
});

/** Screens worth comparing: the default board's, those that mount the app's own components first. */
async function sampleScreens(
  pipeline: Awaited<ReturnType<typeof loadPipeline>>,
): Promise<Screen[]> {
  const ids = new Set<string>();
  for (const [, board] of orderedBoards(pipeline.design)) {
    for (const frame of board.frames) ids.add(frame.screen);
  }
  for (const id of pipeline.design.screens.keys()) ids.add(id);
  const screens = [...ids].flatMap((id) => {
    const screen = pipeline.design.screens.get(id);
    return screen ? [screen] : [];
  });
  const theme = themeByName(pipeline.design);
  const mounting: Screen[] = [];
  const rest: Screen[] = [];
  for (const screen of screens) {
    if (mounting.length >= SAMPLES) break;
    ((await pipeline.capture.forScreen(screen, theme, false)) ? mounting : rest).push(screen);
  }
  return [...mounting, ...rest].slice(0, SAMPLES);
}

/**
 * Leaves the shared capture browser open: from the canvas this runs inside the
 * daemon, whose own captures use it. A command closes it when it is done.
 */
export async function checkCloudFidelity(
  root: string,
  cloud: CloudTarget,
  designId: string,
): Promise<FidelityReport> {
  const minted = await cloudFetch(
    `${cloud.url}/v1/cloud-designs/${encodeURIComponent(designId)}/frame-token`,
    FrameTokenSchema,
    { operation: "opening the cloud design's frames", token: cloud.token, method: "POST" },
  );
  if (!minted.ok) return { ran: false, reason: "the cloud couldn't open the design's frames" };
  const { token, base, headVersionId } = minted.value;
  if (!headVersionId) return { ran: false, reason: "the cloud design has no version yet" };

  const pipeline = await loadPipeline(root);
  const screens = await sampleScreens(pipeline);
  const theme = themeByName(pipeline.design);
  const outDir = join(root, ".design", "cache", "cloud-fidelity");
  await mkdir(outDir, { recursive: true });
  const ctx = {
    folder: pipeline.design,
    providers: pipeline.providers,
    defaultProvider: pipeline.defaultProvider,
    broadcast: () => undefined,
  };

  try {
    const live = await pipeline.liveModule();
    return await withAssetServer(
      root,
      live.code,
      async (baseHref) => {
        const out: FidelityScreen[] = [];
        for (const screen of screens) {
          const canvasBundle = await pipeline.capture.forScreen(screen, theme, false);
          const html = await renderFrame(ctx, {
            screen,
            theme,
            dark: false,
            viewport: VIEWPORT,
            snapshotCss: pipeline.snapshotCss,
            nonce: crypto.randomUUID(),
            appCss: await pipeline.capture.appCss(screen),
            baseHref,
            ...(canvasBundle ? { canvasBundle } : {}),
          });
          const local = await screenshotBuffer({ html, viewport: VIEWPORT });
          const url = `${base}/${headVersionId}/frame/${encodeURIComponent(screen.id)}?w=${VIEWPORT.w}&h=${VIEWPORT.h}&ft=${encodeURIComponent(token)}`;
          const remote = (await captureUrlScreenshot({ url, viewport: VIEWPORT })).png;
          const diff = diffPngs(local, remote);
          const comparePath = join(outDir, `${screen.id}.png`);
          await writeFile(comparePath, sideBySidePng(local, remote));
          out.push({
            screenId: screen.id,
            name: screen.name,
            changedRatio: diff.changedRatio,
            comparePath,
          });
        }
        return { ran: true as const, screens: out };
      },
      { bundle: pipeline.capture.serve },
    );
  } catch (error) {
    return {
      ran: false,
      reason: `the screens couldn't be captured (${error instanceof Error ? error.message : String(error)}). Install the capture browser with \`velloo browser install\` to compare them.`,
    };
  }
}

/** How a screen's comparison reads. */
export function fidelityVerdict(changedRatio: number): "matches" | "close" | "differs" {
  if (changedRatio <= 0.01) return "matches";
  if (changedRatio <= 0.05) return "close";
  return "differs";
}
