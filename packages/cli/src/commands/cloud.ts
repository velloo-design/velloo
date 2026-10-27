import { confirm, isCancel } from "@clack/prompts";
import type { CloudSetupManifest } from "@velloo/protocol/cloud-design";
import { defineCommand } from "citty";
import pc from "picocolors";
import { defaultCloudUrl } from "../cloud.ts";
import { loadCredential, normalizeCloudUrl } from "../cloud-credentials.ts";
import type { CloudTarget } from "../cloud-design/client.ts";
import {
  type CloudSetupPlan,
  describeCloudSetupError,
  planCloudSetup,
  runCloudSetup,
} from "../cloud-design/setup.ts";
import { DESIGN_ARG_DESCRIPTION, resolveDesign } from "../design.ts";
import { fail } from "../fail.ts";

const CLOUD_ARGS = {
  url: {
    type: "string",
    description: "velloo-cloud base URL (default: $VELLOO_CLOUD_URL or the built-in default)",
  },
  token: {
    type: "string",
    description:
      "velloo-cloud access token (default: $VELLOO_CLOUD_TOKEN, else your `velloo login`)",
  },
} as const;

async function cloudTarget(
  cmd: string,
  args: { url?: string | undefined; token?: string | undefined },
): Promise<CloudTarget> {
  const url = args.url ? normalizeCloudUrl(args.url) : defaultCloudUrl();
  const token = args.token ?? process.env.VELLOO_CLOUD_TOKEN ?? (await loadCredential(url))?.token;
  if (!token)
    fail(cmd, "not logged in. Run `velloo login` (or pass --token / VELLOO_CLOUD_TOKEN).");
  return { url, token };
}

const kb = (bytes: number) =>
  bytes >= 1024 * 1024
    ? `${(bytes / 1024 / 1024).toFixed(1)} MB`
    : `${Math.max(1, Math.round(bytes / 1024))} KB`;

const KIND_LABEL: Record<CloudSetupManifest["entries"][number]["kind"], string> = {
  design: "Design folder: screens, boards, snippets, theme",
  asset: "Design folder: images and fonts",
  bundle: "Your components, built for the browser",
  catalog: "Your components' names and props",
  style: "Your app's global stylesheet",
  rules: "Design rules (DESIGN.md)",
};

/** What setup would upload, as a person reads it before agreeing. */
function describeManifest(plan: CloudSetupPlan, everyFile: boolean): string {
  const m = plan.manifest;
  const lines = [
    `${pc.bold("What will be uploaded")} (${m.entries.length} files, ${kb(m.totalBytes)}):`,
  ];
  for (const [kind, label] of Object.entries(KIND_LABEL)) {
    const of = m.entries.filter((e) => e.kind === kind);
    if (of.length === 0) continue;
    const bytes = of.reduce((sum, e) => sum + e.bytes, 0);
    lines.push(`  ${label}: ${of.length} file${of.length === 1 ? "" : "s"}, ${kb(bytes)}`);
    if (everyFile || (kind !== "design" && kind !== "asset")) {
      for (const e of of) lines.push(pc.dim(`      ${e.path}  ${kb(e.bytes)}`));
    }
  }
  if (m.skipped.length > 0) {
    lines.push("", `${pc.bold("Left out of the design folder")}:`);
    for (const s of m.skipped) lines.push(`  ${s.path} ${pc.dim(`(${s.reason})`)}`);
  }
  lines.push("", `${pc.bold("Never uploaded")}:`);
  for (const item of m.neverUploaded) lines.push(`  • ${item}`);
  if (m.problems.length > 0) {
    lines.push("", `${pc.bold(pc.yellow("Won't render in the cloud as it does locally"))}:`);
    for (const p of m.problems) lines.push(`  • ${p}`);
  }
  const t = plan.terms;
  lines.push(
    "",
    `${pc.bold("Cloud design terms")}: version ${t.version}, ${t.url}`,
    t.current && t.accepted
      ? pc.dim(
          `  ${t.organizationName} accepted them on ${t.accepted.acceptedAt.slice(0, 10)}${t.accepted.acceptedBy.name ? ` (${t.accepted.acceptedBy.name})` : ""}.`,
        )
      : t.accepted
        ? `  ${t.organizationName} accepted an earlier version; this one needs accepting.`
        : `  ${t.organizationName} hasn't accepted them yet.`,
  );
  if (!plan.base.commitSha) {
    lines.push(
      "",
      pc.dim(
        "The design folder has uncommitted changes, so a design pull request can't name the commit it started from. Commit first to keep that.",
      ),
    );
  }
  return lines.join("\n");
}

