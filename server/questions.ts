import fs from "node:fs/promises";
import path from "node:path";
import YAML from "yaml";
import type { Question, QuestionAnswer, QuestionMedia, QuestionOption } from "../src/types";
import { noneOfThese } from "../src/types";
import { threadUrl } from "../src/lib/work";
import { withFileLock, writeFileAtomic } from "./fileLock";

// Agents add questions to questions.yaml in the home repo. The board records an answer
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

export interface QuestionInput {
  id: string;
  project?: string;
  question?: string;
  because?: string;
  /** "Label" or "Label | short detail". */
  options?: string[];
  pick?: string;
  then?: string;
  link?: string;
}

/** Add a question, or change an unanswered one. Fields left out keep their value. */
export async function addQuestion(home: string, { id, options, ...fields }: QuestionInput): Promise<void> {
  if (!id.trim()) throw new Error("A question id is required.");
  if (fields.link && !threadUrl(fields.link)) throw new Error("--link must be a T3 conversation URL.");
  await withFileLock(questionsPath(home), async () => {
    const raw = await readRaw(home);
    const index = raw.findIndex((item) => text(item?.id) === id);
    if (index !== -1 && raw[index].answer) throw new Error(`Question "${id}" is already answered. Run devcenter question apply first.`);
    const entry: Record<string, unknown> = { ...raw[index], id };
    for (const [key, value] of Object.entries(fields)) if (value !== undefined) entry[key] = value.trim();
    if (options) {
      entry.options = options.map((option) => {
        const [label, ...detail] = option.split("|");
        return { label: label.trim(), ...(detail.length ? { detail: detail.join("|").trim() } : {}) };
      });
    }
    entry.checked = `Checked ${new Date().toLocaleDateString("en-CA")}`;
    const question = await normalize(home, entry);
    if (!question || question.options.length > 4 || !question.because) {
      throw new Error("A question needs --project, --question, --because and 2 to 4 different --option values. --pick must match one of them.");
    }
    if (!(await isProject(home, question.project))) throw new Error(`No project folder named "${question.project}".`);
    if (index === -1) raw.push(entry);
    else raw[index] = entry;
    await writeFileAtomic(questionsPath(home), YAML.stringify(raw, { lineWidth: 100 }));
  });
}

/** Drop a question that no longer needs an answer. Answered ones go through applyAnswers. */
export async function removeQuestion(home: string, id: string): Promise<void> {
  await withFileLock(questionsPath(home), async () => {
    const raw = await readRaw(home);
    const index = raw.findIndex((item) => text(item?.id) === id);
    if (index === -1) throw new Error(`No question with id "${id}".`);
    if (raw[index].answer) throw new Error(`Question "${id}" is already answered. Run devcenter question apply instead.`);
    raw.splice(index, 1);
    await writeFileAtomic(questionsPath(home), YAML.stringify(raw, { lineWidth: 100 }));
  });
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

interface Handoff {
  link: string;
  message: string;
}

export interface AppliedAnswers {
  /** Project and question, one line each. */
  noted: string[];
  /** Picks for conversations that might still be open, one message per conversation. */
  handoffs: Handoff[];
  warnings: string[];
}

type Answered = Question & { answer: QuestionAnswer };

const isAnswered = (question: Question): question is Answered => Boolean(question.answer);

/** Keep a multi-line note in one block, so it can't add headings to decisions.md. */
const quote = (note: string) => note.split(/\r?\n/).map((line) => `> ${line}`.trimEnd()).join("\n");

async function noteDecision(home: string, { project, question, answer }: Answered): Promise<void> {
  const file = path.join(home, "projects", project, ".devcenter", "decisions.md");
  const existing = await fs.readFile(file, "utf8").catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return "# Decisions\n";
    throw error;
  });
  // Local date, because an evening answer is already tomorrow in UTC.
  const day = new Date(answer.at || Date.now()).toLocaleDateString("en-CA");
  const entry = [
    `## ${day} ${question.replace(/\s+/g, " ")}`,
    answer.choice === noneOfThese ? "Not decided. None of the offered answers fit." : `Answer: ${answer.choice}`,
    answer.note ? quote(answer.note) : ""
  ].filter(Boolean).join("\n\n");
  // A rerun after a failed save must not note the same answer twice.
  if (existing.includes(`${entry}\n`)) return;
  await fs.mkdir(path.dirname(file), { recursive: true });
  await writeFileAtomic(file, `${existing.trimEnd()}\n\n${entry}\n`);
}

