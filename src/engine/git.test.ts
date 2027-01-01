import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from "vitest";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import * as childProcess from "node:child_process";
import { spawnSync } from "node:child_process";
import {
  runGit,
  safeCommit,
  safePush,
  safePull,
  isGitRepo,
  repoRoot,
  unstageFiles,
  currentBranch,
  DEFAULT_GIT_TIMEOUT_MS,
  GitError,
} from "./git.js";

vi.mock("node:child_process", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:child_process")>();
  return {
    ...actual,
    spawnSync: vi.fn(actual.spawnSync),
  };
});

// B-TST-001 (Stage C wave 1): surface teardown failures and tolerate
// transient Windows file-locks via maxRetries.
function cleanupTempDir(p: string): void {
  try {
    rmSync(p, { recursive: true, force: true, maxRetries: 3 });
  } catch (e) {
    // eslint-disable-next-line no-console
    console.error("temp cleanup failed for", p, e);
  }
}

// B-TST-002 (Stage C wave 1): rig-bridge's test suite spawns real `git`
// subprocesses. Older git versions (< 2.28) lack `-b <branch>` on `git init`
// (added 2.28) and similar flags the tests rely on. Surface a clear,
// actionable warning at suite start instead of letting the maintainer
// chase a confusing "flag --b is not recognized" failure at 3am. We don't
// SKIP — older git may still pass many tests; let the operator see the
// real failure surface alongside the warning.
beforeAll(() => {
  const r = spawnSync("git", ["--version"], { encoding: "utf8" });
  const out = (typeof r.stdout === "string" ? r.stdout : "").trim();
  // Match `git version 2.39.2` or `git version 2.39.2.windows.1`. The
  // leading three dotted components are the SemVer-ish identity.
  const m = /git version (\d+)\.(\d+)\.(\d+)/.exec(out);
  if (!m) {
    // eslint-disable-next-line no-console
    console.warn(
      `rig-bridge tests: could not parse \`git --version\` output (${JSON.stringify(out)}). ` +
        `Tests may fail in unexpected ways. Expected git ≥ 2.28.`,
    );
    return;
  }
  const major = Number(m[1]);
  const minor = Number(m[2]);
  // Required minimum: 2.28 (released July 2020, ships `git init -b`).
  const tooOld = major < 2 || (major === 2 && minor < 28);
  if (tooOld) {
    // eslint-disable-next-line no-console
    console.warn(
      `rig-bridge tests require git ≥ 2.28; detected ${m[1]}.${m[2]}.${m[3]}. ` +
        `Tests may fail on older git (e.g. \`git init -b\` was added in 2.28).`,
    );
  }
});

function initGitRepo(dir: string): void {
  spawnSync("git", ["init", "-b", "main", dir], { encoding: "utf8" });
  spawnSync("git", ["config", "user.email", "test@example.com"], {
    cwd: dir,
    encoding: "utf8",
  });
  spawnSync("git", ["config", "user.name", "Test"], {
    cwd: dir,
    encoding: "utf8",
  });
  spawnSync("git", ["config", "commit.gpgsign", "false"], {
    cwd: dir,
    encoding: "utf8",
  });
}

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "rig-bridge-git-"));
  initGitRepo(dir);
  return () => cleanupTempDir(dir);
});

describe("isGitRepo + repoRoot", () => {
  it("detects a git repo", () => {
    expect(isGitRepo(dir)).toBe(true);
    expect(repoRoot(dir)).toBeDefined();
  });

  it("returns false on a non-repo dir", () => {
    const plain = mkdtempSync(join(tmpdir(), "rig-bridge-plain-"));
    try {
      expect(isGitRepo(plain)).toBe(false);
    } finally {
      cleanupTempDir(plain);
    }
  });
});

