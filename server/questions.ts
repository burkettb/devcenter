import fs from "node:fs/promises";
import path from "node:path";
import YAML from "yaml";
import type { Question, QuestionAnswer, QuestionMedia, QuestionOption } from "../src/types";
import { noneOfThese } from "../src/types";
import { threadUrl } from "../src/lib/work";
import { withFileLock, writeFileAtomic } from "./fileLock";

// Agents write questions.yaml in the home repo. The board records an answer
// beside each question, and `devcenter ensure` hands it to the next session.

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : typeof value === "number" ? String(value) : "";
}

function questionsPath(home: string): string {
  return path.join(home, "questions.yaml");
}

/** Pictures and drafts live in one folder, so the board never serves another file. */
export async function questionFile(home: string, name: string): Promise<string | undefined> {
  const folder = path.join(home, "questions");
  try {
    const [root, file] = await Promise.all([fs.realpath(folder), fs.realpath(path.join(folder, name))]);
    return file.startsWith(root + path.sep) && (await fs.stat(file)).isFile() ? file : undefined;
  } catch {
    return undefined;
  }
}

function list(value: unknown): Record<string, unknown>[] {
  return Array.isArray(value) ? value.filter((item) => item && typeof item === "object") : [];
}

async function normalize(home: string, raw: Record<string, unknown>): Promise<Question | undefined> {
  const id = text(raw.id);
  const project = text(raw.project);
  const question = text(raw.question);
  const options: QuestionOption[] = list(raw.options)
    .map((option) => ({ label: text(option.label), detail: text(option.detail), media: text(option.media) }))
    .filter((option) => option.label);
  const labels = new Set(options.map((option) => option.label));
  const pick = text(raw.pick);
  if (!id || !project || !question || options.length < 2 || labels.size !== options.length || (pick && !labels.has(pick))) {
    return undefined;
  }
  const media: QuestionMedia[] = list(raw.media)
    .map((item) => ({ file: text(item.file), caption: text(item.caption) }))
    .filter((item) => item.file);
  const draft = text(raw.draft);
  const draftFile = draft ? await questionFile(home, draft) : undefined;
  const answer = raw.answer as Record<string, unknown> | undefined;
  return {
    id, project, question, options, pick, media,
    because: text(raw.because),
    then: text(raw.then),
    draft: draftFile ? await fs.readFile(draftFile, "utf8") : undefined,
    checked: text(raw.checked),
    link: threadUrl(text(raw.link)),
    answer: answer && text(answer.choice)
      ? { choice: text(answer.choice), note: text(answer.note), at: text(answer.at) }
      : undefined
  };
}

async function readRaw(home: string): Promise<Record<string, unknown>[]> {
  let raw: string;
  try {
    raw = await fs.readFile(questionsPath(home), "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
  const parsed: unknown = YAML.parse(raw) ?? [];
  if (!Array.isArray(parsed)) throw new Error("questions.yaml is not a list.");
  return parsed as Record<string, unknown>[];
}

async function isProject(home: string, project: string): Promise<boolean> {
  return path.basename(project) === project && fs.stat(path.join(home, "projects", project)).then((stat) => stat.isDirectory(), () => false);
}

export async function readQuestions(home: string, warnings: string[] = []): Promise<Question[]> {
  let raw: Record<string, unknown>[];
  try {
    raw = await readRaw(home);
  } catch (error) {
    warnings.push(`questions.yaml could not be read: ${error instanceof Error ? error.message.split("\n")[0] : String(error)}`);
    return [];
  }
  const questions: Question[] = [];
  for (const [index, entry] of raw.entries()) {
    const question = entry && typeof entry === "object" ? await normalize(home, entry) : undefined;
    if (question && !(await isProject(home, question.project))) {
      warnings.push(`Question "${question.id}" names "${question.project}", which has no project folder, so no agent would get the answer.`);
    } else if (question) questions.push(question);
    else warnings.push(`Skipped questions.yaml item ${index + 1}. It needs an id, project, question, two or more options, and a pick from those options.`);
  }
  return questions;
}

/** Save an answer, or clear it when no choice is given. */
export async function answerQuestion(
  home: string, id: string, answer?: Pick<QuestionAnswer, "choice" | "note">
): Promise<Question[]> {
  return withFileLock(questionsPath(home), async () => {
    const raw = await readRaw(home);
    const entry = raw.find((item) => text(item?.id) === id);
    if (!entry) throw new Error("That question is gone. Refresh the page.");
    if (answer) {
      if (answer.choice === noneOfThese) {
        if (!answer.note) throw new Error("Add a note so the agent knows what you want instead.");
      } else if (!list(entry.options).some((option) => text(option.label) === answer.choice)) {
        throw new Error("That choice is no longer offered. Refresh the page.");
      }
      entry.answer = { choice: answer.choice, ...(answer.note ? { note: answer.note } : {}), at: new Date().toISOString() };
    } else {
      delete entry.answer;
    }
    await writeFileAtomic(questionsPath(home), YAML.stringify(raw, { lineWidth: 100 }));
    return readQuestions(home);
  });
}

/** An agent removes a question once its answer is recorded where the project keeps decisions. */
export async function closeQuestion(home: string, id: string): Promise<void> {
  await withFileLock(questionsPath(home), async () => {
    const raw = await readRaw(home);
    const index = raw.findIndex((item) => text(item?.id) === id);
    if (index === -1) throw new Error(`No question with id "${id}".`);
    if (!raw[index].answer) throw new Error(`Question "${id}" has no answer yet.`);
    raw.splice(index, 1);
    await writeFileAtomic(questionsPath(home), YAML.stringify(raw, { lineWidth: 100 }));
  });
}

/** What the next agent in this project hears when its session starts. */
export async function answerBriefing(home: string, project: string): Promise<string[]> {
  const answered = (await readQuestions(home)).filter((item) => item.answer && item.project === project);
  return answered.map(({ id, question, answer, then }) => [
    `Answered on the board: ${question} → ${answer!.choice}.`,
    answer!.note ? `Note: ${answer!.note}` : "",
    then ? `Next: ${then}` : "",
    `Record it in .devcenter/decisions.md, then run devcenter question close ${id}.`
  ].filter(Boolean).join(" "));
}
