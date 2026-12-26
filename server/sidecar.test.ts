import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import {
  attachSidecar,
  commitSidecar,
  detachSidecar,
  doctorSidecar,
  statusSidecar
} from "./sidecar";

const execFileAsync = promisify(execFile);
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

async function git(cwd: string, args: string[]): Promise<string> {
  const { stdout } = await execFileAsync("git", args, { cwd });
  return stdout.trim();
}

async function makeGitRepo(root: string, name: string): Promise<string> {
  const repo = path.join(root, name);
  await fs.mkdir(repo, { recursive: true });
  await git(repo, ["init"]);
  await git(repo, ["config", "--local", "core.hooksPath", path.join(root, "no-hooks")]);
  await git(repo, ["config", "user.name", "DevCenter Test"]);
  await git(repo, ["config", "user.email", "devcenter@example.com"]);
  await fs.writeFile(path.join(repo, "README.md"), `# ${name}\n`, "utf8");
  await git(repo, ["add", "README.md"]);
  await git(repo, ["commit", "-m", "init"]);
  return repo;
}

async function makeDevCenterRoot(root: string): Promise<string> {
  return makeGitRepo(root, "Private DevCenter");
}

test("attach creates ignored sidecar symlinks and keeps project repo clean", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "devcenter-sidecar-"));
  const devcenter = await makeDevCenterRoot(root);
  const project = await makeGitRepo(root, "My App");

  const result = await attachSidecar(project, devcenter);

  assert.equal(result.projectName, "My App");
  assert.equal((await fs.lstat(path.join(project, "AGENTS.md"))).isSymbolicLink(), true);
  assert.equal((await fs.lstat(path.join(project, ".devcenter"))).isSymbolicLink(), true);
  assert.match(await fs.readFile(path.join(project, ".git", "info", "exclude"), "utf8"), /^AGENTS\.md$/m);
  assert.match(await fs.readFile(path.join(project, ".git", "info", "exclude"), "utf8"), /^\.devcenter\/$/m);
  assert.match(await fs.readFile(path.join(project, ".git", "info", "exclude"), "utf8"), /^\.devcenter$/m);
  assert.equal(await git(project, ["status", "--short"]), "");

  const taskFile = path.join(project, ".devcenter", "tasks.yaml");
  await fs.writeFile(taskFile, "- id: TASK-1\n  title: Local edit\n  status: next\n", "utf8");

  assert.equal(await git(project, ["status", "--short"]), "");
  assert.match(await git(devcenter, ["status", "--short", "--untracked-files=all"]), /projects\/My App\/\.devcenter\/tasks\.yaml/);
});

test("attach inside a linked worktree shares the main checkout's sidecar project", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "devcenter-sidecar-"));
  const devcenter = await makeDevCenterRoot(root);
  const project = await makeGitRepo(root, "WorktreeApp");
  await attachSidecar(project, devcenter);

  const worktree = path.join(root, "WorktreeApp-thread");
  await git(project, ["worktree", "add", "-b", "feature/thread", worktree]);

  const result = await attachSidecar(worktree, devcenter);

  assert.equal(result.projectName, "WorktreeApp");
  assert.equal(result.storagePath, path.join(devcenter, "projects", "WorktreeApp"));
  assert.match(result.messages.join("\n"), /linked worktree of/);
  assert.equal((await fs.lstat(path.join(worktree, "AGENTS.md"))).isSymbolicLink(), true);
  assert.equal((await fs.lstat(path.join(worktree, "CLAUDE.md"))).isSymbolicLink(), true);
  assert.equal((await fs.lstat(path.join(worktree, ".devcenter"))).isSymbolicLink(), true);
  assert.equal(await git(worktree, ["status", "--short"]), "");
  await assert.rejects(fs.stat(path.join(devcenter, "projects", "WorktreeApp-thread")), /ENOENT/);
});