describe("safeCommit", () => {
  it("commits a regular file and returns its SHA", () => {
    const f = join(dir, "hello.md");
    writeFileSync(f, "hi\n");
    const r = safeCommit({
      files: [f],
      message: "test commit",
      cwd: dir,
    });
    expect(r.commitSha).toMatch(/^[0-9a-f]{40}$/);
  });

  it("refuses to commit a gitlink (submodule) path", () => {
    const sub = join(dir, "subrepo");
    mkdirSync(sub);
    initGitRepo(sub);
    writeFileSync(join(sub, "x.md"), "x\n");
    expect(() =>
      safeCommit({ files: [sub], message: "should refuse", cwd: dir }),
    ).toThrow(/gitlink/);
  });

  it("refuses to commit OS-junk paths", () => {
    const dsstore = join(dir, ".DS_Store");
    writeFileSync(dsstore, "junk");
    expect(() =>
      safeCommit({ files: [dsstore], message: "should refuse", cwd: dir }),
    ).toThrow(/OS-junk/);

    const apple = join(dir, "._weirdfile");
    writeFileSync(apple, "junk");
    expect(() =>
      safeCommit({ files: [apple], message: "should refuse", cwd: dir }),
    ).toThrow(/OS-junk/);
  });

  it("warns (does not block) when a single file exceeds 25MB", () => {
    const f = join(dir, "big.bin");
    // 26MB, allocated as a Buffer once
    const buf = Buffer.alloc(26 * 1024 * 1024, 0);
    writeFileSync(f, buf);
    const captured: string[] = [];
    const r = safeCommit({
      files: [f],
      message: "large file",
      cwd: dir,
      stderr: (s) => captured.push(s),
    });
    expect(r.commitSha).toMatch(/^[0-9a-f]{40}$/);
    expect(captured.join("")).toMatch(/>25 MB/);
  });

  it("skips rev-parse --show-toplevel when repoRoot is pre-resolved", () => {
    const f = join(dir, "pre.md");
    writeFileSync(f, "pre\n");
    const spy = vi.mocked(childProcess.spawnSync);
    spy.mockClear();
    const r = safeCommit({
      files: [f],
      message: "pre-resolved root",
      cwd: dir,
      repoRoot: dir,
    });
    expect(r.commitSha).toMatch(/^[0-9a-f]{40}$/);
    const revParseToplevelCalls = spy.mock.calls.filter(
      (c) =>
        c[0] === "git" &&
        Array.isArray(c[1]) &&
        c[1][0] === "rev-parse" &&
        c[1][1] === "--show-toplevel",
    );
    expect(revParseToplevelCalls).toHaveLength(0);
  });

  it("refuses paths outside the repo root", () => {
    const outside = mkdtempSync(join(tmpdir(), "rig-bridge-outside-"));
    try {
      const f = join(outside, "x.md");
      writeFileSync(f, "x\n");
      expect(() =>
        safeCommit({ files: [f], message: "outside", cwd: dir }),
      ).toThrow(GitError);
    } finally {
      cleanupTempDir(outside);
    }
  });

  it("commits only the specified files and excludes unrelated staged index entries (06f38da0)", () => {
    const stale = join(dir, "stale.md");
    const target = join(dir, "target.md");
    writeFileSync(stale, "stale\n");
    writeFileSync(target, "target\n");
    // Pre-stage an unrelated file in the git index.
    const addStale = spawnSync("git", ["add", "stale.md"], {
      cwd: dir,
      encoding: "utf8",
    });
    expect(addStale.status).toBe(0);

    const r = safeCommit({
      files: [target],
      message: "scoped commit",
      cwd: dir,
    });
    expect(r.commitSha).toMatch(/^[0-9a-f]{40}$/);

    // Committed tree must include ONLY target.md, not stale.md.
    const committed = spawnSync(
      "git",
      ["show", "--pretty=format:", "--name-only", r.commitSha],
      { cwd: dir, encoding: "utf8" },
    );
    const files = committed.stdout.trim().split(/\r?\n/).filter(Boolean);
    expect(files).toEqual(["target.md"]);

    // stale.md remains staged in the index, untouched.
    const status = spawnSync("git", ["status", "--porcelain"], {
      cwd: dir,
      encoding: "utf8",
    });
    expect(status.stdout).toMatch(/^A\s+stale\.md/m);
  });

  it("unstages added files when git commit fails on an unborn branch and on a repo with HEAD (06f38da0)", () => {
    // Isolate git config so unsetting user.name/email causes git commit to fail.
    const tmpHome = mkdtempSync(join(tmpdir(), "rig-bridge-git-home-"));
    const prevHome = process.env.HOME;
    const prevUserprofile = process.env.USERPROFILE;
    const prevNoSystem = process.env.GIT_CONFIG_NOSYSTEM;
    const prevGlobal = process.env.GIT_CONFIG_GLOBAL;
    try {
      // Case 1: unborn branch (no HEAD yet).
      spawnSync("git", ["config", "--local", "--unset", "user.name"], { cwd: dir });
      spawnSync("git", ["config", "--local", "--unset", "user.email"], { cwd: dir });
      process.env.HOME = tmpHome;
      process.env.USERPROFILE = tmpHome;
      process.env.GIT_CONFIG_NOSYSTEM = "1";
      process.env.GIT_CONFIG_GLOBAL = join(tmpHome, ".gitconfig");

      const first = join(dir, "unborn.md");
      writeFileSync(first, "first\n");
      expect(() =>
        safeCommit({ files: [first], message: "will fail", cwd: dir }),
      ).toThrow(GitError);
      const statusUnborn = spawnSync("git", ["status", "--porcelain"], {
        cwd: dir,
        encoding: "utf8",
      });
      // File must NOT remain staged (`A  unborn.md`) — it must be untracked (`??`).
      expect(statusUnborn.stdout.trim()).toBe("?? unborn.md");

      // Case 2: repo with an existing HEAD commit.
      spawnSync("git", ["config", "user.name", "Test"], { cwd: dir });
      spawnSync("git", ["config", "user.email", "test@example.com"], { cwd: dir });
      safeCommit({ files: [first], message: "seed", cwd: dir });

      spawnSync("git", ["config", "--local", "--unset", "user.name"], { cwd: dir });
      spawnSync("git", ["config", "--local", "--unset", "user.email"], { cwd: dir });
      const second = join(dir, "second.md");
      writeFileSync(second, "second\n");
      expect(() =>
        safeCommit({ files: [second], message: "will fail too", cwd: dir }),
      ).toThrow(GitError);
      const statusWithHead = spawnSync("git", ["status", "--porcelain"], {
        cwd: dir,
        encoding: "utf8",
      });
      expect(statusWithHead.stdout.trim()).toBe("?? second.md");
    } finally {
      if (prevHome === undefined) delete process.env.HOME;
      else process.env.HOME = prevHome;
      if (prevUserprofile === undefined) delete process.env.USERPROFILE;
      else process.env.USERPROFILE = prevUserprofile;
      if (prevNoSystem === undefined) delete process.env.GIT_CONFIG_NOSYSTEM;
      else process.env.GIT_CONFIG_NOSYSTEM = prevNoSystem;
      if (prevGlobal === undefined) delete process.env.GIT_CONFIG_GLOBAL;
      else process.env.GIT_CONFIG_GLOBAL = prevGlobal;
      cleanupTempDir(tmpHome);
    }
  });
});