function handoffMessage(answers: Answered[]): string {
  return [
    "Answered on the DevCenter board:",
    ...answers.map(({ question, answer, then }) => [
      `Question: ${question}`,
      `Answer: ${answer.choice}`,
      answer.note ? `Note:\n${quote(answer.note)}` : "",
      then ? `Next step suggested when the question was written: ${then}` : ""
    ].filter(Boolean).join("\n")),
    "These are already in decisions.md. Check that they still fit the current state, then carry on with the work they settle. They don't approve a push, merge, deployment, purchase or deletion."
  ].join("\n\n");
}

/**
 * Note every answer in its project's decisions.md and take the question off the
 * board. Nothing else starts here. DevCenter can't see whether a conversation is
 * open, so picks come back as messages for the calling agent to check and send.
 */
export async function applyAnswers(home: string): Promise<AppliedAnswers> {
  return withFileLock(questionsPath(home), async () => {
    const warnings: string[] = [];
    const answered = (await readQuestions(home, warnings)).filter(isAnswered);
    for (const question of answered) await noteDecision(home, question);
    if (answered.length) {
      const done = new Set(answered.map(({ id }) => id));
      const left = (await readRaw(home)).filter((item) => !done.has(text(item?.id)));
      await writeFileAtomic(questionsPath(home), YAML.stringify(left, { lineWidth: 100 }));
    }
    const byLink = new Map<string, Answered[]>();
    for (const question of answered) {
      if (!question.link || question.answer.choice === noneOfThese) continue;
      byLink.set(question.link, [...(byLink.get(question.link) ?? []), question]);
    }
    return {
      noted: answered.map(({ project, question, answer }) => `${project}: ${question} → ${answer.choice}`),
      handoffs: [...byLink].map(([link, answers]) => ({ link, message: handoffMessage(answers) })),
      warnings
    };
  });
}

/** What the calling agent does with the result. */
export function applyInstructions({ noted, handoffs }: AppliedAnswers): string[] {
  if (!noted.length) return ["No answers are waiting here. If they were given on another machine, run devcenter sync there, then here."];
  const lines = [`Noted in each project's decisions.md:`, ...noted.map((line) => `- ${line}`)];
  if (!handoffs.length) return [...lines, "", "Nothing to send. Don't start work, file tickets or open conversations for these. Run devcenter sync."];
  return [
    ...lines, "",
    "Look up each conversation below in T3 before sending anything.",
    "- Send the message only if the conversation is still open: not settled, archived, snoozed or read-only. Queue it if the conversation is busy. If it moved to another machine, use the copy there.",
    "- Otherwise, or if you can't check, stop. The note is enough.",
    "- Don't start work here, file tickets or open new conversations for any answer.",
    "- Report which answers were sent and which were only noted, then run devcenter sync.",
    ...handoffs.flatMap(({ link, message }) => ["", `Conversation: ${link}`, "<message>", message, "</message>"])
  ];
}

/** How an agent asks on the board. Printed when a session starts. */
export function questionInstructions(project: string): string {
  return "Questions: Before you stop on a decision only the user can make, put it on the board if it has 2 to 4 clear answers " +
    "and they could choose now without opening this conversation. Run devcenter question list first, then " +
    `devcenter question add <id> --project ${JSON.stringify(project)} --question "<one plain question>" ` +
    "--because \"<where things stand, then why you suggest that answer>\" --option \"<answer> | <short detail>\" (repeat) " +
    "--pick \"<suggested answer>\" --then \"<next step>\" --link <this conversation's T3 URL>. " +
    "Don't ask about work they haven't committed to. Adding the same id again updates it. " +
    "Run devcenter question remove <id> once it no longer needs an answer. Omit sensitive details.";
}

/** Answers nobody has applied yet, for a session that starts in one of the projects. */
export async function answerBriefing(home: string, project: string): Promise<string[]> {
  const answered = (await readQuestions(home)).filter(isAnswered);
  if (!answered.length) return [];
  return [
    ...answered.filter((item) => item.project === project).map(({ question, answer }) =>
      `Answered on the board: ${question} → ${answer.choice}.${answer.note ? ` Note: ${answer.note}` : ""} Use this if it affects your task, but don't start work because of it.`),
    `${answered.length} board answer${answered.length === 1 ? " is" : "s are"} waiting. If asked to apply answers, run devcenter question apply and follow what it prints.`
  ];
}
