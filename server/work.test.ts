import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";
import YAML from "yaml";
import { deleteProjectTask, updateProjectTask } from "./devcenter";
import { addTask, describeTask } from "./memory";
import { discoverProjects } from "./discovery";
import { collectWork, readThreads, saveThread } from "./work";

const tempRoots: string[] = [];

async function makeHome(projects: Record<string, unknown[] | string>): Promise<string> {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), "devcenter-work-"));
  tempRoots.push(home);
  for (const [name, tasks] of Object.entries(projects)) {
    const folder = path.join(home, "projects", name, ".devcenter");
    await fs.mkdir(folder, { recursive: true });
    await fs.writeFile(path.join(folder, "tasks.yaml"), typeof tasks === "string" ? tasks : YAML.stringify(tasks), "utf8");
  }
  return home;
}

async function rawTasks(project: string): Promise<Record<string, unknown>[]> {
  return YAML.parse(await fs.readFile(path.join(project, ".devcenter", "tasks.yaml"), "utf8")) as Record<string, unknown>[];
}

after(async () => {
  await Promise.all(tempRoots.map((root) => fs.rm(root, { recursive: true, force: true })));
});

describe("collectWork", () => {
  it("lists every project in the home, with a checkout only when one links back", async () => {
    const home = await makeHome({ alpha: [{ id: "A-1", title: "One", what: "Do one." }], beta: [] });
    const scan = await fs.mkdtemp(path.join(os.tmpdir(), "devcenter-scan-"));
    tempRoots.push(scan);
    const alpha = path.join(scan, "company", "alpha");
    await fs.mkdir(path.join(alpha, ".git"), { recursive: true });
    await fs.symlink(path.join(home, "projects", "alpha", ".devcenter"), path.join(alpha, ".devcenter"));
    await fs.mkdir(path.join(scan, "beta"));

    const work = await collectWork(home, (await discoverProjects(scan, 3)).map((project) => project.path));

    assert.deepEqual(work.projects.map((project) => project.name), ["alpha", "beta"]);
    assert.equal(work.projects[0].checkout, alpha);
    assert.equal(work.projects[1].checkout, undefined);
    assert.equal(work.projects[0].tasks[0].what, "Do one.");
    assert.deepEqual(work.threads, []);
  });

  it("warns when a task file is valid YAML but not a list", async () => {
    const work = await collectWork(await makeHome({ alpha: "tasks:\n  - id: A-1\n    title: Hidden\n" }), []);
    assert.match(work.warnings.join(" "), /expected a list/);
  });

  it("warns about a broken task file instead of hiding it", async () => {
    const home = await makeHome({ alpha: "- id: [broken", beta: [{ id: "B-1", title: "Fine" }] });
    const work = await collectWork(home, []);
    assert.equal(work.warnings.length, 1);
    assert.match(work.warnings[0], /alpha\/tasks\.yaml/);
    assert.equal(work.projects.find((project) => project.name === "beta")?.tasks.length, 1);
  });
});

describe("thread cards", () => {
  it("creates, updates and settles a card without losing other fields", async () => {
    const home = await makeHome({});
    await saveThread(home, "t1", { title: "Research", state: "needs_you", action_items: ["Pick one, or both."] });
    await saveThread(home, "t1", { state: "settled" });
    const [thread] = await readThreads(home);
    assert.equal(thread.state, "settled");
    assert.equal(thread.hiddenFrom, "needs_you");
    assert.deepEqual(thread.action_items, ["Pick one, or both."]);
  });

  it("keeps every card when several agents save at once", async () => {
    const home = await makeHome({});
    await Promise.all(["a", "b", "c", "d", "e"].map((id) => saveThread(home, id, { title: id })));
    assert.equal((await readThreads(home)).length, 5);
  });

  it("rejects unknown states and untitled new cards", async () => {
    const home = await makeHome({});
    await assert.rejects(saveThread(home, "t1", { title: "X", state: "nope" as never }), /Unknown thread state/);
    await assert.rejects(saveThread(home, "t1", { state: "settled" }), /Pass a title/);
  });
});

describe("readable ticket fields", () => {
  it("edits the summary, clears empty fields and keeps unknown ones", async () => {
    const home = await makeHome({ alpha: [{ id: "A-1", title: "One", flag: "Looks done: yes.", source: "scan" }] });
    const project = path.join(home, "projects", "alpha");
    await updateProjectTask(project, "A-1", { what: "Plain.", done_when: ["It works, and ships."], flag: "" });
    const [task] = await rawTasks(project);
    assert.equal(task.what, "Plain.");
    assert.deepEqual(task.done_when, ["It works, and ships."]);
    assert.equal("flag" in task, false);
    assert.equal(task.source, "scan");
  });

  it("keeps every edit when the board and agents write at once", async () => {
    const home = await makeHome({ alpha: ["1", "2", "3", "4"].map((id) => ({ id: `A-${id}`, title: id, status: "next" })) });
    const project = path.join(home, "projects", "alpha");
    await Promise.all(["1", "2", "3", "4"].map((id) => updateProjectTask(project, `A-${id}`, { status: "done" })));
    assert.deepEqual((await rawTasks(project)).map((task) => task.status), ["done", "done", "done", "done"]);
    assert.deepEqual(await fs.readdir(path.join(project, ".devcenter")), ["tasks.yaml"]);
  });

  it("updates and deletes tickets whose ids are bare numbers", async () => {
    const home = await makeHome({ alpha: [{ id: 7, title: "Seven", status: "next" }, { id: 8, title: "Eight" }] });
    const project = path.join(home, "projects", "alpha");
    const tasks = await updateProjectTask(project, "7", { status: "done" });
    assert.deepEqual(tasks.map((task) => [task.id, task.status]), [["7", "done"], ["8", "backlog"]]);
    assert.equal((await deleteProjectTask(project, "8")).length, 1);
  });

  it("nudges agents that add a ticket without a summary, and describe fixes it", async () => {
    const home = await makeHome({ alpha: [] });
    const checkout = await fs.mkdtemp(path.join(os.tmpdir(), "devcenter-checkout-"));
    tempRoots.push(checkout);
    const project = path.join(checkout, "alpha");
    await fs.mkdir(project);

    const added = await addTask(project, "Terse", { notes: "detail" }, home);
    assert.match(added.warnings.join(" "), /--what, --why, --done-when/);
    const id = String((await rawTasks(path.join(home, "projects", "alpha")))[0].id);

    const described = await describeTask(project, id, { what: "W.", why: "Y.", done_when: ["D."] }, home);
    assert.deepEqual(described.warnings, []);
    const [task] = await rawTasks(path.join(home, "projects", "alpha"));
    assert.deepEqual([task.title, task.what, task.why, task.done_when, task.notes], ["Terse", "W.", "Y.", ["D."], "detail"]);
  });
});

