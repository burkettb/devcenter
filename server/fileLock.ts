import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";

// The board, the CLI and several agents edit the same YAML files. Every
// read-modify-write goes through withFileLock so one edit cannot erase another.
//
// A lock file holds its owner's process ID. A running owner keeps its lock however
// long the edit takes. Only a lock whose owner is gone can be cleared, so an owner
// can always delete its own lock safely.

const waitMs = 5_000;
const heldHere = new Set<string>();

export async function withFileLock<T>(filePath: string, action: () => Promise<T>): Promise<T> {
  const release = await acquire(`${filePath}.lock`, Date.now() + waitMs);
  try {
    return await action();
  } finally {
    await release();
  }
}

async function acquire(lockPath: string, deadline: number): Promise<() => Promise<void>> {
  const token = `${process.pid}-${randomUUID()}`;
  const draft = `${lockPath}.${token}`;
  try {
    await fs.writeFile(draft, token, { flag: "wx" });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return async () => {}; // No folder to lock in; let the action report the missing file itself.
    }
    throw error;
  }
  heldHere.add(token);
  try {
    for (;;) {
      try {
        // Unlike writing the lock directly, a link never shows others a half-written owner.
        await fs.link(draft, lockPath);
        break;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") {
          throw error;
        }
      }
      await clearDeadLock(lockPath, deadline);
      if (Date.now() > deadline) {
        throw new Error(`Something else is editing this file. Try again in a moment. If nothing is, delete ${lockPath}.`);
      }
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
  } catch (error) {
    heldHere.delete(token);
    throw error;
  } finally {
    await removeOwn(draft);
  }
  return async () => {
    await removeOwn(lockPath);
    heldHere.delete(token);
  };
}

/** Never throws: failing here would strand the lock, or report a saved edit as failed and invite a second one. */
async function removeOwn(filePath: string): Promise<void> {
  try {
    await fs.rm(filePath, { force: true });
  } catch (error) {
    console.error(`Could not remove ${filePath}: ${error instanceof Error ? error.message : String(error)}`);
  }
}

/** Each dead lock gets its own clearing lock, so a late waiter cannot delete the lock that replaced it. */
async function clearDeadLock(lockPath: string, deadline: number): Promise<void> {
  const owner = await readOwner(lockPath);
  if (!owner || isRunning(owner)) {
    return;
  }
  const release = await acquire(`${lockPath}.${owner}.clear`, deadline);
  try {
    if ((await readOwner(lockPath)) === owner) {
      await fs.rm(lockPath, { force: true });
    }
  } finally {
    await release();
  }
}

async function readOwner(lockPath: string): Promise<string | undefined> {
  const owner = await fs.readFile(lockPath, "utf8").catch(() => "");
  return /^\d+-[0-9a-f-]{36}$/.test(owner) ? owner : undefined;
}

function isRunning(owner: string): boolean {
  const pid = Number.parseInt(owner, 10);
  if (pid === process.pid) {
    return heldHere.has(owner);
  }
  try {
    process.kill(pid, 0); // signal 0 only asks whether the process exists
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== "ESRCH";
  }
}

/** Replace a file in one step so readers never see a half-written version. */
export async function writeFileAtomic(filePath: string, content: string): Promise<void> {
  const temporary = `${filePath}.${process.pid}.tmp`;
  await fs.writeFile(temporary, content, "utf8");
  await fs.rename(temporary, filePath);
}