describe("unstageFiles (06f38da0)", () => {
  it("unstages a file even after it has already been deleted from disk", () => {
    const f = join(dir, "gone.md");
    writeFileSync(f, "gone\n");
    spawnSync("git", ["add", "gone.md"], { cwd: dir, encoding: "utf8" });
    rmSync(f);
    unstageFiles([f], dir);
    const status = spawnSync("git", ["status", "--porcelain"], {
      cwd: dir,
      encoding: "utf8",
    });
    expect(status.stdout.trim()).toBe("");
    // Empty list is a safe no-op.
    expect(() => unstageFiles([], dir)).not.toThrow();
  });
});

describe("safePull", () => {
  it("errors clearly when there is no remote", () => {
    expect(() => safePull(dir)).toThrow(GitError);
  });

  // F-TST-008: simulated merge-conflict path. We make a remote bare repo,
  // push our local main, then create a divergent local + remote commit on
  // the same file. `git pull --rebase` will fail with a conflict; safePull
  // must surface a GitError including stderr context.
  it("errors with stderr context on a divergent (non-fast-forward) pull", () => {
    const bare = mkdtempSync(join(tmpdir(), "rig-bridge-bare-"));
    try {
      // Make `bare` a bare git repo (acts as the remote) with default
      // branch main so clones pick the right ref.
      const init = spawnSync("git", ["init", "--bare", "-b", "main", bare], {
        encoding: "utf8",
      });
      expect(init.status).toBe(0);

      // Wire the local dir to that bare remote, seed an initial commit,
      // push to establish main.
      writeFileSync(join(dir, "seed.md"), "seed\n");
      safeCommit({ files: [join(dir, "seed.md")], message: "seed", cwd: dir });
      spawnSync("git", ["remote", "add", "origin", bare], {
        cwd: dir,
        encoding: "utf8",
      });
      const push = spawnSync("git", ["push", "origin", "main"], {
        cwd: dir,
        encoding: "utf8",
      });
      expect(push.status).toBe(0);

      // Clone the bare into a second working tree, make a divergent commit,
      // push it. Now origin/main has a commit local doesn't.
      const remote2 = mkdtempSync(join(tmpdir(), "rig-bridge-remote2-"));
      try {
        const clone = spawnSync(
          "git",
          ["clone", "-b", "main", bare, remote2],
          { encoding: "utf8" },
        );
        expect(clone.status).toBe(0);
        spawnSync("git", ["config", "user.email", "r@x"], {
          cwd: remote2, encoding: "utf8",
        });
        spawnSync("git", ["config", "user.name", "R"], {
          cwd: remote2, encoding: "utf8",
        });
        spawnSync("git", ["config", "commit.gpgsign", "false"], {
          cwd: remote2, encoding: "utf8",
        });
        writeFileSync(join(remote2, "seed.md"), "remote-edit\n");
        spawnSync("git", ["add", "seed.md"], { cwd: remote2, encoding: "utf8" });
        spawnSync("git", ["commit", "-m", "remote edit"], {
          cwd: remote2, encoding: "utf8",
        });
        const r2push = spawnSync("git", ["push", "origin", "main"], {
          cwd: remote2, encoding: "utf8",
        });
        expect(r2push.status).toBe(0);

        // Local makes a divergent edit to the same file.
        writeFileSync(join(dir, "seed.md"), "local-edit\n");
        safeCommit({ files: [join(dir, "seed.md")], message: "local edit", cwd: dir });

        // safePull should fail — fetch+rebase will conflict on seed.md.
        expect(() => safePull(dir)).toThrow(GitError);
      } finally {
        cleanupTempDir(remote2);
      }
    } finally {
      cleanupTempDir(bare);
    }
  });

  it("supports skipFetch + ffOnly for local fast-forward without extra remote calls", () => {
    const bare = mkdtempSync(join(tmpdir(), "rig-bridge-bare-ffonly-"));
    const remote2 = mkdtempSync(join(tmpdir(), "rig-bridge-r2-ffonly-"));
    try {
      spawnSync("git", ["init", "--bare", "-b", "main", bare], {
        encoding: "utf8",
      });
      writeFileSync(join(dir, "seed.md"), "seed\n");
      safeCommit({ files: [join(dir, "seed.md")], message: "seed", cwd: dir });
      spawnSync("git", ["remote", "add", "origin", bare], {
        cwd: dir,
        encoding: "utf8",
      });
      spawnSync("git", ["push", "-u", "origin", "main"], {
        cwd: dir,
        encoding: "utf8",
      });

      spawnSync("git", ["clone", "-b", "main", bare, remote2], {
        encoding: "utf8",
      });
      spawnSync("git", ["config", "user.email", "r@x"], { cwd: remote2, encoding: "utf8" });
      spawnSync("git", ["config", "user.name", "R"], { cwd: remote2, encoding: "utf8" });
      spawnSync("git", ["config", "commit.gpgsign", "false"], { cwd: remote2, encoding: "utf8" });
      writeFileSync(join(remote2, "next.md"), "next\n");
      spawnSync("git", ["add", "next.md"], { cwd: remote2, encoding: "utf8" });
      spawnSync("git", ["commit", "-m", "next"], { cwd: remote2, encoding: "utf8" });
      spawnSync("git", ["push", "origin", "main"], { cwd: remote2, encoding: "utf8" });

      // Caller fetches once beforehand.
      const fetchRes = runGit(["fetch"], dir);
      expect(fetchRes.status).toBe(0);

      const spy = vi.mocked(childProcess.spawnSync);
      spy.mockClear();
      safePull(dir, { skipFetch: true, ffOnly: true, repoRoot: dir });
      const gitCalls = spy.mock.calls.filter((c) => c[0] === "git");
      expect(gitCalls).toHaveLength(1);
      expect((gitCalls[0][1] as string[])).toEqual(["merge", "--ff-only", "@{u}"]);
      const headLog = runGit(["log", "-1", "--format=%s"], dir);
      expect(headLog.stdout.trim()).toBe("next");
    } finally {
      cleanupTempDir(remote2);
      cleanupTempDir(bare);
    }
  });
});

