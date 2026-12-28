import fs from "node:fs/promises";
import path from "node:path";
import YAML from "yaml";
import type { ShortlistItem, ThreadCard, ThreadState, WorkProject, WorkResponse } from "../src/types";
import { threadUrl } from "../src/lib/work";
import { readMetadata, readTasks } from "./devcenter";
import { readQuestions } from "./questions";
import { withFileLock, writeFileAtomic } from "./fileLock";

// The work view reads the home repo directly, not the scanned checkouts. Every
// attached project shows up even when its checkout is not on this machine, and
// nothing here runs git, so it is cheap enough to poll.

export const threadStates: ThreadState[] = ["needs_you", "unfinished", "settle", "settled"];

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function textList(value: unknown): string[] {
  const items = Array.isArray(value) ? value : [value];
  return items.map(text).filter(Boolean);
}

function threadsPath(home: string): string {
  return path.join(home, "threads.yaml");
}

// The author supplies both the order and the evidence. Ticket counts tell us
// nothing about how close a project is to shipping.
async function readShortlist(home: string, warnings: string[]): Promise<ShortlistItem[]> {
  let parsed: unknown;
  try {
    parsed = YAML.parse(await fs.readFile(path.join(home, "shortlist.yaml"), "utf8"));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
      warnings.push("Could not read shortlist.yaml. Check the file and its YAML syntax.");
    }
    return [];
  }
  if (!Array.isArray(parsed)) {
    warnings.push("Expected a list in shortlist.yaml.");
    return [];
  }

  const items: ShortlistItem[] = [];
  for (const [index, entry] of parsed.entries()) {
    const project = text(entry?.project);
    const title = text(entry?.title);
    const why = text(entry?.why);
    const minutes = entry?.minutes;
    const updated = text(entry?.updated);
    const link = threadUrl(text(entry?.link));
    const ticket = text(entry?.ticket);
    const date = new Date(updated);
    const validDate = /^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z)?$/.test(updated) && Number.isFinite(date.getTime())
      && date.toISOString().slice(0, 10) === updated.slice(0, 10) && date.getTime() <= Date.now() + 86_400_000;
    const validTarget = (!entry?.link || link) && (!entry?.ticket || /^[^/]+\/[^/]+$/.test(ticket)) && (link || ticket);
    if (!project || !title || !why || !Number.isInteger(minutes) || minutes < 15 || minutes > 60 || !validDate || !validTarget) {
      warnings.push(`Skipped shortlist.yaml item ${index + 1}. Check the summary, estimate (15–60 minutes), date and destination.`);
      continue;
    }
    items.push({ project, title, why, minutes, updated, progress: text(entry.progress), link, ticket });
  }
  return items;
}

function normalizeThread(value: unknown): ThreadCard | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return undefined;
  }
  const record = value as Record<string, unknown>;
  const id = text(record.id);
  if (!id) {
    return undefined;
  }
  const state = text(record.state) as ThreadState;
  return {
    id,
    title: text(record.title) || id,
    project: text(record.project),
    kind: text(record.kind),
    state: threadStates.includes(state) ? state : "unfinished",
    summary: text(record.summary),
    left_off: text(record.left_off),
    action_items: textList(record.action_items),
    loose_ends: textList(record.loose_ends),
    tasks: textList(record.tasks),
    updated: text(record.updated),
    link: text(record.link),
    hiddenFrom: record.hiddenFrom === "needs_you" || record.hiddenFrom === "settle" || record.hiddenFrom === "unfinished"
      ? record.hiddenFrom : undefined
  };
}

async function readRawThreads(home: string): Promise<Record<string, unknown>[]> {
  let raw: string;
  try {
    raw = await fs.readFile(threadsPath(home), "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return [];
    }
    throw error;
  }
  const parsed: unknown = YAML.parse(raw);
  if (parsed === null || parsed === undefined) {
    return [];
  }
  if (!Array.isArray(parsed)) {
    throw new Error("threads.yaml is not a list.");
  }
  return parsed as Record<string, unknown>[];
}

export async function readThreads(home: string): Promise<ThreadCard[]> {
  return (await readRawThreads(home)).map(normalizeThread).filter((thread): thread is ThreadCard => Boolean(thread));
}

