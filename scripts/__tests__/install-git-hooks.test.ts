import { beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { installPreCommit } from "../install-git-hooks.ts";

// The developer's own global core.hooksPath would otherwise decide every case.
process.env.GIT_CONFIG_GLOBAL = "/dev/null";
process.env.GIT_CONFIG_SYSTEM = "/dev/null";

setDefaultTimeout(30_000);

let repo: string;
let hook: string;

const git = (...args: string[]) => execFileSync("git", args, { cwd: repo, stdio: "pipe" });
const commit = () =>
  spawnSync(
    "git",
    ["-c", "user.name=t", "-c", "user.email=t@t", "commit", "--allow-empty", "-m", "x"],
    { cwd: repo },
  ).status;

beforeEach(() => {
  repo = mkdtempSync(join(tmpdir(), "velloo-hooks-"));
  git("init", "-q");
  hook = join(repo, ".git", "hooks", "pre-commit");
});

test("the checkout's own pre-commit hook decides whether a commit goes through", () => {
  expect(installPreCommit(repo)).toBe(true);
  expect(commit()).toBe(0); // a branch from before .githooks existed

  mkdirSync(join(repo, ".githooks"));
  writeFileSync(join(repo, ".githooks", "pre-commit"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
  expect(commit()).not.toBe(0);
});

test("pre-push stays off", () => {
  installPreCommit(repo);
  expect(existsSync(join(repo, ".git", "hooks", "pre-push"))).toBe(false);
});

test("an existing pre-commit hook is kept", () => {
  mkdirSync(join(repo, ".git", "hooks"), { recursive: true });
  writeFileSync(hook, "mine");
  expect(installPreCommit(repo)).toBe(false);
  expect(readFileSync(hook, "utf8")).toBe("mine");
});

test("a configured hooksPath is respected", () => {
  git("config", "core.hooksPath", ".githooks");
  expect(installPreCommit(repo)).toBe(false);
  expect(existsSync(hook)).toBe(false);
});

test("a source tree inside another repository leaves that repository alone", () => {
  const nested = join(repo, "vendor", "velloo");
  mkdirSync(nested, { recursive: true });
  expect(installPreCommit(nested)).toBe(false);
  expect(existsSync(hook)).toBe(false);
});