test("attach from a subdirectory places links at the checkout root", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "devcenter-sidecar-"));
  const devcenter = await makeDevCenterRoot(root);
  const project = await makeGitRepo(root, "SubdirApp");
  const subdir = path.join(project, "nested", "deep");
  await fs.mkdir(subdir, { recursive: true });

  const result = await attachSidecar(subdir, devcenter);

  assert.equal(result.projectName, "SubdirApp");
  assert.equal(result.projectPath, await fs.realpath(project));
  assert.equal((await fs.lstat(path.join(project, "AGENTS.md"))).isSymbolicLink(), true);
  await assert.rejects(fs.lstat(path.join(subdir, "AGENTS.md")), /ENOENT/);
});

test("devcenter bin resolves its TypeScript loader outside the DevCenter repo", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "devcenter-bin-"));
  const { stdout } = await execFileAsync(path.join(repoRoot, "scripts", "devcenter.mjs"), ["--help"], {
    cwd: root
  });

  assert.match(stdout, /Usage: devcenter <command>/);
});

test("status reports link state, sidecar changes, and tracked memory warnings", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "devcenter-sidecar-"));
  const devcenter = await makeDevCenterRoot(root);
  const project = await makeGitRepo(root, "TrackedApp");
  await fs.mkdir(path.join(project, ".devcenter"));
  await fs.writeFile(path.join(project, "AGENTS.md"), "# Existing\n", "utf8");
  await fs.writeFile(path.join(project, ".devcenter", "project.yaml"), "name: TrackedApp\n", "utf8");
  await git(project, ["add", "AGENTS.md", ".devcenter/project.yaml"]);
  await git(project, ["commit", "-m", "track memory"]);

  await attachSidecar(project, devcenter);
  const status = await statusSidecar(project, devcenter);

  assert.equal(status.exitCode, 0);
  assert.equal(status.agents.isSymlink, false);
  assert.equal(status.devcenter.isSymlink, false);
  assert.deepEqual(status.projectTracked.sort(), [".devcenter/project.yaml", "AGENTS.md"]);
  assert.match(status.warnings.join("\n"), /git rm -r --cached/);
});

test("status exits nonzero for missing required links", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "devcenter-sidecar-"));
  const devcenter = await makeDevCenterRoot(root);
  const project = await makeGitRepo(root, "MissingLinks");

  const status = await statusSidecar(project, devcenter);

  assert.equal(status.exitCode, 1);
  assert.equal(status.agents.exists, false);
  assert.equal(status.devcenter.exists, false);
});

test("doctor repairs missing symlinks, excludes, and sidecar files", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "devcenter-sidecar-"));
  const devcenter = await makeDevCenterRoot(root);
  const project = await makeGitRepo(root, "DoctorApp");

  const result = await doctorSidecar(project, devcenter);
  const status = await statusSidecar(project, devcenter);

  assert.equal(status.exitCode, 0);
  assert.equal(status.agents.expected, true);
  assert.equal(status.devcenter.expected, true);
  assert.equal(status.excludeEntries["AGENTS.md"], true);
  assert.equal(status.excludeEntries[".devcenter"], true);
  assert.equal(await git(project, ["status", "--short"]), "");
  assert.match(result.messages.join("\n"), /created projects\/DoctorApp\/AGENTS\.md/);
});

test("detach removes symlinks and optionally cleans exclude entries", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "devcenter-sidecar-"));
  const devcenter = await makeDevCenterRoot(root);
  const project = await makeGitRepo(root, "DetachApp");

  await attachSidecar(project, devcenter);
  await detachSidecar(project, { devcenterRoot: devcenter, cleanExclude: true });

  await assert.rejects(fs.lstat(path.join(project, "AGENTS.md")), /ENOENT/);
  await assert.rejects(fs.lstat(path.join(project, ".devcenter")), /ENOENT/);
  const exclude = await fs.readFile(path.join(project, ".git", "info", "exclude"), "utf8");
  assert.doesNotMatch(exclude, /^AGENTS\.md$/m);
  assert.doesNotMatch(exclude, /^\.devcenter\/$/m);
  assert.equal(await fs.stat(path.join(devcenter, "projects", "DetachApp", "AGENTS.md")).then((stats) => stats.isFile()), true);
});

