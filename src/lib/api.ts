import type { ProjectTask, Question, TaskChanges, TaskCreateResponse, TaskUpdateResponse, ThreadCard, ThreadState, WorkResponse } from "../types";

export class EditConflict extends Error {
  constructor(message: string, readonly current: ProjectTask, readonly fields: (keyof TaskChanges)[]) {
    super(message);
  }
}

export async function updateTask(projectPath: string, original: ProjectTask, changes: TaskChanges): Promise<ProjectTask[]> {
  const response = await fetch("/api/task", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ path: projectPath, taskId: original.id, changes, original })
  });

  if (response.status === 409) {
    const { error, current, fields } = await response.json();
    throw new EditConflict(error, current, fields);
  }
  return (await readJson<TaskUpdateResponse>(response)).tasks;
}

async function readJson<T>(response: Response): Promise<T> {
  if (!response.ok) {
    const body = (await response.json().catch(() => undefined)) as { error?: string } | undefined;
    throw new Error(body?.error ?? `Request failed with status ${response.status}.`);
  }

  return (await response.json()) as T;
}

export interface NewTaskInput {
  title: string;
  status?: string;
  priority?: string;
  what?: string;
  why?: string;
  done_when?: string[];
  blocked_on?: string;
  testing?: string[];
  notes?: string;
}

export async function fetchWork(): Promise<WorkResponse> {
  return readJson<WorkResponse>(await fetch("/api/work"));
}

export async function setThreadState(id: string, state: ThreadState): Promise<ThreadCard[]> {
  const response = await fetch("/api/thread", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ id, state })
  });
  return (await readJson<{ threads: ThreadCard[] }>(response)).threads;
}

export async function answerQuestion(id: string, choice?: string, note?: string): Promise<Question[]> {
  const response = await fetch("/api/question", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ id, choice, note })
  });
  return (await readJson<{ questions: Question[] }>(response)).questions;
}

export async function createTask(projectPath: string, input: NewTaskInput): Promise<TaskCreateResponse> {
  const response = await fetch("/api/tasks", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ path: projectPath, ...input })
  });
  return readJson<TaskCreateResponse>(response);
}

export async function restoreTask(undoId: string): Promise<ProjectTask[]> {
  const response = await fetch("/api/task/restore", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ undoId })
  });
  return (await readJson<{ tasks: ProjectTask[] }>(response)).tasks;
}

export async function deleteTask(projectPath: string, original: ProjectTask) {
  const query = new URLSearchParams({ path: projectPath, taskId: original.id });
  const response = await fetch(`/api/task?${query.toString()}`, {
    method: "DELETE",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ original })
  });
  return readJson<TaskUpdateResponse & { undoId: string }>(response);
}
