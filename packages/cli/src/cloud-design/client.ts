/**
 * velloo-cloud's cloud-design endpoints, for `velloo cloud setup` and the
 * canvas. Results, not throws, like `cloud-upload.ts`: every failure renders
 * through `describeCloudError`.
 */
import { type CloudError, cloudFetch } from "@velloo/protocol";
import {
  type CloudDesignTermsStatus,
  CloudDesignTermsStatusSchema,
  type CreateCloudDesignBody,
  type CreateCloudDesignResponse,
  CreateCloudDesignResponseSchema,
} from "@velloo/protocol/cloud-design";
import type { Result } from "@velloo/result";

export interface CloudTarget {
  /** velloo-cloud base URL, normalized. */
  url: string;
  token: string;
}

const TIMEOUT_MS = 30_000;

const query = (organizationId?: string) =>
  organizationId ? `?organizationId=${encodeURIComponent(organizationId)}` : "";

export function getCloudDesignTerms(
  cloud: CloudTarget,
  organizationId?: string,
): Promise<Result<CloudDesignTermsStatus, CloudError>> {
  return cloudFetch(
    `${cloud.url}/v1/cloud-design/terms${query(organizationId)}`,
    CloudDesignTermsStatusSchema,
    { operation: "reading the cloud design terms", token: cloud.token, timeoutMs: TIMEOUT_MS },
  );
}

export function acceptCloudDesignTerms(
  cloud: CloudTarget,
  version: string,
  organizationId?: string,
): Promise<Result<CloudDesignTermsStatus, CloudError>> {
  return cloudFetch(`${cloud.url}/v1/cloud-design/terms/accept`, CloudDesignTermsStatusSchema, {
    operation: "accepting the cloud design terms",
    token: cloud.token,
    timeoutMs: TIMEOUT_MS,
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ version, ...(organizationId ? { organizationId } : {}) }),
  });
}

export function createCloudDesign(
  cloud: CloudTarget,
  body: CreateCloudDesignBody,
): Promise<Result<CreateCloudDesignResponse, CloudError>> {
  return cloudFetch(`${cloud.url}/v1/cloud-designs`, CreateCloudDesignResponseSchema, {
    operation: "setting up the cloud design",
    token: cloud.token,
    timeoutMs: TIMEOUT_MS,
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}
