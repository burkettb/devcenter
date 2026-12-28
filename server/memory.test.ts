import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import { attachSidecar } from "./sidecar";
import { addTask, appendAgentLog, deleteTask, listProjects, listTasks, setTaskStatus, sweepBacklogToInbox, syncMemory } from "./memory";

const summary = { what: "Try a restore", why: "Verify the backup", done_when: ["Files match"] };
const execFileAsync = promisify(execFile);

async function git(cwd: string, args: string[]): Promise<string> {
  const { stdout } = await execFileAsync("git", args, { cwd });
  return stdout.trim();
}

async function makeGitRepo(root: string, name: string): Promise<string> {
  const repo = path.join(root, name);
  await fs.mkdir(repo, { recursive: true });
  await git(repo, ["init"]);
  await git(repo, ["config", "user.name", "DevCenter Test"]);
  await git(repo, ["config", "user.email", "devcenter@example.com"]);
  await fs.writeFile(path.join(repo, "README.md"), `# ${name}\n`, "utf8");
  await git(repo, ["add", "README.md"]);
  await git(repo, ["commit", "-m", "init"]);
  return repo;
}

async function makeWorkspace(): Promise<{ root: string; devcenter: string; project: string }> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "devcenter-memory-"));
  const devcenter = await makeGitRepo(root, "devcenter");
  const project = await makeGitRepo(root, "My App");
  await attachSidecar(project, devcenter);
  return { root, devcenter, project };
}

test("task add, list, and status transitions round-trip through tasks.yaml", async () => {
  const { devcenter, project } = await makeWorkspace();

  const added = await addTask(project, "Ship the feature", { ...summary, priority: "high" }, devcenter);
  assert.match(added.messages[0], /added \[inbox\] MA-001 Ship the feature \(high\)/);

  await addTask(project, "Second task", {}, devcenter);
  const listed = await listTasks(project, devcenter);
  assert.equal(listed.messages.length, 2);

  const started = await setTaskStatus(project, "ma-001", "in_progress", devcenter);
  assert.match(started.messages[0], /\[in_progress\] MA-001/);

  const done = await setTaskStatus(project, "MA-001", "done", devcenter);
  assert.match(done.messages[0], /\[done\]/);

  const after = await listTasks(project, devcenter);
  assert.match(after.messages.join("\n"), /MA-002 Second task/);
  assert.match(after.messages.join("\n"), /\(1 done\)/);

  const raw = await fs.readFile(path.join(devcenter, "projects", "My App", ".devcenter", "tasks.yaml"), "utf8");
  assert.match(raw, /Done \d{4}-\d{2}-\d{2}\./);

  await assert.rejects(setTaskStatus(project, "MA-999", "done", devcenter), /No task with id/);
  await assert.rejects(setTaskStatus(project, "MA-002", "bogus", devcenter), /Unknown status/);
});

test("log appends dated entries and groups same-day notes under one heading", async () => {
  const { devcenter, project } = await makeWorkspace();

  await appendAgentLog(project, "First note", devcenter);
  await appendAgentLog(project, "Second note", devcenter);

  const log = await fs.readFile(path.join(devcenter, "projects", "My App", ".devcenter", "agent-log.md"), "utf8");
  const today = new Date().toISOString().slice(0, 10);
  const headings = log.split("\n").filter((line) => line === `## ${today}`);
  assert.equal(headings.length, 1);
  assert.match(log, /- First note\n- Second note\n$/);
});

test("list summarizes attached projects with task counts", async () => {
  const { devcenter, project } = await makeWorkspace();
  await addTask(project, "Open work", {}, devcenter);
  await addTask(project, "Blocked work", { ...summary, status: "blocked" }, devcenter);

  const listed = await listProjects(devcenter);
  assert.equal(listed.messages.length, 1);
  assert.match(listed.messages[0], /My App/);
  assert.match(listed.messages[0], /2 open \(1 blocked\), 0 done/);
});

test("sync commits memory changes and warns when no remote exists", async () => {
  const { devcenter, project } = await makeWorkspace();
  await addTask(project, "Sync me", {}, devcenter);

  const synced = await syncMemory(devcenter);
  assert.match(synced.messages[0], /sync project memory/);
  assert.match(synced.warnings[0], /No origin remote/);

  const status = await git(devcenter, ["status", "--short", "--", "projects", "standards"]);
  assert.equal(status, "");

  const again = await syncMemory(devcenter);
  assert.match(again.messages[0], /No memory changes/);
});

