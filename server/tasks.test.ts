import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";
import YAML from "yaml";
import { triageActionForKey } from "../src/lib/triage";
import { createProjectTask, deleteProjectTask, updateProjectTask } from "./devcenter";

const tempRoots: string[] = [];

async function makeProject(tasks: unknown[]): Promise<string> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "devcenter-tasks-"));
  tempRoots.push(root);
  await fs.mkdir(path.join(root, ".devcenter"), { recursive: true });
  await fs.writeFile(path.join(root, ".devcenter", "tasks.yaml"), YAML.stringify(tasks), "utf8");
  return root;
}

async function readRawTasks(root: string): Promise<Record<string, unknown>[]> {
  const raw = await fs.readFile(path.join(root, ".devcenter", "tasks.yaml"), "utf8");
  return YAML.parse(raw) as Record<string, unknown>[];
}

after(async () => {
  await Promise.all(tempRoots.map((root) => fs.rm(root, { recursive: true, force: true })));
});

describe("updateProjectTask", () => {
  it("updates provided fields and returns the normalized list", async () => {
    const root = await makeProject([
      { id: "AB-001", title: "First", status: "backlog", priority: "medium" },
      { id: "AB-002", title: "Second", status: "next", what: "Try it", why: "Verify", done_when: ["Passed"] }
    ]);

    const tasks = await updateProjectTask(root, "AB-002", { status: "in_progress", priority: "high", notes: "Started." });

    const updated = tasks.find((task) => task.id === "AB-002");
    assert.equal(updated?.status, "in_progress");
    assert.equal(updated?.priority, "high");
    assert.equal(updated?.notes, "Started.");

    const untouched = tasks.find((task) => task.id === "AB-001");
    assert.equal(untouched?.status, "backlog");
  });

  it("preserves fields the app does not model", async () => {
    const root = await makeProject([
      { id: "AB-001", title: "First", status: "backlog", created: "2026-01-01", source: "codex" }
    ]);

    await updateProjectTask(root, "AB-001", { status: "done" });

    const raw = await readRawTasks(root);
    assert.equal(raw[0].created, "2026-01-01");
    assert.equal(raw[0].source, "codex");
    assert.equal(raw[0].status, "done");
  });

  it("matches task ids case-insensitively", async () => {
    const root = await makeProject([{ id: "AB-001", title: "First", status: "backlog" }]);

    const tasks = await updateProjectTask(root, "ab-001", { title: "Renamed" });

    assert.equal(tasks[0].title, "Renamed");
  });

  it("rejects unknown statuses", async () => {
    const root = await makeProject([{ id: "AB-001", title: "First", status: "backlog" }]);

    await assert.rejects(() => updateProjectTask(root, "AB-001", { status: "someday" }), /Unknown status/);
  });

  it("rejects empty titles", async () => {
    const root = await makeProject([{ id: "AB-001", title: "First", status: "backlog" }]);

    await assert.rejects(() => updateProjectTask(root, "AB-001", { title: "   " }), /cannot be empty/);
  });

  it("rejects unknown task ids", async () => {
    const root = await makeProject([{ id: "AB-001", title: "First", status: "backlog" }]);

    await assert.rejects(() => updateProjectTask(root, "AB-999", { status: "done" }), /No task with id/);
  });

  it("rejects projects without a tasks file", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "devcenter-tasks-"));
    tempRoots.push(root);

    await assert.rejects(() => updateProjectTask(root, "AB-001", { status: "done" }), /no \.devcenter\/tasks\.yaml/);
  });
});

