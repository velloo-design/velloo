import { sep } from "node:path";

/**
 * How a person or an agent on this machine should run a Velloo command, for
 * the hints Velloo prints ("run `velloo browser install`"). Installed as an
 * agent plugin, Velloo runs as `npx -y velloo@<version> mcp` and nothing named
 * `velloo` is on PATH, so a bare `velloo …` hint names a command that does not
 * exist there.
 *
 * Bare `velloo` only when one is on PATH *and* this process is not itself a
 * package-runner copy: a plugin's pinned npx Velloo beside a global CLI of
 * another version would otherwise send the agent to the global one, and for
 * `browser install` that fetches the Chromium revision of the wrong
 * playwright, which this process then refuses to launch.
 */
export function vellooCommand(subcommand: string, env: VellooCommandEnv = liveEnv()): string {
  const runner =
    env.onPath && !env.fromPackageRunner
      ? "velloo"
      : env.version
        ? `npx -y velloo@${env.version}`
        : "npx -y velloo";
  return subcommand ? `${runner} ${subcommand}` : runner;
}

export interface VellooCommandEnv {
  /** A `velloo` resolves on PATH. */
  onPath: boolean;
  /** This process was started out of npx's or bunx's package cache. */
  fromPackageRunner: boolean;
  /** The version to pin an npx command to, without any build stamp. */
  version: string | undefined;
}

let registeredVersion: string | undefined;

/**
 * The CLI names its version once at startup (the build stamp lives in the CLI
 * package, which this one cannot import); every process that prints a hint —
 * the MCP proxy, the daemon, a command — is that CLI.
 */
export function registerVellooVersion(toolVersion: string): void {
  registeredVersion = toolVersion.split(" ")[0] || undefined;
}

const PACKAGE_RUNNER_DIRS = [`${sep}_npx${sep}`, `${sep}bunx-`];

export function startedFromPackageRunner(paths: readonly string[]): boolean {
  return paths.some((path) => PACKAGE_RUNNER_DIRS.some((dir) => path.includes(dir)));
}

function liveEnv(): VellooCommandEnv {
  return {
    onPath: Boolean(Bun.which("velloo")),
    fromPackageRunner: startedFromPackageRunner([Bun.main, process.execPath]),
    version: registeredVersion,
  };
}
