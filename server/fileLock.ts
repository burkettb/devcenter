import fs from "node:fs/promises";

// The board, the CLI and several agents edit the same YAML files. Every
// read-modify-write goes through withFileLock so one edit cannot erase another.

const staleMs = 10_000;
const waitMs = 5_000;

export async function withFileLock<T>(filePath: string, action: () => Promise<T>): Promise<T> {
  const lockPath = `${filePath}.lock`;
  const deadline = Date.now() + waitMs;
  for (;;) {
    try {
      await (await fs.open(lockPath, "wx")).close();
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
      const stats = await fs.stat(lockPath).catch(() => undefined);
      if (stats && Date.now() - stats.mtimeMs > staleMs) {
        await fs.rm(lockPath, { force: true });
        continue;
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
    await fs.rm(lockPath, { force: true });
  }
}

/** Replace a file in one step so readers never see a half-written version. */
export async function writeFileAtomic(filePath: string, content: string): Promise<void> {
  const temporary = `${filePath}.${process.pid}.tmp`;
  await fs.writeFile(temporary, content, "utf8");
  await fs.rename(temporary, filePath);
}