describe("createProjectTask", () => {
  it("appends an inbox task with the project's existing id prefix", async () => {
    const root = await makeProject([{ id: "GW-009", title: "Existing", status: "next", created: "2026-01-01" }]);
    const created = await createProjectTask(root, { title: "  New one  ", notes: "why" });
    assert.equal(created.id, "GW-010");

    const raw = await readRawTasks(root);
    assert.equal(raw.length, 2);
    assert.equal(raw[0].created, "2026-01-01");
    const { updated, ...fields } = raw[1];
    assert.equal(updated, created.tasks[1].updated);
    assert.ok(Number.isFinite(Date.parse(String(updated))));
    assert.deepEqual(fields, { id: "GW-010", title: "New one", status: "inbox", priority: "medium", branch: "", notes: "why" });
  });

  it("rejects empty titles and unknown statuses", async () => {
    const root = await makeProject([]);
    await assert.rejects(createProjectTask(root, { title: " " }), /cannot be empty/);
    await assert.rejects(createProjectTask(root, { title: "x", status: "pending" }), /Unknown status/);
  });
});

describe("inbox triage shortcuts", () => {
  it("keeps the next task when d repeats after the first deletion saves", async () => {
    const root = await makeProject([
      { id: "A-001", title: "First", status: "inbox" },
      { id: "A-002", title: "Second", status: "inbox" }
    ]);

    async function pressDelete(repeat: boolean) {
      if (triageActionForKey({ key: "d", repeat }) === "delete") {
        const [current] = await readRawTasks(root);
        await deleteProjectTask(root, String(current.id));
      }
    }

    await pressDelete(false);
    assert.deepEqual((await readRawTasks(root)).map((task) => task.id), ["A-002"]);
    await pressDelete(true);
    assert.deepEqual((await readRawTasks(root)).map((task) => task.id), ["A-002"]);
  });

  it("allows held navigation keys", () => {
    assert.equal(triageActionForKey({ key: "j", repeat: true }), "skip");
    assert.equal(triageActionForKey({ key: "s", repeat: true }), "skip");
    assert.equal(triageActionForKey({ key: "k", repeat: true }), "back");
  });
});

describe("deleteProjectTask", () => {
  it("removes the task and keeps the rest untouched", async () => {
    const root = await makeProject([
      { id: "A-001", title: "Keep", status: "next", source: "audit" },
      { id: "A-002", title: "Drop", status: "inbox" }
    ]);
    const tasks = await deleteProjectTask(root, "a-002");
    assert.deepEqual(tasks.map((task) => task.id), ["A-001"]);
    assert.equal((await readRawTasks(root))[0].source, "audit");
    await assert.rejects(deleteProjectTask(root, "A-002"), /No task with id/);
  });
});

it("requires a summary on scheduling, but accepts inbox drafts and a combined edit", async () => {
  const root = await makeProject([]);
  await assert.rejects(createProjectTask(root, { title: "A", status: "next", why: "  " }), /What, Why, Done when/);
  const { id } = await createProjectTask(root, { title: "Draft", what: "Do it" });
  await assert.rejects(updateProjectTask(root, id, { status: "next" }), /Why, Done when/);
  assert.equal((await readRawTasks(root))[0].status, "inbox");
  const [task] = await updateProjectTask(root, id, {
    status: "blocked", why: "To launch", done_when: ["Released"], blocked_on: "Design approval"
  });
  assert.equal(task.blocked_on, "Design approval");
  await assert.rejects(updateProjectTask(root, id, { done_when: [] }), /Done when/);
});

it("restores the exact deleted record, under a new ID if the old one was reused", async () => {
  const record = { id: "AB-002", title: "Keep", status: "inbox", notes: "Detail", source: { links: ["one"] } };
  const root = await makeProject([{ id: "AB-001", title: "Other" }, record]);
  const { removeForUndo } = await import("./devcenter");
  const deletion = await removeForUndo(root, record.id);
  await deletion.restore();
  assert.deepEqual((await readRawTasks(root))[1], record);
  const second = await removeForUndo(root, record.id);
  const { id } = await createProjectTask(root, { title: "New" });
  assert.equal(id, record.id);
  await second.restore();
  const restored = await readRawTasks(root);
  assert.deepEqual(restored.map(({ id: taskId, title }) => [taskId, title]), [["AB-001", "Other"], ["AB-003", "Keep"], ["AB-002", "New"]]);
  assert.deepEqual(restored[1].source, record.source);
});
