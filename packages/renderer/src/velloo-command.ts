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
  // An installed or from-source velloo that is not on this process's PATH (a
  // GUI app's, or a developer's checkout) is still named bare unless a real
  // release can be pinned: `npx -y velloo@0.0.0` names nothing on npm.
  const runner =
    !env.fromPackageRunner && (env.onPath || !env.version)
      ? "velloo"
      : env.version
        ? `npx -y velloo@${env.version}`
        : "npx -y velloo";
  return subcommand ? `${runner} ${subcommand}` : runner;
}

/**
 * Quote a path argument for a command hint. On Windows, use double quotes
 * for cmd.exe and preserve trailing backslashes before the closing quote.
 * Elsewhere, use POSIX single quoting.
 */
export function shellArg(value: string, platform: NodeJS.Platform = process.platform): string {
  if (platform === "win32") {
    if (/^[A-Za-z0-9_@+=:,./\\~-]+$/.test(value)) return value;
    let suffixStart = value.length;
    while (suffixStart > 0 && value[suffixStart - 1] === "\\") suffixStart--;
    const trailingBackslashes = value.slice(suffixStart);
    return `"${value}${trailingBackslashes}"`;
  }
  if (/^[A-Za-z0-9_@%+=:,./~-]+$/.test(value)) return value;
  return `'${value.replaceAll("'", "'\\''")}'`;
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
  registeredVersion = pinnableVersion(toolVersion);
}

/**
 * The npm version a build can be pinned to, or undefined. A from-source run is
 * 0.0.0, and the local channel stamps every build 0.1.0 plus a commit: neither
 * is on npm. A stamped prerelease (the dev channel) is published as itself.
 */
export function pinnableVersion(toolVersion: string): string | undefined {
  const [release = "", ...stamp] = toolVersion.trim().split(" ");
  if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(release) || release === "0.0.0") return undefined;
  if (stamp.length > 0 && !release.includes("-")) return undefined;
  return release;
}

/** npx's cache (`…/_npx/<hash>/…`) and bunx's (`…/bunx-<uid>-<pkg>/…`), with either separator. */
const PACKAGE_RUNNER_PATH = /[\\/]_npx[\\/]|[\\/]bunx-/;

export function startedFromPackageRunner(paths: readonly string[]): boolean {
  return paths.some((path) => PACKAGE_RUNNER_PATH.test(path));
}

/**
 * Where this process came from doesn't change, and PATH is read once: a PATH
 * scan per hint is slow on Windows, and a session writes many hints.
 */
let detected: Omit<VellooCommandEnv, "version"> | undefined;

function liveEnv(): VellooCommandEnv {
  detected ??= {
    onPath: Boolean(Bun.which("velloo")),
    fromPackageRunner: startedFromPackageRunner([Bun.main, process.execPath]),
  };
  return { ...detected, version: registeredVersion };
}
