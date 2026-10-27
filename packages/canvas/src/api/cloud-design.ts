import type {
  CloudSetupOutcome,
  CloudSetupPreview,
  StartCloudSetupBody,
} from "@velloo/protocol/cloud-design";
import { getJson } from "./discovery.ts";
import { requestJson } from "./http.ts";

/**
 * "Design in the cloud": what setup would upload, and starting it. The plan
 * builds the app's components for the browser, so a preview takes seconds.
 */
export const cloudDesign = {
  preview: (): Promise<CloudSetupPreview> =>
    getJson("/api/cloud-design/setup", "cloudDesign.preview"),
  start: (body: StartCloudSetupBody): Promise<CloudSetupOutcome> =>
    requestJson("POST", "/api/cloud-design/setup", body),
};
