import { z } from "zod";

/**
 * The browser init wizard's contract with the setup server `velloo init`
 * runs before any design exists. The server reads the app and writes the
 * design; the page only asks. Every path the page sends is resolved and
 * checked by the server — a body naming somewhere else is refused, not
 * followed.
 */

export const InitGoalSchema = z.enum([
  "setup",
  "redesign-screen",
  "redesign-component",
  "custom",
  "sketchbook",
  "capture-site",
  "sample",
  "blank",
]);
export type InitGoal = z.infer<typeof InitGoalSchema>;

export const InitStorageSchema = z.enum(["repository", "external", "custom"]);
export type InitStorage = z.infer<typeof InitStorageSchema>;

const InitRouteSchema = z.object({
  id: z.string(),
  name: z.string(),
  routePath: z.string(),
  /** The app it belongs to, relative to the app root, in a repo with several. */
  app: z.string().optional(),
});
export type InitRoute = z.infer<typeof InitRouteSchema>;

/** What the server read about the app the design will match. */
const InitAppSchema = z.object({
  /** UI code was found to read. Without it only the self-contained starts are offered. */
  found: z.boolean(),
  /** The library the design will be made of, as the app settles it. */
  library: z.object({ id: z.string(), label: z.string() }),
  /** One line on why that library, for the person to check. */
  libraryNote: z.string(),
  /** The UI library as found in the app, when there is one ("Material UI", "Mantine"). */
  uiLibrary: z.string().optional(),
  tailwind: z.number().int().optional(),
  /** The stylesheet the theme is read from, relative to the app root. */
  themeSource: z.string().optional(),
  /**
   * A DESIGN.md whose colors can theme the design. `recommended` is false when
   * it names few of the color roles and the app's stylesheet covers them better.
   */
  designMd: z
    .object({
      /** Relative to the app root. */
      path: z.string(),
      system: z.string(),
      mapped: z.number().int(),
      total: z.number().int(),
      recommended: z.boolean(),
    })
    .optional(),
  routes: z.array(InitRouteSchema),
});
export type InitApp = z.infer<typeof InitAppSchema>;

const InitGoalOptionSchema = z.object({
  value: InitGoalSchema,
  label: z.string(),
  hint: z.string(),
});

/** One way to connect an agent: its config for every project, or this project's. */
const InitAgentScopeSchema = z.object({
  /** The id `velloo connect` knows it by. */
  id: z.string(),
  /** Already carries Velloo, so there is nothing to do. */
  wired: z.boolean(),
});

/** An agent Velloo can be connected to outside the canvas (its own terminal or editor). */
const InitAgentOptionSchema = z.object({
  label: z.string(),
  /** Installed on this computer. */
  detected: z.boolean(),
  global: InitAgentScopeSchema.optional(),
  project: InitAgentScopeSchema.optional(),
});
export type InitAgentOption = z.infer<typeof InitAgentOptionSchema>;

export const InitStateSchema = z.object({
  /** The directory init ran in: the design and its listing go here. */
  launchRoot: z.string(),
  /** The app the design matches — the launch root, or an app inside it. */
  appRoot: z.string(),
  /**
   * The apps inside the launch root, when it is not one itself (a monorepo
   * root). The person picks one; empty when there is nothing to pick.
   */
  apps: z.array(z.object({ dir: z.string(), rel: z.string() })),
  app: InitAppSchema,
  /** A design this directory already has. */
  existing: z.object({ name: z.string(), folder: z.string() }).optional(),
  /**
   * The new design goes beside another, so it is named on the page, and in
   * the repository its folder follows the name.
   */
  secondDesign: z.boolean().optional(),
  /** Where the design goes was chosen on the command line; the page doesn't ask. */
  fixed: z.object({ storage: InitStorageSchema, folder: z.string() }).optional(),
  /**
   * The libraries to choose from — offered only when there is no app to settle
   * it, since an app's own library is never asked.
   */
  libraries: z.array(z.object({ id: z.string(), label: z.string(), hint: z.string() })),
  storage: z.object({
    /** The in-repo folder, shown relative to the launch root ("velloo"). */
    repository: z.string(),
    /** Where Velloo-managed designs are kept, for display. */
    external: z.string(),
  }),
  /** A name for the design, from the app. */
  suggestedName: z.string(),
  goals: z.array(InitGoalOptionSchema),
  agents: z.array(InitAgentOptionSchema),
  /**
   * This repository already answered whether agents may send Velloo product
   * feedback, so the cloud step doesn't ask again.
   */
  feedbackAnswered: z.boolean(),
});
export type InitState = z.infer<typeof InitStateSchema>;

