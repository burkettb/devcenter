import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { mock, test } from "node:test";
import { withFileLock } from "./fileLock";
import { sweepBacklogToInbox } from "./memory";

async function tempDir(): Promise<string> {
  return fs.mkdtemp(path.join(os.tmpdir(), "devcenter-lock-"));
}

function deadOwner(): string {
  return `${spawnSync(process.execPath, ["-e", ""]).pid}-${randomUUID()}`;
}

/** Runs eight edits at once and returns the most that were ever inside the lock together. */
async function mostInsideAtOnce(file: string): Promise<number> {
  let inside = 0;
  let most = 0;
  await Promise.all(Array.from({ length: 8 }, () => withFileLock(file, async () => {
    inside += 1;
    most = Math.max(most, inside);
    await new Promise((resolve) => setTimeout(resolve, 2));
    inside -= 1;
  })));
  return most;
}

test("only one waiter gets in after a crashed writer's lock is cleared", async () => {
  const dir = await tempDir();
  const owner = deadOwner();
  for (let round = 0; round < 20; round += 1) {
    const file = path.join(dir, `tasks-${round}.yaml`);
    await fs.writeFile(`${file}.lock`, owner);
    assert.equal(await mostInsideAtOnce(file), 1, `round ${round}`);
  }
  assert.deepEqual(await fs.readdir(dir), []);
});

test("a crash while clearing a dead lock does not block or let two in", async () => {
  const dir = await tempDir();
  const file = path.join(dir, "tasks.yaml");
  const owner = deadOwner();
  await fs.writeFile(`${file}.lock`, owner);
  await fs.writeFile(`${file}.lock.${owner}.clear`, deadOwner());
  assert.equal(await mostInsideAtOnce(file), 1);
  assert.deepEqual(await fs.readdir(dir), []);
});

test("a slow writer in another process keeps its lock until it dies", async () => {
  const file = path.join(await tempDir(), "tasks.yaml");
  const script = `import { withFileLock } from ${JSON.stringify(path.resolve("server/fileLock.ts"))};
    await withFileLock(${JSON.stringify(file)}, () => new Promise(() => setInterval(() => {}, 1000)));`;
  const child = spawn(process.execPath, ["--import", "tsx", "--input-type=module", "-e", script], { stdio: "ignore" });
  const exited = new Promise((resolve) => child.on("exit", resolve));
  try {
    while (!(await fs.stat(`${file}.lock`).catch(() => undefined))) {
      assert.ok(child.exitCode === null && child.signalCode === null, "the writer should still be running");
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    const old = new Date(Date.now() - 60 * 60_000);
    await fs.utimes(`${file}.lock`, old, old);
    let entered = false;
    const waiter = withFileLock(file, async () => { entered = true; });
    await new Promise((resolve) => setTimeout(resolve, 300));
    assert.equal(entered, false);
    child.kill("SIGKILL");
    await waiter;
    assert.equal(entered, true);
  } finally {
    child.kill("SIGKILL");
    await exited;
  }
});

test("an edit that was saved does not fail because its lock could not be removed", async () => {
  const file = path.join(await tempDir(), "tasks.yaml");
  const result = await withFileLock(file, async () => {
    await fs.rm(`${file}.lock`);
    await fs.mkdir(`${file}.lock`); // fs.rm refuses a folder
    return "saved";
  });
  assert.equal(result, "saved");
});

test("a failed cleanup does not leave the file locked", async () => {
  const file = path.join(await tempDir(), "tasks.yaml");
  const rm = mock.method(fs, "rm", async () => { throw new Error("no"); });
  try {
    assert.equal(await withFileLock(file, async () => "first"), "first");
  } finally {
    rm.mock.restore();
  }
  assert.equal(await withFileLock(file, async () => "second"), "second");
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