test("attach links CLAUDE.md and materializes merged global standards in the sidecar", async () => {
  const { devcenter, project } = await makeWorkspace();

  const claude = await fs.lstat(path.join(project, "CLAUDE.md"));
  assert.equal(claude.isSymbolicLink(), true);
  const instructions = await fs.readFile(path.join(project, "AGENTS.md"), "utf8");
  assert.equal(await fs.readFile(path.join(project, "CLAUDE.md"), "utf8"), instructions);
  assert.match(instructions, /devcenter task list/);
  assert.match(instructions, /global-standards\.yaml` before branching/);
  assert.doesNotMatch(instructions, /^@\.devcenter\//m);

  // The snapshot is a generated regular file merging the app repo's defaults
  // with the home repo's overlay — not a symlink into the home repo.
  const snapshotStats = await fs.lstat(path.join(project, ".devcenter", "global-standards.yaml"));
  assert.equal(snapshotStats.isSymbolicLink(), false);
  const viaProject = await fs.readFile(path.join(project, ".devcenter", "global-standards.yaml"), "utf8");
  assert.match(viaProject, /Generated by devcenter/);
  assert.match(viaProject, /branch_naming/);

  const exclude = await fs.readFile(path.join(project, ".git", "info", "exclude"), "utf8");
  assert.match(exclude, /^CLAUDE\.md$/m);
});

test("task status changes keep fields the CLI does not model", async () => {
  const { devcenter, project } = await makeWorkspace();
  const tasksPath = path.join(devcenter, "projects", "My App", ".devcenter", "tasks.yaml");
  await fs.writeFile(tasksPath, "- id: DC-007\n  title: Keep me\n  what: Check\n  why: Verify\n  done_when: Confirmed\n  status: next\n  created: 2026-01-02\n  source: audit\n", "utf8");

  await setTaskStatus(project, "DC-007", "in_progress", devcenter);
  const raw = await fs.readFile(tasksPath, "utf8");
  assert.match(raw, /created: 2026-01-02/);
  assert.match(raw, /source: audit/);

  // New ids continue the prefix already in use, not the project initials.
  const added = await addTask(project, "Follow-up", {}, devcenter);
  assert.match(added.messages[0], /DC-008/);
});

test("task rm deletes one task", async () => {
  const { devcenter, project } = await makeWorkspace();
  await addTask(project, "Keep", {}, devcenter);
  await addTask(project, "Drop", {}, devcenter);

  const removed = await deleteTask(project, "ma-002", devcenter);
  assert.match(removed.messages[0], /deleted MA-002 Drop/);
  const listed = await listTasks(project, devcenter);
  assert.deepEqual(listed.messages, ["[inbox] MA-001 Keep"]);
  await assert.rejects(deleteTask(project, "MA-002", devcenter), /No task with id/);
});

test("sweep moves backlog to the inbox, with dry-run and --all", async () => {
  const { devcenter, project } = await makeWorkspace();
  await addTask(project, "Old idea", { ...summary, status: "backlog" }, devcenter);
  await addTask(project, "Active", { ...summary, status: "next" }, devcenter);

  const dry = await sweepBacklogToInbox(project, { dryRun: true }, devcenter);
  assert.match(dry.messages.join("\n"), /Would move 1 task to the inbox/);
  assert.match((await listTasks(project, devcenter)).messages.join("\n"), /\[backlog\] MA-001/);

  const swept = await sweepBacklogToInbox(project, { all: true }, devcenter);
  assert.match(swept.messages.join("\n"), /My App: 1 backlog → inbox/);
  const after = (await listTasks(project, devcenter)).messages.join("\n");
  assert.match(after, /\[inbox\] MA-001 Old idea/);
  assert.match(after, /\[next\] MA-002 Active/);
});

test("agents can capture an incomplete ticket but cannot schedule it until described", async () => {
  const { devcenter, project } = await makeWorkspace();
  await assert.rejects(addTask(project, "Draft", { status: "next" }, devcenter), /What, Why, Done when/);
  await addTask(project, "Draft", { what: "Try a restore", done_when: [" "] }, devcenter);
  await assert.rejects(setTaskStatus(project, "MA-001", "in_progress", devcenter), /Why, Done when/);
  assert.match((await listTasks(project, devcenter)).messages[0], /inbox/);
});

test("sync includes board questions and their pictures", async () => {
  const { devcenter } = await makeWorkspace();
  await fs.writeFile(path.join(devcenter, "questions.yaml"), "[]\n");
  await fs.mkdir(path.join(devcenter, "questions"));
  for (const name of ["a.png", "b.png"]) await fs.writeFile(path.join(devcenter, "questions", name), name);
  await syncMemory(devcenter);
  assert.equal(await git(devcenter, ["ls-files", "questions", "questions.yaml"]), "questions.yaml\nquestions/a.png\nquestions/b.png");
  await git(devcenter, ["rm", "questions/a.png"]);
  await fs.unlink(path.join(devcenter, "questions", "b.png"));
  await syncMemory(devcenter);
  assert.equal(await git(devcenter, ["ls-files", "questions"]), "");
  assert.equal(await git(devcenter, ["status", "--short"]), "");
});

test("sync includes the shortlist and its removal without staging unrelated files", async () => {
  const { devcenter } = await makeWorkspace();
  const file = path.join(devcenter, "shortlist.yaml");
  await fs.writeFile(file, "[]\n");
  await fs.writeFile(path.join(devcenter, "local.txt"), "private");
  await syncMemory(devcenter);
  assert.equal(await git(devcenter, ["show", "HEAD:shortlist.yaml"]), "[]");
  await fs.unlink(file);
  await syncMemory(devcenter);
  assert.equal(await git(devcenter, ["ls-files", "shortlist.yaml"]), "");
  await fs.writeFile(file, "[]\n");
  await syncMemory(devcenter);
  await git(devcenter, ["rm", "shortlist.yaml"]);
  await syncMemory(devcenter);
  assert.equal(await git(devcenter, ["ls-tree", "HEAD", "--", "shortlist.yaml"]), "");
  assert.equal(await git(devcenter, ["status", "--short"]), "?? local.txt");
});
