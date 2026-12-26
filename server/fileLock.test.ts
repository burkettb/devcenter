import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { withFileLock } from "./fileLock";
import { sweepBacklogToInbox } from "./memory";

async function tempDir(): Promise<string> {
  return fs.mkdtemp(path.join(os.tmpdir(), "devcenter-lock-"));
}

async function leaveStaleLock(file: string): Promise<void> {
  await fs.writeFile(`${file}.lock`, "crashed");
  const old = new Date(Date.now() - 60_000);
  await fs.utimes(`${file}.lock`, old, old);
}

test("only one waiter gets in after a crashed writer's lock is cleared", async () => {
  const dir = await tempDir();
  for (let round = 0; round < 20; round += 1) {
    const file = path.join(dir, `tasks-${round}.yaml`);
    await leaveStaleLock(file);
    let inside = 0;
    let most = 0;
    await Promise.all(Array.from({ length: 8 }, () => withFileLock(file, async () => {
      inside += 1;
      most = Math.max(most, inside);
      await new Promise((resolve) => setTimeout(resolve, 2));
      inside -= 1;
    })));
    assert.equal(most, 1, `round ${round}`);
  }
  assert.deepEqual(await fs.readdir(dir), []);
});

test("a writer that lost its lock leaves the new owner's lock alone", async () => {
  const file = path.join(await tempDir(), "tasks.yaml");
  await withFileLock(file, () => fs.writeFile(`${file}.lock`, "someone else"));
  assert.equal(await fs.readFile(`${file}.lock`, "utf8"), "someone else");
});

test("sweep waits for a write in progress instead of overwriting it", async () => {
  const home = await tempDir();
  const folder = path.join(home, "projects", "demo", ".devcenter");
  await fs.mkdir(folder, { recursive: true });
  const file = path.join(folder, "tasks.yaml");
  await fs.writeFile(file, "- id: A-001\n  title: Old\n  status: backlog\n");
  let sweep: Promise<unknown> = Promise.resolve();
  await withFileLock(file, async () => {
    sweep = sweepBacklogToInbox(".", { all: true }, home);
    await new Promise((resolve) => setTimeout(resolve, 100));
    await fs.writeFile(file, "- id: A-001\n  title: Edited\n  status: backlog\n");
  });
  await sweep;
  const saved = await fs.readFile(file, "utf8");
  assert.match(saved, /title: Edited/);
  assert.match(saved, /status: inbox/);
});