describe("ticket edit conflicts", () => {
  it("preserves disjoint edits but rejects a stale field without writing any of the patch", async () => {
    const home = await makeHome({ alpha: [{ id: "A-1", title: "Start", status: "next" }] });
    const project = path.join(home, "projects", "alpha");
    const [original] = (await collectWork(home, [])).projects[0].tasks;
    await updateProjectTask(project, "A-1", { title: "First" }, original);
    const [latest] = await updateProjectTask(project, "A-1", { why: "Reason" }, original);
    await assert.rejects(updateProjectTask(project, "A-1", { title: "Second", notes: "Draft" }, original), /title/);
    await assert.rejects(updateProjectTask(project, "A-1", { why: "Different" }, original), /why/);
    assert.deepEqual(await rawTasks(project), [{ id: "A-1", title: "First", status: "next", why: "Reason", updated: latest.updated }]);
  });
});

it("distinguishes unreadable conversations from an empty list", async () => {
  const home = await makeHome({ alpha: [] });
  assert.equal((await collectWork(home, [])).threadsUnavailable, false);
  await fs.writeFile(path.join(home, "threads.yaml"), "- id: [broken");
  assert.equal((await collectWork(home, [])).threadsUnavailable, true);
});

it("will not delete a newer edit than the one the user reviewed", async () => {
  const home = await makeHome({ alpha: [{ id: "A-1", title: "Original", status: "next" }] });
  const project = path.join(home, "projects", "alpha");
  const [original] = (await collectWork(home, [])).projects[0].tasks;
  const [latest] = await updateProjectTask(project, "A-1", { notes: "New work" });
  await assert.rejects(deleteProjectTask(project, original.id, original), /changed/);
  assert.equal((await rawTasks(project))[0].notes, "New work");
  assert.deepEqual(await deleteProjectTask(project, latest.id, latest), []);
});

it("detects an agent edit to an unmodeled field before deletion", async () => {
  const record = { id: "A-1", title: "Original", status: "next", source: "first" };
  const home = await makeHome({ alpha: [record] });
  const project = path.join(home, "projects", "alpha");
  const [original] = (await collectWork(home, [])).projects[0].tasks;
  await fs.writeFile(path.join(project, ".devcenter", "tasks.yaml"), YAML.stringify([{ ...record, source: "second" }]));
  await assert.rejects(deleteProjectTask(project, original.id, original), /changed/);
  assert.equal((await rawTasks(project))[0].source, "second");
});

describe("private shortlist", () => {
  it("keeps valid suggestions in file order and reports invalid targets, estimates and dates", async () => {
    const home = await makeHome({ demo: [] });
    const item = { project: "Demo", title: "Choose the layout", why: "Set the printing order.", minutes: 20, updated: "2026-01-20" };
    const link = "t3-thread://v2/demo/one";
    await fs.writeFile(path.join(home, "shortlist.yaml"), YAML.stringify([
      { ...item, link, progress: "Two layouts" },
      { ...item, link: "javascript:alert(1)" },
      { ...item, link, ticket: "bad" },
      { ...item, link, minutes: -30 },
      { ...item, link, minutes: 5 },
      { ...item, link, minutes: 480 },
      { ...item, link, updated: "2999-01-01" },
      { ...item, link, updated: "2026-02-30" },
      { ...item, ticket: "A-1" },
      { ...item, link, ticket: "demo/A-1", updated: "2026-01-20T12:34:56Z", title: "Approve the guide" }
    ]));
    const work = await collectWork(home, []);
    assert.deepEqual(work.shortlist?.map(row => row.title), ["Choose the layout", "Approve the guide"]);
    assert.equal(work.shortlist?.[0].progress, "Two layouts");
    assert.equal(work.shortlist?.[1].ticket, "demo/A-1");
    assert.equal(work.warnings.length, 8);
    assert.ok(work.warnings.every(warning => warning.includes("shortlist.yaml")));
  });

  it("never loses the rest of the board to a missing or unreadable shortlist", async () => {
    const home = await makeHome({ demo: [{ id: "A-1", title: "One" }] });
    assert.deepEqual((await collectWork(home, [])).warnings, []);
    for (const yaml of ["- [bad", "plan: bad"]) {
      await fs.writeFile(path.join(home, "shortlist.yaml"), yaml);
      const work = await collectWork(home, []);
      assert.equal(work.warnings.length, 1);
      assert.equal(work.ticketsIncomplete, false);
      assert.equal(work.projects[0].tasks[0].id, "A-1");
      assert.deepEqual(work.shortlist, []);
    }
  });
});
