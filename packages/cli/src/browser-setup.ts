import { existsSync } from "node:fs";
import { confirm, isCancel } from "@clack/prompts";
import {
  BrowserMissingError,
  CHROMIUM_DEPS_INSTALL_ARGV,
  CHROMIUM_FULL_INSTALL_ARGV,
  CHROMIUM_INSTALL_ARGV,
  chromeInstalled,
  chromiumDepsInstallCmd,
  chromiumInstallCmd,
} from "@velloo/renderer";
import pc from "picocolors";
import { fail } from "./fail.ts";

/** One-line prompt subtext shared by every "install the browser?" question. */
const BROWSER_PROMPT_DETAIL = pc.dim(
  "Headless Chromium — powers the agent's screenshot tool, velloo render --to=png, and PNG/PDF export. The canvas itself never needs it.",
);

const BROWSER_PROMPT_SIZE = "(~110MB, one-time)";

export interface ChromiumInstallResult {
  ok: boolean;
  /**
   * Linux: the download finished but playwright's host validation reported
   * missing shared libraries (its "Host system is missing dependencies" box).
   * The installer still exits 0 in that state, so exit-code checks alone
   * would report a browser that can't actually launch.
   */
  missingSystemLibs: boolean;
}

/**
 * Run the pinned browser install, streaming its output through while watching
 * for the host-validation warning. Callers must treat `missingSystemLibs` as
 * not-installed for readiness purposes.
 */
async function runChromiumInstall(argv: readonly string[]): Promise<ChromiumInstallResult> {
  const proc = Bun.spawn([...argv], {
    stdout: "pipe",
    stderr: "pipe",
    stdin: "inherit",
  });
  let captured = "";
  const pump = async (
    stream: ReadableStream<Uint8Array>,
    out: { write(c: Uint8Array): unknown },
  ) => {
    const decoder = new TextDecoder();
    for await (const chunk of stream) {
      out.write(chunk);
      captured += decoder.decode(chunk, { stream: true });
    }
  };
  const [, , code] = await Promise.all([
    pump(proc.stdout, process.stdout),
    pump(proc.stderr, process.stderr),
    proc.exited,
  ]);
  const missingSystemLibs = /missing dependencies to run browsers|Missing libraries:/i.test(
    captured,
  );
  return { ok: code === 0 && !missingSystemLibs, missingSystemLibs };
}

/**
 * What to install for this machine. Without Google Chrome the full Chromium
 * build is the only browser that can open the window a capture session needs,
 * so it comes along — unless there is no display to open one on, as on a
 * server or in a container. On an apt-based Linux the shared libraries
 * Chromium links against come too: a fresh box rarely has them, and without
 * them the download succeeds but nothing launches. Playwright installs them
 * with apt only, so on any other distro asking would only fail.
 */
export interface BrowserInstallPlan {
  full: boolean;
  withDeps: boolean;
}

export interface BrowserHost {
  platform: NodeJS.Platform;
  chrome: boolean;
  display: boolean;
  apt: boolean;
}

export function browserHost(env: Record<string, string | undefined> = process.env): BrowserHost {
  const platform = process.platform;
  return {
    platform,
    chrome: chromeInstalled(platform),
    display: platform !== "linux" || Boolean(env.DISPLAY || env.WAYLAND_DISPLAY),
    apt: platform === "linux" && existsSync("/usr/bin/apt-get"),
  };
}

export function browserInstallPlan(host: BrowserHost = browserHost()): BrowserInstallPlan {
  return { full: !host.chrome && host.display, withDeps: host.platform === "linux" && host.apt };
}

export function browserInstallCommand(plan: BrowserInstallPlan): string {
  return [chromiumInstallCmd(), plan.full && "--full", plan.withDeps && "--with-deps"]
    .filter(Boolean)
    .join(" ");
}

/**
 * Not `sudo velloo …`: Playwright's `install-deps` asks for sudo itself, and
 * the whole CLI under sudo would put the browser in root's cache instead.
 */
const depsRetry = (): string =>
  `Rerun ${pc.cyan(chromiumDepsInstallCmd())} — it asks for your sudo password.`;