describe("safePush — error paths (F-TST-008)", () => {
  it("throws GitError when pushing to a remote that does not exist", () => {
    // No `origin` configured at all — push must fail with a clear error.
    writeFileSync(join(dir, "x.md"), "x\n");
    safeCommit({ files: [join(dir, "x.md")], message: "x", cwd: dir });
    expect(() => safePush({ cwd: dir })).toThrow(GitError);
  });

  it("throws GitError when pushing to a branch that has diverged on remote (non-FF)", () => {
    // Set up a bare remote with a divergent main, then push local non-FF.
    const bare = mkdtempSync(join(tmpdir(), "rig-bridge-bare-ff-"));
    try {
      spawnSync("git", ["init", "--bare", "-b", "main", bare], {
        encoding: "utf8",
      });
      writeFileSync(join(dir, "seed.md"), "seed\n");
      safeCommit({ files: [join(dir, "seed.md")], message: "seed", cwd: dir });
      spawnSync("git", ["remote", "add", "origin", bare], {
        cwd: dir, encoding: "utf8",
      });
      const initialPush = spawnSync("git", ["push", "origin", "main"], {
        cwd: dir, encoding: "utf8",
      });
      expect(initialPush.status).toBe(0);

      const remote2 = mkdtempSync(join(tmpdir(), "rig-bridge-r2-ff-"));
      try {
        const clone = spawnSync(
          "git",
          ["clone", "-b", "main", bare, remote2],
          { encoding: "utf8" },
        );
        expect(clone.status).toBe(0);
        spawnSync("git", ["config", "user.email", "r@x"], {
          cwd: remote2, encoding: "utf8",
        });
        spawnSync("git", ["config", "user.name", "R"], {
          cwd: remote2, encoding: "utf8",
        });
        spawnSync("git", ["config", "commit.gpgsign", "false"], {
          cwd: remote2, encoding: "utf8",
        });
        writeFileSync(join(remote2, "seed.md"), "remote\n");
        spawnSync("git", ["add", "seed.md"], { cwd: remote2, encoding: "utf8" });
        spawnSync("git", ["commit", "-m", "remote"], {
          cwd: remote2, encoding: "utf8",
        });
        const remotePush = spawnSync("git", ["push", "origin", "main"], {
          cwd: remote2, encoding: "utf8",
        });
        expect(remotePush.status).toBe(0);

        // Local writes a divergent commit on the same file then attempts
        // a non-fast-forward push — must fail with GitError.
        writeFileSync(join(dir, "seed.md"), "local\n");
        safeCommit({
          files: [join(dir, "seed.md")],
          message: "local",
          cwd: dir,
        });
        expect(() => safePush({ cwd: dir })).toThrow(GitError);
      } finally {
        cleanupTempDir(remote2);
      }
    } finally {
      cleanupTempDir(bare);
    }
  });

  it("pushes the active non-main branch instead of hardcoding main (06f38da0)", () => {
    const bare = mkdtempSync(join(tmpdir(), "rig-bridge-bare-branch-"));
    try {
      spawnSync("git", ["init", "--bare", "-b", "bridge-dev", bare], {
        encoding: "utf8",
      });
      spawnSync("git", ["checkout", "-b", "bridge-dev"], {
        cwd: dir,
        encoding: "utf8",
      });
      const f = join(dir, "feature.md");
      writeFileSync(f, "hello\n");
      const committed = safeCommit({
        files: [f],
        message: "feature branch commit",
        cwd: dir,
      });
      spawnSync("git", ["remote", "add", "origin", bare], {
        cwd: dir,
        encoding: "utf8",
      });

      expect(currentBranch(dir)).toBe("bridge-dev");
      expect(() => safePush({ cwd: dir })).not.toThrow();

      const remoteRef = spawnSync(
        "git",
        ["--git-dir", bare, "rev-parse", "refs/heads/bridge-dev"],
        { encoding: "utf8" },
      );
      expect(remoteRef.status).toBe(0);
      expect(remoteRef.stdout.trim()).toBe(committed.commitSha);
    } finally {
      cleanupTempDir(bare);
    }
  });

  it("throws GitError on detached HEAD when no explicit branch is passed (06f38da0)", () => {
    const f = join(dir, "seed.md");
    writeFileSync(f, "seed\n");
    const committed = safeCommit({ files: [f], message: "seed", cwd: dir });
    spawnSync("git", ["checkout", "--detach", committed.commitSha], {
      cwd: dir,
      encoding: "utf8",
    });
    expect(() => currentBranch(dir)).toThrow(/detached HEAD/i);
    expect(() => safePush({ cwd: dir })).toThrow(/detached HEAD/i);
  });
});

