import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const cli = fileURLToPath(new URL("../scripts/devcenter.mjs", import.meta.url));

test("task sweep validates arguments before moving any backlog tasks", async (t) => {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), "devcenter-sweep-"));
  t.after(() => fs.rm(home, { recursive: true, force: true }));
  const cwd = path.join(home, "Alpha");
  await fs.mkdir(cwd);
  const backlog = "- id: T-001\n  title: Old idea\n  status: backlog\n";
  const files = ["Alpha", "Beta"].map((name) => path.join(home, "projects", name, ".devcenter", "tasks.yaml"));
  for (const file of files) {
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, backlog);
  }

  const readTasks = () => Promise.all(files.map((file) => fs.readFile(file, "utf8")));
  const sweep = (...args: string[]) =>
    spawnSync(process.execPath, [cli, "task", "sweep", ...args], {
      cwd,
      env: { ...process.env, DEVCENTER_HOME: home },
      encoding: "utf8"
    });

  for (const [flag, invalid] of [["--all", "--dryrun"], ["--all", "extra"], ["--dry-run", "--unknown"]]) {
    const result = sweep(flag, invalid);
    assert.deepEqual(await readTasks(), [backlog, backlog]);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /task sweep/);
    assert.ok(result.stderr.includes(invalid));
  }

  const dry = sweep("--all", "--dry-run");
  assert.equal(dry.status, 0, dry.stderr);
  assert.match(dry.stdout, /Would move 2 tasks/);
  assert.deepEqual(await readTasks(), [backlog, backlog]);

  const local = sweep("--dry-run");
  assert.equal(local.status, 0, local.stderr);
  assert.match(local.stdout, /Would move 1 task to the inbox/);
  assert.deepEqual(await readTasks(), [backlog, backlog]);

  const moved = sweep("--all");
  assert.equal(moved.status, 0, moved.stderr);
  assert.match(moved.stdout, /Moved 2 tasks/);
  for (const tasks of await readTasks()) {
    assert.match(tasks, /status: inbox/);
  }
});
