import { execFileSync } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import assert from "node:assert/strict";
import { buildBranchMapRows, dashboardSignals, dirtyWorktreeCount, projectMatchesDashboardFilter, repoStateTone } from "../src/lib/format";
import { defaultStandards } from "./config";
import { collectProject } from "./devcenter";
import { collapseSharedSidecars, discoverProjects, withExtraProjects } from "./discovery";
import { collectWorktrees } from "./git";

async function mkdirp(directory: string): Promise<void> {
  await fs.mkdir(directory, { recursive: true });
}

test("discoverProjects includes direct non-repo directories and nested repos", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "devcenter-discovery-"));
  await mkdirp(path.join(root, "app", ".git"));
  await mkdirp(path.join(root, "group", "nested-app", ".git"));
  await mkdirp(path.join(root, "notes"));

  const projects = await discoverProjects(root, 3);
  const relative = projects.map((project) => ({
    path: path.relative(root, project.path),
    isRepo: project.isRepo
  }));

  assert.deepEqual(relative, [
    { path: "app", isRepo: true },
    { path: "group", isRepo: false },
    { path: path.join("group", "nested-app"), isRepo: true },
    { path: "notes", isRepo: false }
  ]);
});

test("discoverProjects skips excluded root subdirectories", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "devcenter-discovery-"));
  await mkdirp(path.join(root, "active", ".git"));
  await mkdirp(path.join(root, "archive", "old-app", ".git"));

  const projects = await discoverProjects(root, 3, ["archive"]);
  const relative = projects.map((project) => path.relative(root, project.path));

  assert.deepEqual(relative, ["active"]);
});

test("withExtraProjects adds dot-directories outside the scan root and drops missing or duplicate paths", async () => {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), "devcenter-discovery-"));
  const root = path.join(base, "dev");
  await mkdirp(path.join(root, "app", ".git"));
  await mkdirp(path.join(base, ".config-repo", ".git"));

  const discovered = await discoverProjects(root, 3);
  const projects = await withExtraProjects(discovered, [
    path.join(base, ".config-repo"),
    path.join(base, "missing"),
    path.join(root, "app")
  ]);

  assert.deepEqual(
    projects.map((project) => ({ path: path.relative(base, project.path), isRepo: project.isRepo })),
    [
      { path: ".config-repo", isRepo: true },
      { path: path.join("dev", "app"), isRepo: true }
    ]
  );
});

test("collapseSharedSidecars keeps one folder per linked sidecar", async () => {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), "devcenter-discovery-"));
  const home = path.join(base, "home", "projects");
  const root = path.join(base, "dev");
  await mkdirp(path.join(home, "app", ".devcenter"));
  await mkdirp(path.join(home, "tool", ".devcenter"));

  // app: main checkout plus a linked worktree (.git file).
  await mkdirp(path.join(root, "app", ".git"));
  await mkdirp(path.join(root, "app-feature"));
  await fs.writeFile(path.join(root, "app-feature", ".git"), "gitdir: ../app/.git/worktrees/app-feature\n");
  // tool: two separate clones; the one named like the sidecar wins.
  await mkdirp(path.join(root, "a-tool-copy", ".git"));
  await mkdirp(path.join(root, "tool", ".git"));
  // plain: no sidecar, always kept.
  await mkdirp(path.join(root, "plain", ".git"));

  for (const [folder, sidecar] of [["app", "app"], ["app-feature", "app"], ["a-tool-copy", "tool"], ["tool", "tool"]]) {
    await fs.symlink(path.join(home, sidecar, ".devcenter"), path.join(root, folder, ".devcenter"));
  }

  const projects = await collapseSharedSidecars(await discoverProjects(root, 3));

  assert.deepEqual(
    projects.map((project) => path.relative(root, project.path)),
    ["app", "plain", "tool"]
  );
});