const PlaceSchema = {
  appRoot: z.string().min(1).max(4096),
  storage: InitStorageSchema,
  /** For `custom`: a folder path relative to the launch root, or absolute. */
  folder: z.string().max(4096).optional(),
  name: z.string().max(200).optional(),
};

/** Is this place free for a new design? */
export const InitCheckBodySchema = z.strictObject(PlaceSchema);
export type InitCheckBody = z.infer<typeof InitCheckBodySchema>;

export const InitPlaceSchema = z.object({
  /** Where the design would go, as the page shows it. */
  folder: z.string(),
  /**
   * Outside the repository: recorded on this computer only, so it can't
   * connect agents with project configs, which would live in the checkout.
   */
  local: z.boolean(),
  problem: z.string().optional(),
});
export type InitPlace = z.infer<typeof InitPlaceSchema>;

export const InitCreateBodySchema = z.strictObject({
  ...PlaceSchema,
  goal: InitGoalSchema,
  /** For `redesign-screen`: one of the app's routes, by id … */
  routeId: z.string().max(500).optional(),
  /** … or one named, which the app has (found by the agent) … */
  screenName: z.string().max(200).optional(),
  /** … or doesn't have yet: `screenName` is a new page's. */
  newPage: z.boolean().optional(),
  /**
   * Explore the start in a sketchbook: a page, something new, a component or
   * the pages captured. The `sketchbook` goal (no app) always is one.
   */
  sketchbook: z.boolean().optional(),
  /** For a sketchbook on something the app has: `layout` keeps its palette and type, `custom` changes what `changes` says. */
  sketchbookScope: z.enum(["all", "layout", "custom"]).optional(),
  changes: z.string().max(2000).optional(),
  component: z.string().max(2000).optional(),
  request: z.string().max(10_000).optional(),
  captureUrl: z.string().max(2000).optional(),
  /** One of `InitState.libraries`; ignored when the app settles the library. */
  library: z.string().max(100).optional(),
  /** Follow the app's DESIGN.md for the theme, when there is one. */
  useDesignMd: z.boolean().optional(),
  /** Agents to connect outside the canvas: `global` or `project` ids from `InitState.agents`. */
  agents: z.array(z.string().max(100)).max(20),
  /**
   * Let agents send Velloo product feedback. It needs a Velloo Cloud account,
   * so the server ignores it unless this computer is signed in.
   */
  feedback: z.strictObject({ enabled: z.boolean(), contactOk: z.boolean() }).optional(),
});
export type InitCreateBody = z.infer<typeof InitCreateBodySchema>;

export const InitCreatedSchema = z.object({
  name: z.string(),
  folder: z.string(),
  /**
   * What the agent is asked to do first — set the design up for the app, then
   * the start the person chose. Absent when there is nothing to ask (the sample).
   */
  prompt: z.string().optional(),
  /** The agent sets the design up for the app before anything else. */
  setup: z.boolean(),
});
export type InitCreated = z.infer<typeof InitCreatedSchema>;

export const InitModelsBodySchema = z.strictObject({ provider: z.string().max(100) });

/** The models an agent offers, read from a session started for the purpose. */
export const InitModelsSchema = z.object({
  models: z.array(
    z.object({ id: z.string(), label: z.string(), description: z.string().optional() }),
  ),
  /** The model the agent would run on as things are. */
  model: z.string().optional(),
});
export type InitModels = z.infer<typeof InitModelsSchema>;

/**
 * Open the canvas. Naming a provider starts that agent in the canvas's Agent
 * tab, on `prompt` — the first task as the person left it — and on `model`
 * when they picked one.
 */
export const InitOpenBodySchema = z.strictObject({
  provider: z.string().max(100).optional(),
  model: z.string().max(200).optional(),
  prompt: z.string().max(100_000).optional(),
});
export type InitOpenBody = z.infer<typeof InitOpenBodySchema>;

/**
 * The browser window the setup page opens on a `capture-site` start, before
 * the canvas: the person signs in and captures pages there, and the agent's
 * first task then names what was captured instead of asking for a capture.
 */
export const InitCaptureSchema = z.object({
  /** `unavailable`: no browser window could be opened; `problem` says why. */
  state: z.enum(["open", "done", "unavailable"]),
  /** The page the window is on, while it is open. */
  currentUrl: z.string().optional(),
  captured: z.array(z.object({ id: z.string(), url: z.string(), title: z.string() })),
  problem: z.string().optional(),
});
export type InitCapture = z.infer<typeof InitCaptureSchema>;
