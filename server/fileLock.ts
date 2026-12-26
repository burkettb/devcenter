import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";

// The board, the CLI and several agents edit the same YAML files. Every
// read-modify-write goes through withFileLock so one edit cannot erase another.

const staleMs = 10_000;
const waitMs = 5_000;

export async function withFileLock<T>(filePath: string, action: () => Promise<T>): Promise<T> {
  const lockPath = `${filePath}.lock`;
  const token = randomUUID();
  const deadline = Date.now() + waitMs;
  for (;;) {
    try {
      await fs.writeFile(lockPath, token, { flag: "wx" });
      break;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "ENOENT") {
        // No folder to lock in; let the action report the missing file itself.
        return action();
      }
      if (code !== "EEXIST") {
        throw error;
      }
      if (await isStale(lockPath)) {
        await removeStaleLock(lockPath);
      }
      if (Date.now() > deadline) {
        throw new Error(`${filePath} is being edited by something else. Try again in a moment.`);
      }
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
  }
  try {
    return await action();
  } finally {
    // A slow edit may have lost its lock to someone else; leave theirs alone.
    if ((await fs.readFile(lockPath, "utf8").catch(() => "")) === token) {
      await fs.rm(lockPath, { force: true });
    }
  }
}

async function isStale(lockPath: string): Promise<boolean> {
  const stats = await fs.stat(lockPath).catch(() => undefined);
  return stats !== undefined && Date.now() - stats.mtimeMs > staleMs;
}

/** Clear a crashed writer's lock. One waiter at a time, or the second would delete the first one's new lock. */
async function removeStaleLock(lockPath: string): Promise<void> {
  const guardPath = `${lockPath}.clearing`;
  try {
    await fs.writeFile(guardPath, "", { flag: "wx" });
  } catch {
    if (await isStale(guardPath)) {
      await fs.rm(guardPath, { force: true });
    }
    return;
  }
  try {
    if (await isStale(lockPath)) {
      await fs.rm(lockPath, { force: true });
    }
  } finally {
    await fs.rm(guardPath, { force: true });
  }
}

/** Replace a file in one step so readers never see a half-written version. */
export async function writeFileAtomic(filePath: string, content: string): Promise<void> {
  const temporary = `${filePath}.${process.pid}.tmp`;
  await fs.writeFile(temporary, content, "utf8");
  await fs.rename(temporary, filePath);
}