const setup = defineCommand({
  meta: {
    name: "setup",
    description:
      "Put a design and your app's components in velloo cloud, so people without the repository can design with them",
  },
  args: {
    design: { type: "positional", required: false, description: DESIGN_ARG_DESCRIPTION },
    ...CLOUD_ARGS,
    team: {
      type: "string",
      description: "Team to set the design up in (default: your default team)",
    },
    "accept-terms": {
      type: "string",
      description:
        "Accept this version of the cloud design terms without asking (owners and admins; for CI)",
    },
    yes: { type: "boolean", description: "Upload without asking to confirm", default: false },
    list: {
      type: "boolean",
      description: "List every design-folder file, not just a count",
      default: false,
    },
  },
  async run({ args }) {
    const root = await resolveDesign(args.design, "cloud setup");
    const cloud = await cloudTarget("cloud setup", args);
    console.log(pc.dim("velloo cloud setup: building your components for the browser…"));
    const planned = await planCloudSetup(root, cloud);
    if (!planned.ok) fail("cloud setup", describeCloudSetupError(planned.error));
    const plan = planned.value;
    console.log(`\n${pc.bold(plan.name)} → ${plan.terms.organizationName}\n`);
    console.log(describeManifest(plan, args.list));
    console.log("");

    const terms = plan.terms;
    let acceptTerms = false;
    if (!terms.current) {
      if (!terms.canAccept) {
        fail(
          "cloud setup",
          `${terms.organizationName} hasn't accepted the cloud design terms (version ${terms.version}), and only its owner or an admin can. Ask one of them to run setup or accept at ${terms.url}.`,
        );
      }
      const given = args["accept-terms"];
      if (given !== undefined) {
        if (given !== terms.version) {
          fail(
            "cloud setup",
            `--accept-terms ${given} doesn't match the terms in force (version ${terms.version}). Review them at ${terms.url}.`,
          );
        }
        acceptTerms = true;
      } else if (!process.stdin.isTTY) {
        fail(
          "cloud setup",
          `the cloud design terms need accepting. Review them at ${terms.url}, then pass --accept-terms ${terms.version}.`,
        );
      } else {
        const answer = await confirm({
          message: `Accept the cloud design terms (version ${terms.version}) for ${terms.organizationName} and upload?`,
          initialValue: false,
        });
        if (isCancel(answer) || !answer) fail("cloud setup", "nothing was uploaded.");
        acceptTerms = true;
      }
    } else if (!args.yes) {
      if (!process.stdin.isTTY) fail("cloud setup", "pass --yes to upload without a prompt.");
      const answer = await confirm({ message: "Upload?", initialValue: false });
      if (isCancel(answer) || !answer) fail("cloud setup", "nothing was uploaded.");
    }

    const result = await runCloudSetup(plan, cloud, { acceptTerms, teamId: args.team });
    if (!result.ok) fail("cloud setup", describeCloudSetupError(result.error));
    for (const note of result.value.notes) console.log(pc.dim(`velloo cloud setup: ${note}`));
    if (result.value.acceptedTerms) {
      console.log(
        `velloo cloud setup: ${terms.organizationName} accepted the cloud design terms (version ${result.value.acceptedTerms}).`,
      );
    }
    console.log(
      `velloo cloud setup: ${result.value.created ? "set up" : "found"} ${pc.bold(result.value.design.name)} → ${result.value.design.url}`,
    );
  },
});

export default defineCommand({
  meta: { name: "cloud", description: "Design in velloo cloud with your app's components" },
  subCommands: { setup },
});