describe("runGit — spawn-failure surface (F-TST-008)", () => {
  // B-TST-010 (Stage C wave 1): PATH env-var restoration must be guaranteed
  // even if the assertion inside throws. Previously this suite relied ONLY
  // on `afterEach` to restore PATH — that works, but if anything ever
  // re-entered the test body (or the assertion captured the env between
  // save and clear), the next test inherits an empty PATH and the failure
  // cascades into "tests pass individually but fail together." The explicit
  // try/finally INSIDE the test body removes that fragility entirely:
  // restoration happens before the test boundary, not at the afterEach
  // boundary, so the next assertion in the SAME test (if any) still sees a
  // good PATH. afterEach is kept as a belt-and-suspenders safety net.
  let savedPath: string | undefined;
  let savedPathExt: string | undefined;
  afterEach(() => {
    if (savedPath !== undefined) process.env.PATH = savedPath;
    else delete process.env.PATH;
    if (savedPathExt !== undefined) process.env.PATHEXT = savedPathExt;
    savedPath = undefined;
    savedPathExt = undefined;
  });

  it("throws GitError when the git binary cannot be spawned (PATH cleared)", () => {
    // Drive the wrapper's r.error code path by clearing PATH so spawnSync
    // returns an ENOENT error rather than a non-zero exit. This exercises
    // the `if (r.error)` branch in runGit that surfaces a clean GitError.
    //
    // B-TST-010 try/finally wrapper: even if the inner expect() throws
    // (e.g. someone changes runGit to NOT throw on missing git), PATH is
    // restored before the test returns. No leak into subsequent tests.
    savedPath = process.env.PATH;
    savedPathExt = process.env.PATHEXT;
    try {
      process.env.PATH = "";
      // On Windows, also clear PATHEXT so the spawn can't fall back to a
      // .exe / .cmd resolved via implicit suffixing.
      if (process.platform === "win32") {
        process.env.PATHEXT = "";
      }
      expect(() => runGit(["status"], dir)).toThrow(GitError);
    } finally {
      // Restore immediately so the rest of the suite is unaffected by a
      // mid-test throw. afterEach above is a redundant guarantee.
      if (savedPath !== undefined) process.env.PATH = savedPath;
      else delete process.env.PATH;
      if (savedPathExt !== undefined) process.env.PATHEXT = savedPathExt;
      else delete process.env.PATHEXT;
    }
  });
});