test("Projects reports changes only in discovered worktrees sharing the selected checkout's sidecar", async (t) => {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), "devcenter-siblings-"));
  t.after(() => fs.rm(base, { recursive: true, force: true }));

  // Isolate both fixture commands and collectProject's Git reads from host config and hooks.
  const originalEnv = process.env;
  process.env = {
    ...Object.fromEntries(Object.entries(originalEnv).filter(([key]) => !key.startsWith("GIT_"))),
    HOME: base,
    XDG_CONFIG_HOME: path.join(base, ".config"),
    GIT_CONFIG_GLOBAL: os.devNull,
    GIT_CONFIG_NOSYSTEM: "1"
  };
  t.after(() => {
    process.env = originalEnv;
  });

  const root = path.join(base, "dev");
  const main = path.join(root, "app");
  const sibling = path.join(root, "app feature "); // The trailing space is part of the checkout name.
  const copy = path.join(root, "copy");
  const reused = path.join(root, "reused");
  const outside = path.join(base, "outside");
  const sidecar = path.join(base, "home", "app", ".devcenter");
  await mkdirp(main);
  await mkdirp(sidecar);
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: main, env: process.env, encoding: "utf8", stdio: "pipe" }).trim();
  git("init", "--template=", "-b", "main");
  await fs.writeFile(path.join(main, ".gitignore"), ".devcenter\n");
  git("add", ".gitignore");
  git("-c", "user.name=Test", "-c", "user.email=test@example.com", "commit", "-m", "init");
  git("worktree", "add", "-b", "feature/search", sibling);
  git("worktree", "add", "--detach", outside);
  git("clone", "--template=", main, copy);
  // A stale registration can point at a worktree of the other clone.
  git("worktree", "add", "--detach", reused);
  await fs.rename(reused, path.join(base, "moved"));
  git("-C", copy, "worktree", "add", "--detach", reused);
  for (const dir of [main, sibling, copy, outside, reused]) {
    await fs.symlink(sidecar, path.join(dir, ".devcenter"));
  }
  for (const dir of [copy, outside, reused]) {
    await fs.writeFile(path.join(dir, "untracked"), "ignored by the board");
  }

  const projects = await collapseSharedSidecars(await discoverProjects(root, 2));
  assert.deepEqual(projects.map((project) => project.path), [main]);
  const [project] = projects;
  const scan = (selected = project) =>
    collectProject(selected.path, root, defaultStandards, selected.isRepo, selected.siblingPaths);
  const clean = await scan();
  assert.equal(projectMatchesDashboardFilter(clean, "clean"), true);
  assert.equal(projectMatchesDashboardFilter(clean, "dirty"), false);

  // Git can exit successfully with no changes and a warning about an unreadable directory.
  for (const checkout of [main, sibling]) {
    const blocked = path.join(checkout, "blocked");
    await mkdirp(blocked);
    await fs.writeFile(path.join(blocked, "hidden"), "new work");
    await fs.chmod(blocked, 0);
    try {
      assert.equal(projectMatchesDashboardFilter(await scan(), "clean"), false);
    } finally {
      await fs.chmod(blocked, 0o755);
      await fs.rm(blocked, { recursive: true });
    }
  }

  await fs.writeFile(path.join(sibling, "untracked"), "new work");
  const changed = await scan();
  assert.equal(projectMatchesDashboardFilter(changed, "dirty"), true);
  assert.equal(projectMatchesDashboardFilter(changed, "clean"), false);
  assert.equal(repoStateTone(changed).label, "Dirty worktree");
  assert.equal(dirtyWorktreeCount(changed), 1);
  assert.ok(changed.attention.includes("dirty worktree"));
  assert.ok(dashboardSignals(changed).includes("feature/search dirty"));
  assert.equal(changed.git.dirty, false);
  assert.deepEqual(changed.git.dirtyFiles, []);
  assert.equal(changed.git.uncommittedCount, 0);
  assert.equal(changed.git.untrackedCount, 0);

  // A linked checkout can point at its administrative directory with a symlink.
  const marker = path.join(sibling, ".git");
  const admin = git("-C", sibling, "rev-parse", "--absolute-git-dir");
  await fs.rename(marker, path.join(base, "gitfile"));
  await fs.symlink(admin, marker);
  const [linkedProject] = await collapseSharedSidecars(await discoverProjects(root, 2));
  assert.ok(linkedProject.siblingPaths?.includes(sibling));
  assert.equal(repoStateTone(await scan(linkedProject)).label, "Dirty worktree");
  await fs.unlink(marker);
  await fs.symlink(path.join(base, "missing"), marker);
  const [brokenProject] = await collapseSharedSidecars(await discoverProjects(root, 2));
  assert.equal(repoStateTone(await scan(brokenProject)).label, "Unknown");
  await fs.unlink(marker);
  await fs.rename(path.join(base, "gitfile"), marker);

  // The display limit must not hide a discovered sibling behind unrelated entries.
  const registry = Array.from({ length: 50 }, (_, index) => `worktree ${base}/other-${index}`);
  const entry = `worktree ${await fs.realpath(sibling)}\nHEAD ${git("rev-parse", "HEAD")}\nbranch refs/heads/feature/search`;
  registry.push(entry);
  const crowded = await collectWorktrees(main, [sibling], registry.join("\n"));
  assert.equal(crowded.worktrees.length, 50);
  assert.ok(crowded.worktrees.some((tree) => tree.siblingStatus === "dirty"));

  // Git can omit a broken backlink or retain stale entries after a move or repair.
  const stale = entry.replace("feature/search", "feature/old");
  for (const listing of [undefined, `worktree ${main}`, stale, `${stale}\n\n${entry}`, `${entry}\n\n${stale}`]) {
    const state = await collectWorktrees(main, [sibling], listing);
    const unavailable = { ...clean, git: { ...clean.git, ...state } };
    assert.equal(repoStateTone(unavailable).label, "Unknown");
    assert.equal(projectMatchesDashboardFilter(unavailable, "clean"), false);
    assert.equal(projectMatchesDashboardFilter(unavailable, "dirty"), false);
    assert.ok(dashboardSignals(unavailable).includes("worktree status unknown"));
    assert.ok(!buildBranchMapRows(unavailable).some((row) => row.worktreePath === sibling));
  }

  // The sibling can switch branches and move after Git lists it but before realpath runs.
  const oldPath = await fs.realpath(sibling);
  const destination = path.join(base, "relocated");
  const alias = path.join(base, "dev-link");
  await fs.symlink(root, alias);
  const beforeMove = git("worktree", "list", "--porcelain", "-z");
  assert.equal(buildBranchMapRows(clean).find((row) => row.name === "feature/search")?.worktreePath, oldPath);
  git("-C", sibling, "switch", "-c", "feature/relocated");
  git("worktree", "move", sibling, destination);
  for (const dir of [sibling, path.join(alias, path.basename(sibling))]) {
    const state = await collectWorktrees(main, [dir], beforeMove);
    const duringMove = { ...clean, git: { ...clean.git, ...state } };
    assert.equal(repoStateTone(duringMove).label, "Unknown");
    const rows = buildBranchMapRows(duringMove);
    assert.ok(!rows.some((row) => row.worktreePath === oldPath));
    assert.equal(rows.find((row) => row.current)?.worktreePath, await fs.realpath(main));
  }
  git("worktree", "move", destination, sibling);
  git("-C", sibling, "switch", "feature/search");

  // The old spelling can still resolve on case-insensitive filesystems.
  const renamed = path.join(root, "APP");
  await fs.rename(main, renamed);
  const moved = await collectProject(renamed, root, defaultStandards, true, [sibling]);
  assert.equal(projectMatchesDashboardFilter(moved, "clean"), false);
  await fs.rename(renamed, main);

  // Don't name a branch we didn't have the budget to verify.
  const others = Array.from({ length: 8 }, (_, index) => path.join(base, `checkout-${index}`));
  for (const dir of others) git("worktree", "add", "--detach", dir);
  const head = git("rev-parse", "HEAD");
  const listed = await Promise.all(others.map(async (dir) => `worktree ${await fs.realpath(dir)}\nHEAD ${head}\ndetached`));
  const capped = await collectWorktrees(main, [...others, sibling], [...listed, stale].join("\n\n"));
  const overBudget = { ...clean, git: { ...clean.git, ...capped } };
  assert.equal(repoStateTone(overBudget).label, "Unknown");
  assert.ok(dashboardSignals(overBudget).includes("worktree status unknown"));
  assert.ok(!dashboardSignals(overBudget).some((signal) => signal.includes("feature/old")));

  // Trimming the common directory can identify a different, existing directory.
  const separate = path.join(base, "separate");
  const linked = path.join(base, "linked");
  const metadata = path.join(base, "metadata");
  await mkdirp(metadata);
  git("clone", "--template=", `--separate-git-dir=${metadata} `, main, separate);
  git("-C", separate, "worktree", "add", "--detach", linked);
  await fs.writeFile(path.join(linked, "untracked"), "new work");
  const separateProject = await collectProject(separate, base, defaultStandards, true, [linked]);
  assert.equal(projectMatchesDashboardFilter(separateProject, "dirty"), true);

  // A broken index fails status but leaves the worktree registered and discoverable.
  await fs.writeFile(path.join(git("-C", sibling, "rev-parse", "--absolute-git-dir"), "index"), "invalid");
  const unknown = await scan();
  assert.equal(repoStateTone(unknown).label, "Unknown");
  assert.equal(projectMatchesDashboardFilter(unknown, "clean"), false);
  assert.equal(projectMatchesDashboardFilter(unknown, "dirty"), false);
  assert.ok(dashboardSignals(unknown).includes("worktree status unknown"));
  assert.ok(!buildBranchMapRows(unknown).some((row) => row.worktreePath === sibling));

  await fs.writeFile(path.join(main, "local"), "local work");
  const local = await scan();
  assert.equal(projectMatchesDashboardFilter(local, "dirty"), true);
  assert.equal(local.git.untrackedCount, 1);
  assert.equal(dirtyWorktreeCount(local), 1);
});