async function makeAttachedProject(t: test.TestContext, separateGitDir?: string) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "devcenter-sidecar-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const devcenter = await makeDevCenterRoot(root);
  const project = await makeGitRepo(root, "Shared App");
  if (separateGitDir) {
    const gitDir = path.join(root, separateGitDir);
    await fs.mkdir(path.dirname(gitDir), { recursive: true });
    await git(project, ["init", "--separate-git-dir", gitDir]);
  }
  const exclude = path.resolve(project, await git(project, ["rev-parse", "--git-path", "info/exclude"]));
  await fs.appendFile(exclude, "local-only.txt\r\n");
  const original = await fs.readFile(exclude, "utf8");
  await attachSidecar(project, devcenter);
  return { root, project, exclude, original, options: { devcenterRoot: devcenter, cleanExclude: true } };
}

async function makeAttachedWorktrees(t: test.TestContext, separateGitDir?: string) {
  const fixture = await makeAttachedProject(t, separateGitDir);
  const linked = path.join(fixture.root, "Shared App café");
  await git(fixture.project, ["worktree", "add", "--detach", linked]);
  await attachSidecar(linked, fixture.options.devcenterRoot);
  return { ...fixture, linked };
}

for (const kind of ["standalone", "linked"]) {
  test(`detach preserves trailing spaces in a ${kind} checkout path`, async (t) => {
    const { root, project, exclude, options } = await makeAttachedProject(t);
    const target = `${project}  `;
    const source = path.join(root, "Other App");
    if (kind === "linked") {
      await git(project, ["worktree", "add", "--detach", source]);
    } else {
      await makeGitRepo(root, "Other App");
    }
    // Attach before moving so a path parsing bug can't invalidate the fixture.
    await attachSidecar(source, options.devcenterRoot);
    if (kind === "linked") {
      await git(project, ["worktree", "move", source, target]);
    } else {
      await fs.rename(source, target);
    }
    const attached = await fs.readFile(exclude, "utf8");
    const nested = path.join(target, "sub dir");
    await fs.mkdir(nested);

    const result = await detachSidecar(nested, options);
    assert.equal(result.projectPath, await fs.realpath(target));
    for (const name of ["AGENTS.md", "CLAUDE.md", ".devcenter"]) {
      await assert.rejects(fs.lstat(path.join(target, name)), /ENOENT/);
      assert.ok((await fs.lstat(path.join(project, name))).isSymbolicLink());
    }
    assert.equal(await fs.readFile(exclude, "utf8"), attached);
    if (kind === "linked") {
      assert.match(result.warnings.join("\n"), /another worktree is registered/);
    } else {
      assert.doesNotMatch(await fs.readFile(path.join(target, ".git", "info", "exclude"), "utf8"), /^AGENTS\.md$/m);
    }
  });
}

for (const first of ["main", "linked"]) {
  test(`detach from the ${first} checkout keeps shared excludes until only one worktree remains`, async (t) => {
    const { project, linked, exclude, original, options } = await makeAttachedWorktrees(t);
    const attached = await fs.readFile(exclude, "utf8");

    const [current, remaining] = first === "main" ? [project, linked] : [linked, project];
    const result = await detachSidecar(current, options);
    assert.equal(await git(remaining, ["status", "--short"]), "");
    assert.match(result.warnings.join("\n"), /another worktree/i);
    assert.equal(await fs.readFile(exclude, "utf8"), attached);
    for (const name of ["AGENTS.md", "CLAUDE.md", ".devcenter"]) {
      await assert.rejects(fs.lstat(path.join(current, name)), /ENOENT/);
      assert.ok((await fs.lstat(path.join(remaining, name))).isSymbolicLink());
    }

    const last = await detachSidecar(remaining, options);
    assert.match(last.warnings.join("\n"), /another worktree is registered/);
    assert.equal(await fs.readFile(exclude, "utf8"), attached);

    await git(project, ["worktree", "remove", linked]);
    const cleanup = await detachSidecar(project, options);
    assert.deepEqual(cleanup.warnings, []);
    assert.equal(await fs.readFile(exclude, "utf8"), original);
  });
}