describe("runGit — timeouts and prompt suppression (8f4b60ed)", () => {
  it("suppresses interactive prompts and applies a default timeout (8f4b60ed)", () => {
    const spy = vi.mocked(childProcess.spawnSync);
    spy.mockClear();
    const res = runGit(["status"], dir);
    expect(res.status).toBe(0);
    const call = spy.mock.calls.find((c) => c[0] === "git");
    expect(call).toBeDefined();
    const opts = call![2] as childProcess.SpawnSyncOptions;
    expect(opts.timeout).toBe(DEFAULT_GIT_TIMEOUT_MS);
    expect(opts.killSignal).toBe("SIGTERM");
    expect(opts.stdio).toEqual(["ignore", "pipe", "pipe"]);
    expect(opts.env?.GIT_TERMINAL_PROMPT).toBe("0");
    expect(opts.env?.GCM_INTERACTIVE).toBe("never");
  });

  it("honors RIG_BRIDGE_GIT_TIMEOUT_MS and surfaces ETIMEDOUT / MAXBUFFER / signal as system GitError (8f4b60ed)", () => {
    const prevTimeout = process.env.RIG_BRIDGE_GIT_TIMEOUT_MS;
    const spy = vi.mocked(childProcess.spawnSync);
    try {
      process.env.RIG_BRIDGE_GIT_TIMEOUT_MS = "1234";
      spy.mockClear();
      runGit(["status"], dir);
      const call = spy.mock.calls.find((c) => c[0] === "git");
      expect((call![2] as childProcess.SpawnSyncOptions).timeout).toBe(1234);

      const timeoutErr = Object.assign(new Error("ETIMEDOUT"), { code: "ETIMEDOUT" });
      spy.mockReturnValueOnce({
        pid: 1,
        output: [null, "", ""],
        stdout: "",
        stderr: "hung",
        status: null,
        signal: "SIGTERM",
        error: timeoutErr,
      });
      try {
        runGit(["fetch"], dir);
        expect.unreachable("should throw GitError on ETIMEDOUT");
      } catch (e) {
        expect(e).toBeInstanceOf(GitError);
        expect((e as GitError).systemError).toBe(true);
        expect((e as GitError).code).toBe("ETIMEDOUT");
        expect((e as Error).message).toMatch(/timed out after 1234ms/);
      }

      const maxBufErr = Object.assign(new Error("overflow"), {
        code: "ERR_CHILD_PROCESS_STDIO_MAXBUFFER",
      });
      spy.mockReturnValueOnce({
        pid: 1,
        output: [null, "", ""],
        stdout: "",
        stderr: "",
        status: null,
        signal: null,
        error: maxBufErr,
      });
      try {
        runGit(["log"], dir);
        expect.unreachable("should throw GitError on MAXBUFFER");
      } catch (e) {
        expect(e).toBeInstanceOf(GitError);
        expect((e as GitError).systemError).toBe(true);
        expect((e as GitError).code).toBe("ERR_CHILD_PROCESS_STDIO_MAXBUFFER");
      }

      spy.mockReturnValueOnce({
        pid: 1,
        output: [null, "", ""],
        stdout: "",
        stderr: "",
        status: null,
        signal: "SIGINT",
      });
      try {
        runGit(["fetch"], dir);
        expect.unreachable("should throw GitError on signal termination");
      } catch (e) {
        expect(e).toBeInstanceOf(GitError);
        expect((e as GitError).systemError).toBe(true);
        expect((e as GitError).code).toBe("SIGINT");
      }
    } finally {
      if (prevTimeout === undefined) delete process.env.RIG_BRIDGE_GIT_TIMEOUT_MS;
      else process.env.RIG_BRIDGE_GIT_TIMEOUT_MS = prevTimeout;
    }
  });
});

describe("repoRoot — realpath fallback (F-TST-008)", () => {
  it("throws GitError for a path that is not inside any git working tree", () => {
    // A plain (non-repo) tmpdir — runGit returns nonzero, repoRoot throws.
    const plain = mkdtempSync(join(tmpdir(), "rig-bridge-norepo-"));
    try {
      expect(() => repoRoot(plain)).toThrow(GitError);
    } finally {
      cleanupTempDir(plain);
    }
  });
});
