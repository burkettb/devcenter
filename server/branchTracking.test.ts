import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { branchTrackingMetric, dashboardSignals, formatAheadBehind, projectMatchesDashboardFilter } from "../src/lib/format";
import { defaultStandards } from "./config";
import { collectProject } from "./devcenter";
import { parseLocalBranches } from "./git";

test("branch comparisons distinguish missing, unconfigured and even upstreams", () => {
  const branches = parseLocalBranches(
    [
      "topic\torigin/topic\t\t[gone]",
      "scratch\t\t\t",
      "main\torigin/main\t\t",
      "work\torigin/work\t\t[ahead 2, behind 1]"
    ].join("\n")
  );

  assert.deepEqual(branches.map(formatAheadBehind), ["Upstream missing", "No upstream", "Even", "2 ahead / 1 behind"]);
  assert.equal(formatAheadBehind({ name: "work", upstream: "origin/work", ahead: 0 }), "Unknown");
});

test("a missing tracking ref does not imply unpushed commits", async (t) => {
  const repo = await fs.mkdtemp(path.join(os.tmpdir(), "devcenter-tracking-"));
  t.after(() => fs.rm(repo, { recursive: true, force: true }));
  const git = (...args: string[]) => execFileSync("git", args, { cwd: repo, stdio: "pipe" });
  git("init", "-b", "topic");
  git("config", "user.name", "Test");
  git("config", "user.email", "test@example.com");
  git("commit", "--allow-empty", "-m", "base");
  git("remote", "add", "origin", ".");
  git("config", "branch.topic.remote", "origin");
  git("config", "branch.topic.merge", "refs/heads/topic");

  const project = await collectProject(repo, repo, defaultStandards);
  assert.deepEqual(branchTrackingMetric(project.git), { label: "Upstream", value: "Missing" });
  assert.deepEqual(dashboardSignals(project), ["upstream missing"]);
  assert.equal(projectMatchesDashboardFilter(project, "unpushed"), false);
  assert.equal(project.attention.includes("unpushed"), false);

  git("switch", "--detach");
  const detached = await collectProject(repo, repo, defaultStandards);
  assert.deepEqual(branchTrackingMetric(detached.git), { label: "HEAD", value: "Detached" });
  assert.deepEqual(dashboardSignals(detached), []);

  git("switch", "-c", "scratch");
  const local = await collectProject(repo, repo, defaultStandards);
  assert.deepEqual(branchTrackingMetric(local.git), { label: "Upstream", value: "Not set" });
  assert.deepEqual(dashboardSignals(local), []);

  git("update-ref", "refs/remotes/origin/topic", "HEAD");
  git("switch", "topic");
  const synced = await collectProject(repo, repo, defaultStandards);
  assert.deepEqual(branchTrackingMetric(synced.git), { label: "Ahead / Behind", value: "0 / 0" });
  assert.deepEqual(dashboardSignals(synced), []);

  git("commit", "--allow-empty", "-m", "work");
  const ahead = await collectProject(repo, repo, defaultStandards);
  assert.deepEqual(branchTrackingMetric(ahead.git), { label: "Ahead / Behind", value: "1 / 0" });
  assert.deepEqual(dashboardSignals(ahead), ["ahead 1"]);
});
