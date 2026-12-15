import type { GenerateSketchbookBody, ImageModel, IntentPrice } from "@velloo/protocol";
import { type SketchbookFile, sketchbookDrawPlan } from "@velloo/schema";
import type { CloudAuth } from "../cloud.ts";
import {
  describeGenerateFailure,
  fetchImageModels,
  fetchSketchbookKinds,
} from "../cloud-generate.ts";
import { PROMPTED_KINDS } from "./prompts.ts";

/**
 * What the cloud would draw for a sketchbook and what each image costs, so a
 * price can be said before a draw rather than after it.
 */
export interface SketchbookOffer {
  kinds: IntentPrice[];
  models: ImageModel[];
  /** The cloud's default model per kind. */
  defaults: Record<string, string>;
  /** Why nothing can be drawn now: signed out, or the cloud didn't answer. */
  problem?: string;
  signedOut?: boolean;
}

export async function fetchSketchbookOffer(cloud: CloudAuth | undefined): Promise<SketchbookOffer> {
  if (!cloud?.url) {
    const { kinds } = await fetchSketchbookKinds(undefined, PROMPTED_KINDS);
    return {
      kinds,
      models: [],
      defaults: {},
      problem: "Not signed in to Velloo.",
      signedOut: true,
    };
  }
  const [{ kinds }, models] = await Promise.all([
    fetchSketchbookKinds(cloud, PROMPTED_KINDS),
    fetchImageModels(cloud),
  ]);
  if (models.ok) return { kinds, models: models.value.models, defaults: models.value.defaults };
  // A cloud from before it listed models still draws, on its own defaults at the kinds' prices.
  if (models.error.kind === "HttpFailure" && models.error.status === 404) {
    return { kinds, models: [], defaults: {} };
  }
  return {
    kinds,
    models: [],
    defaults: {},
    problem: describeGenerateFailure(models.error),
    ...(models.error.kind === "LoggedOut" ? { signedOut: true } : {}),
  };
}

/** The model an image of `kind` is drawn on: the one asked for, the person's pick, the cloud's default. */
function modelFor(
  offer: SketchbookOffer,
  sketchbook: Pick<SketchbookFile, "models">,
  kind: string,
  asked?: string,
): ImageModel | undefined {
  const id = asked ?? sketchbook.models[kind] ?? offer.defaults[kind];
  return offer.models.find((m) => m.id === id);
}

/** One image of `kind`, in micros; undefined when the cloud hasn't said. */
export function imagePrice(
  offer: SketchbookOffer,
  sketchbook: Pick<SketchbookFile, "models">,
  kind: string,
  asked?: string,
): number | undefined {
  const model = modelFor(offer, sketchbook, kind, asked);
  if (model) return model.priceMicros;
  // A model was named that the cloud doesn't list: its price isn't the kind's.
  if (asked ?? sketchbook.models[kind]) return undefined;
  const listed = offer.kinds.find((k) => k.intent === kind)?.priceMicros;
  return listed && listed > 0 ? listed : undefined;
}

/** What a draw would cost and how many images it makes; `micros` undefined when a price is unknown. */
export function drawQuote(
  offer: SketchbookOffer,
  sketchbook: SketchbookFile,
  body: GenerateSketchbookBody,
): { images: number; micros: number | undefined } {
  const plan = sketchbookDrawPlan(sketchbook, body);
  const images = plan.directions.length * plan.count;
  const each = imagePrice(offer, sketchbook, body.kind, body.model);
  return { images, micros: each === undefined ? undefined : each * images };
}