export interface InstallRunners {
  /** Runs a command on this terminal, returning its exit code. */
  inherited(argv: readonly string[]): Promise<number>;
  browser(argv: readonly string[]): Promise<ChromiumInstallResult>;
}

const spawnRunners: InstallRunners = {
  inherited: (argv) =>
    Bun.spawn([...argv], { stdin: "inherit", stdout: "inherit", stderr: "inherit" }).exited,
  browser: runChromiumInstall,
};

/**
 * Carry out a plan: the system libraries first, so the browser download's own
 * host check passes, then the browser. Returns true only when screenshots are
 * actually usable — a failed library install is reported, and the download
 * still runs, since the libraries may already be there.
 */
export async function installBrowser(
  plan: BrowserInstallPlan,
  run: InstallRunners = spawnRunners,
): Promise<boolean> {
  if (plan.withDeps) {
    const code = await run.inherited(CHROMIUM_DEPS_INSTALL_ARGV);
    if (code !== 0)
      console.log(
        `  ${pc.yellow("⚠")} The system libraries didn't install (status ${code}). ${depsRetry()}`,
      );
  }
  const result = await run.browser(plan.full ? CHROMIUM_FULL_INSTALL_ARGV : CHROMIUM_INSTALL_ARGV);
  if (result.missingSystemLibs)
    console.log(
      `  ${pc.yellow("⚠")} Browser downloaded, but your system is missing libraries it needs to run. ${depsRetry()}`,
    );
  return result.ok;
}

/**
 * Interactive install: download the browser — the full build when `full`,
 * for a capture window — and when the Linux host lacks the shared libraries
 * Chromium needs, offer to install them via playwright's `install-deps`
 * (distro package manager; asks for sudo). Returns true only when the browser
 * is actually usable.
 */
export async function installChromiumInteractive(full = false): Promise<boolean> {
  const result = await runChromiumInstall(
    full ? CHROMIUM_FULL_INSTALL_ARGV : CHROMIUM_INSTALL_ARGV,
  );
  if (result.ok) return true;
  if (!result.missingSystemLibs) return false;

  console.log("");
  console.log(
    `  ${pc.yellow("⚠")} Browser downloaded, but your system is missing libraries it needs to run.`,
  );
  const proceed = await confirm({
    message: `Install the missing system libraries now? ${pc.dim(`(${chromiumDepsInstallCmd()} — uses your distro's package manager, asks for sudo)`)}`,
    initialValue: true,
  });
  if (isCancel(proceed) || !proceed) {
    console.log(pc.dim(`  Install them later with: ${pc.cyan(chromiumDepsInstallCmd())}`));
    return false;
  }
  const code = await spawnRunners.inherited(CHROMIUM_DEPS_INSTALL_ARGV);
  if (code !== 0) {
    console.log(pc.dim(`  That didn't finish. ${depsRetry()}`));
    return false;
  }
  return true;
}

/**
 * Run a capture; if the headless browser is missing, offer to install it
 * (interactive shells only) and retry once. Non-interactive shells get the
 * actionable hint and a non-zero exit so CI fails loudly rather than hanging
 * on a prompt. Shared by `velloo render` and `velloo export` so both surface
 * the missing-Chromium hint identically.
 */
export async function captureWithBrowserSetup(
  cmd: string,
  capture: () => Promise<unknown>,
): Promise<void> {
  try {
    await capture();
    return;
  } catch (e) {
    if (!(e instanceof BrowserMissingError)) throw e;
    if (!process.stdin.isTTY) fail(cmd, e.message);
    const proceed = await confirm({
      message: `Chromium isn't installed — \`${chromiumInstallCmd()}\` now? ${BROWSER_PROMPT_SIZE}\n${BROWSER_PROMPT_DETAIL}`,
      initialValue: true,
    });
    if (isCancel(proceed) || !proceed) fail(cmd, e.message);
    if (!(await installChromiumInteractive())) {
      fail(cmd, "the browser isn't usable yet — see the output above.");
    }
  }
  await capture();
}
