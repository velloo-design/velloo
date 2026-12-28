import { confirm, isCancel } from "@clack/prompts";
import type { CloudSetupManifest } from "@velloo/protocol/cloud-design";
import { closePooledBrowser } from "@velloo/renderer";
import { defineCommand } from "citty";
import pc from "picocolors";
import { defaultCloudUrl } from "../cloud.ts";
import { loadCredential, normalizeCloudUrl } from "../cloud-credentials.ts";
import type { CloudTarget } from "../cloud-design/client.ts";
import { fidelityVerdict } from "../cloud-design/fidelity.ts";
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
  bytes === 0
    ? "0 KB"
    : bytes >= 1024 * 1024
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

interface SetupArgs {
  design?: string | undefined;
  url?: string | undefined;
  token?: string | undefined;
  team?: string | undefined;
  "accept-terms"?: string | undefined;
  yes?: boolean | undefined;
  list?: boolean | undefined;
  "no-fidelity"?: boolean | undefined;
}

/**
 * `setup` and `sync` are one flow. `sync` is setup for CI: it never asks,
 * prints only what changed, and refreshes the cloud design from the commit it
 * runs on — the component kit always, the design folder unless people have
 * edited the design in the cloud since.
 */
async function runSetup(cmd: "cloud setup" | "cloud sync", args: SetupArgs): Promise<void> {
  const interactive = cmd === "cloud setup";
  const root = await resolveDesign(args.design, cmd);
  const cloud = await cloudTarget(cmd, args);
  if (interactive) console.log(pc.dim(`velloo ${cmd}: building your components for the browser…`));
  const planned = await planCloudSetup(root, cloud);
  if (!planned.ok) fail(cmd, describeCloudSetupError(planned.error));
  const plan = planned.value;
  if (interactive) {
    console.log(`\n${pc.bold(plan.name)} → ${plan.terms.organizationName}\n`);
    console.log(describeManifest(plan, args.list ?? false));
    console.log("");
  }
  if (plan.kit.failures.length > 0) {
    fail(cmd, describeCloudSetupError({ kind: "KitFailed", failures: plan.kit.failures }));
  }

  const terms = plan.terms;
  let acceptTerms = false;
  if (!terms.current) {
    if (!terms.canAccept) {
      fail(
        cmd,
        `${terms.organizationName} hasn't accepted the cloud design terms (version ${terms.version}), and only its owner or an admin can. Ask one of them to run \`velloo cloud setup\` or accept at ${terms.url}.`,
      );
    }
    const given = args["accept-terms"];
    if (given !== undefined) {
      if (given !== terms.version) {
        fail(
          cmd,
          `--accept-terms ${given} doesn't match the terms in force (version ${terms.version}). Review them at ${terms.url}.`,
        );
      }
      acceptTerms = true;
    } else if (!interactive || !process.stdin.isTTY) {
      fail(
        cmd,
        `the cloud design terms (version ${terms.version}) need accepting. Review them at ${terms.url}, then run \`velloo cloud setup\` or pass --accept-terms ${terms.version}.`,
      );
    } else {
      const answer = await confirm({
        message: `Accept the cloud design terms (version ${terms.version}) for ${terms.organizationName} and upload?`,
        initialValue: false,
      });
      if (isCancel(answer) || !answer) fail(cmd, "nothing was uploaded.");
      acceptTerms = true;
    }
  } else if (interactive && !args.yes) {
    if (!process.stdin.isTTY) fail(cmd, "pass --yes to upload without a prompt.");
    const answer = await confirm({ message: "Upload?", initialValue: false });
    if (isCancel(answer) || !answer) fail(cmd, "nothing was uploaded.");
  }

  const result = await runCloudSetup(plan, cloud, {
    acceptTerms,
    teamId: args.team,
    fidelity: args["no-fidelity"] !== true,
  }).finally(closePooledBrowser);
  if (!result.ok) fail(cmd, describeCloudSetupError(result.error));
  const out = result.value;
  for (const note of out.notes) console.log(pc.dim(`velloo ${cmd}: ${note}`));
  if (out.acceptedTerms) {
    console.log(
      `velloo ${cmd}: ${terms.organizationName} accepted the cloud design terms (version ${out.acceptedTerms}).`,
    );
  }
  const u = out.upload;
  console.log(
    `velloo ${cmd}: uploaded ${u.uploadedFiles} file${u.uploadedFiles === 1 ? "" : "s"} (${kb(u.uploadedBytes)}); ${u.reusedFiles} already in the cloud.`,
  );
  console.log(
    `velloo ${cmd}: components ${u.kitChanged ? "updated" : "unchanged"}; design folder ${u.designChanged ? "updated" : "unchanged"}.`,
  );
  const f = out.fidelity;
  if (f.ran) {
    console.log(
      `velloo ${cmd}: compared ${f.screens.length} screen(s) rendered locally and in the cloud:`,
    );
    for (const screen of f.screens) {
      const verdict = fidelityVerdict(screen.changedRatio);
      const pct = `${(screen.changedRatio * 100).toFixed(1)}% of pixels differ`;
      const line = `  ${screen.name}: ${verdict} (${pct})`;
      console.log(verdict === "differs" ? pc.yellow(line) : line);
      if (verdict !== "matches") console.log(pc.dim(`    local │ cloud: ${screen.comparePath}`));
    }
  } else if (f.reason !== "skipped") {
    console.log(pc.dim(`velloo ${cmd}: skipped comparing local and cloud renders: ${f.reason}`));
  }
  if (u.keptCloudEdits) {
    console.log(
      `velloo ${cmd}: the design was edited in the cloud since the last setup, so the cloud kept those edits instead of this folder. Open a design pull request from the cloud to bring them into the repository.`,
    );
  }
  const verb = out.created
    ? "set up"
    : u.kitChanged || u.designChanged
      ? "updated"
      : "nothing new for";
  console.log(`velloo ${cmd}: ${verb} ${pc.bold(out.design.name)} → ${out.design.url}`);
}

const FIDELITY_ARG = {
  "no-fidelity": {
    type: "boolean",
    description: "Skip comparing local and cloud renders of sample screens",
    default: false,
  },
} as const;

const TERMS_ARG = {
  "accept-terms": {
    type: "string",
    description: "Accept this version of the cloud design terms without asking (owners and admins)",
  },
} as const;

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
    ...TERMS_ARG,
    ...FIDELITY_ARG,
    yes: { type: "boolean", description: "Upload without asking to confirm", default: false },
    list: {
      type: "boolean",
      description: "List every design-folder file, not just a count",
      default: false,
    },
  },
  run: ({ args }) => runSetup("cloud setup", args),
});

const sync = defineCommand({
  meta: {
    name: "sync",
    description:
      "Refresh a cloud design's components and design folder without prompts — for CI, e.g. on merge to main (token from $VELLOO_CLOUD_TOKEN)",
  },
  args: {
    design: { type: "positional", required: false, description: DESIGN_ARG_DESCRIPTION },
    ...CLOUD_ARGS,
    team: { type: "string", description: "Team the design is set up in, the first time" },
    ...TERMS_ARG,
    ...FIDELITY_ARG,
  },
  run: ({ args }) => runSetup("cloud sync", args),
});

export default defineCommand({
  meta: { name: "cloud", description: "Design in velloo cloud with your app's components" },
  subCommands: { setup, sync },
});