/** Create or update one thread card. Only the fields passed in change. */
export async function saveThread(home: string, id: string, changes: Partial<Omit<ThreadCard, "id">>): Promise<ThreadCard[]> {
  if (!id.trim()) {
    throw new Error("A thread id is required.");
  }
  if (changes.state !== undefined && !threadStates.includes(changes.state)) {
    throw new Error(`Unknown thread state "${changes.state}". Valid states: ${threadStates.join(", ")}.`);
  }

  return withFileLock(threadsPath(home), async () => {
    const threads = await readRawThreads(home);
    let entry = threads.find((thread) => thread?.id === id);
    if (!entry) {
      if (!changes.title) {
        throw new Error(`No thread card with id "${id}". Pass a title to create one.`);
      }
      entry = { id, state: "unfinished" };
      threads.push(entry);
    }
    if (changes.state === "settled" && entry.state !== "settled") entry.hiddenFrom = entry.state;
    if (changes.state && changes.state !== "settled") delete entry.hiddenFrom;
    for (const [key, value] of Object.entries(changes)) {
      if (value !== undefined) {
        entry[key] = value;
      }
    }
    await writeFileAtomic(threadsPath(home), YAML.stringify(threads, { lineWidth: 100, minContentWidth: 0 }));
    return readThreads(home);
  });
}

/** A project's checkout is the folder whose .devcenter link resolves to its sidecar. */
async function checkoutsBySidecar(checkouts: string[]): Promise<Map<string, string>> {
  const found = new Map<string, string>();
  await Promise.all(checkouts.map(async (checkout) => {
    const link = await fs.realpath(path.join(checkout, ".devcenter")).catch(() => undefined);
    if (link) {
      found.set(link, checkout);
    }
  }));
  return found;
}

export async function collectWork(home: string, checkouts: string[]): Promise<WorkResponse> {
  const projectsRoot = path.join(home, "projects");
  const warnings: string[] = [];
  const entries = await fs.readdir(projectsRoot, { withFileTypes: true }).catch(() => {
    warnings.push(`No projects folder in the DevCenter home (${home}).`);
    return [];
  });

  const linked = await checkoutsBySidecar(checkouts);
  let ticketsIncomplete = warnings.length > 0;
  const projects = await Promise.all(
    entries
      .filter((entry) => entry.isDirectory() && !entry.name.startsWith("."))
      .map(async (entry): Promise<WorkProject> => {
        const sidecar = path.join(projectsRoot, entry.name);
        const [metadata, tasks, target] = await Promise.all([
          readMetadata(sidecar),
          readTasks(sidecar),
          fs.realpath(path.join(sidecar, ".devcenter")).catch(() => undefined)
        ]);
        if (tasks.parseError) ticketsIncomplete = true;
        for (const [file, parseError] of [
          ["project.yaml", metadata.parseError],
          ["tasks.yaml", tasks.parseError]
        ]) {
          if (parseError) {
            warnings.push(`${entry.name}/${file} is not valid YAML, so some of its work is missing here: ${parseError}`);
          }
        }
        return {
          id: entry.name,
          name: entry.name,
          path: sidecar,
          checkout: target && linked.get(target),
          summary: metadata.metadata.summary,
          focus: metadata.metadata.current_focus,
          tasks: tasks.tasks
        };
      })
  );

  let threads: ThreadCard[] = [];
  let threadsUnavailable = false;
  try {
    threads = await readThreads(home);
  } catch (error) {
    threadsUnavailable = true;
    warnings.push(`threads.yaml could not be read: ${error instanceof Error ? error.message.split("\n")[0] : String(error)}`);
  }

  const shortlist = await readShortlist(home, warnings);
  const questions = await readQuestions(home, warnings);
  return {
    generatedAt: new Date().toISOString(),
    questions,
    shortlist,
    warnings,
    ticketsIncomplete,
    threadsUnavailable,
    projects: projects.sort((left, right) => left.name.localeCompare(right.name, undefined, { sensitivity: "base" })),
    threads: threads.sort((left, right) => right.updated.localeCompare(left.updated))
  };
}