test("detach only checks shared excludes on request and protects a partial attachment", async (t) => {
  const { project, linked, options } = await makeAttachedWorktrees(t);
  await fs.unlink(path.join(linked, "AGENTS.md"));
  await fs.unlink(path.join(linked, ".devcenter"));

  const plain = await detachSidecar(project, { devcenterRoot: options.devcenterRoot });
  assert.deepEqual(plain.warnings, []);
  assert.equal(await git(linked, ["status", "--short"]), "");
  const cleanup = await detachSidecar(project, options);
  assert.match(cleanup.warnings.join("\n"), /another worktree is registered/);
  assert.equal(await git(linked, ["status", "--short"]), "");
});

for (const state of ["stale", "locked", "replaced by another repo"]) {
  test(`detach protects an offline worktree when its checkout is ${state}`, async (t) => {
    const { project, linked, options } = await makeAttachedWorktrees(t);
    const offline = `${linked}-offline`;
    if (state !== "stale") {
      await git(project, ["worktree", "lock", linked]);
    }
    await fs.rename(linked, offline);
    if (state === "replaced by another repo") {
      await git(project, ["init", linked]);
    } else if (state === "locked") {
      await fs.mkdir(linked);
    }

    const result = await detachSidecar(project, options);
    assert.equal(await git(offline, ["status", "--short"]), "");
    assert.match(result.warnings.join("\n"), /another worktree is registered/);
  });
}

for (const layout of ["matching filename", "sparse checkout"]) {
  test(`detach protects a main checkout with a separate Git directory and a ${layout}`, async (t) => {
    const { project, linked, options } = await makeAttachedWorktrees(t, "metadata/.git");
    if (layout === "matching filename") {
      await fs.writeFile(path.join(project, "..", "metadata", "README.md"), "Unrelated file\n");
    } else {
      await git(project, ["sparse-checkout", "set", "--no-cone", "/missing"]);
    }
    const result = await detachSidecar(linked, options);
    assert.equal(await git(project, ["status", "--short"]), "");
    assert.match(result.warnings.join("\n"), /another worktree is registered/);
  });
}

test("detach protects an offline worktree after repair registers its path twice", async (t) => {
  const { project, linked, options } = await makeAttachedWorktrees(t);
  const offline = `${linked}-offline`;
  const replacement = `${linked}-replacement`;
  await git(project, ["worktree", "add", "--detach", replacement]);
  await git(project, ["worktree", "lock", linked]);
  await fs.rename(linked, offline);
  await fs.rename(replacement, linked);
  await git(project, ["worktree", "repair", linked]);
  const list = await git(project, ["worktree", "list", "--porcelain", "-z"]);
  const paths = list.split("\0").filter((field) => field.startsWith("worktree "));
  assert.equal(paths.length, 3);
  assert.equal(new Set(paths).size, 2);

  const result = await detachSidecar(project, options);
  assert.equal(await git(offline, ["status", "--short"]), "");
  assert.match(result.warnings.join("\n"), /another worktree is registered/);
});

for (const current of ["main", "linked"]) {
  test(`detach from ${current} keeps excludes when Git omits a broken registration`, async (t) => {
    const { project, linked, exclude, options } = await makeAttachedWorktrees(t);
    const attached = await fs.readFile(exclude, "utf8");
    const admin = await git(linked, ["rev-parse", "--absolute-git-dir"]);
    await fs.unlink(path.join(admin, "gitdir"));
    const [checkout, other] = current === "main" ? [project, linked] : [linked, project];
    const result = await detachSidecar(checkout, options);
    assert.equal(await fs.readFile(exclude, "utf8"), attached);
    assert.equal(await git(other, ["status", "--short"]), "");
    assert.match(result.warnings.join("\n"), /Kept shared info\/exclude/);
  });
}

for (const kind of ["file", "symlink", "dangling symlink", "unreadable directory"]) {
  test(`detach keeps excludes when the registry check fails (${kind})`, async (t) => {
    const { root, project, exclude, options } = await makeAttachedProject(t);
    const attached = await fs.readFile(exclude, "utf8");
    const registry = path.join(project, ".git", "worktrees");
    if (kind === "file") {
      await fs.writeFile(registry, "");
    } else if (kind === "unreadable directory") {
      await fs.mkdir(registry, { mode: 0 });
      if (await fs.readdir(registry).then(() => true, () => false)) {
        return t.skip("This process can read directories with mode 000.");
      }
    } else {
      const target = path.join(root, "empty registry");
      if (kind === "symlink") {
        await fs.mkdir(target);
      }
      await fs.symlink(target, registry, "dir");
    }
    const result = await detachSidecar(project, options);
    assert.equal(await fs.readFile(exclude, "utf8"), attached);
    assert.match(result.warnings.join("\n"), /Kept shared info\/exclude/);
  });
}

test("detach accepts an empty registry through a checkout alias with a separate Git directory", async (t) => {
  const { root, project, exclude, original, options } = await makeAttachedProject(t, "Git metadata");
  await fs.mkdir(path.join(root, "Git metadata", "worktrees"));
  const alias = path.join(root, "Checkout alias");
  await fs.symlink(project, alias, "dir");
  const result = await detachSidecar(alias, options);
  assert.deepEqual(result.warnings, []);
  assert.equal(await fs.readFile(exclude, "utf8"), original);
});

test("detach keeps excludes when Git cannot enumerate worktrees", async (t) => {
  const { root, project, exclude, options } = await makeAttachedProject(t);
  const attached = await fs.readFile(exclude, "utf8");
  const bin = path.join(root, "test bin");
  await fs.mkdir(bin);
  await fs.writeFile(path.join(bin, "git"), `#!/bin/sh
if [ "$1 $2" = "worktree list" ]; then exit 1; fi
PATH="$ORIGINAL_PATH" exec git "$@"
`, { mode: 0o755 });
  const { stderr } = await execFileAsync(path.join(repoRoot, "scripts", "devcenter.mjs"), ["detach", "--clean-exclude"], {
    cwd: project,
    env: {
      ...process.env,
      DEVCENTER_HOME: options.devcenterRoot,
      ORIGINAL_PATH: process.env.PATH,
      PATH: `${bin}${path.delimiter}${process.env.PATH}`
    }
  });
  assert.match(stderr, /Git could not list worktrees/);
  assert.equal(await fs.readFile(exclude, "utf8"), attached);
});

test("commit stages and commits only the matching sidecar project", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "devcenter-sidecar-"));
  const devcenter = await makeDevCenterRoot(root);
  const project = await makeGitRepo(root, "CommitApp");
  const other = await makeGitRepo(root, "OtherApp");

  await attachSidecar(project, devcenter);
  await attachSidecar(other, devcenter);
  await fs.writeFile(path.join(other, ".devcenter", "tasks.yaml"), "- id: OTHER\n  title: Other change\n  status: next\n", "utf8");

  const result = await commitSidecar(project, "update CommitApp memory", devcenter);
  const committedFiles = await git(devcenter, ["show", "--name-only", "--format=", "HEAD"]);

  assert.match(result.messages.join("\n"), /update CommitApp memory/);
  assert.match(committedFiles, /projects\/CommitApp\/AGENTS\.md/);
  assert.doesNotMatch(committedFiles, /projects\/OtherApp/);
  assert.match(await git(devcenter, ["status", "--short"]), /\?\? projects\/OtherApp\//);

  const noChanges = await commitSidecar(project, "update CommitApp memory", devcenter);
  assert.deepEqual(noChanges.messages, ["No changes to commit for CommitApp."]);
});
