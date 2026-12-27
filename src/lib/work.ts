import type { ProjectTask, ShortlistItem, ThreadCard, WorkProject } from "../types";
import { formatRelative, priorityRank } from "./format";

export interface TicketRef {
  project: string;
  id: string;
}

export type Row = { project: WorkProject; task: ProjectTask };

export function rowsFor(projects: WorkProject[]): Row[] {
  return projects.flatMap((project) => project.tasks.map((task) => ({ project, task })));
}

export { missingSummary } from "./summary";

export function threadUrl(link: string) {
  const url = link.trim().match(/^\[.*\]\(([^)]+)\)$/)?.[1] ?? link.trim();
  return /^t3-thread:\/\/[^\s<>]+$/i.test(url) ? url : undefined;
}

export function linkedRows(thread: ThreadCard, rows: Row[]) {
  return thread.tasks.flatMap((id) => {
    const qualified = rows.filter((row) => `${row.project.id}/${row.task.id}` === id);
    if (qualified.length) return qualified;
    const matches = rows.filter((row) => row.task.id === id);
    const own = matches.filter((row) => row.project.id === thread.project);
    return own.length ? own : matches.length === 1 && /[a-z]/i.test(id) ? matches : [];
  });
}

function ticketTime(task: ProjectTask) {
  return Date.parse(task.updated || task.created || "") || 0;
}

export function ticketAge(task: ProjectTask) {
  if (!ticketTime(task)) return "";
  return (task.updated ? "Updated " : "Created ") + formatRelative(task.updated || task.created).toLowerCase();
}

export function changedSince(thread: ThreadCard, rows: Row[]) {
  return linkedRows(thread, rows).some(({ task }) => ticketTime(task) > Date.parse(thread.updated));
}

export function rankTickets(a: Row, b: Row) {
  return priorityRank(a.task.priority) - priorityRank(b.task.priority) ||
    ticketTime(b.task) - ticketTime(a.task) ||
    a.task.title.localeCompare(b.task.title) || a.task.id.localeCompare(b.task.id);
}

// Keep the file order. Resolve tickets on each render so a status change or
// Undo takes effect immediately, even before the next poll.
export function shortlistRows(items: ShortlistItem[], rows: Row[]) {
  return items.flatMap((item): { item: ShortlistItem; row?: Row }[] => {
    if (!item.ticket) return [{ item }];
    const matches = rows.filter(({ project, task }) => item.ticket === `${project.id}/${task.id}`);
    if (matches.length === 1 && matches[0].task.status === "done") return [];
    return [{ item, row: matches.length === 1 ? matches[0] : undefined }];
  });
}

export function topActiveTicket(tickets: Row[]) {
  return tickets.filter(({ task }) => task.status === "in_progress").sort(rankTickets)[0];
}

export function attentionQueue(rows: Row[], threads: ThreadCard[]) {
  const requests = threads.filter((thread) => thread.state === "needs_you").map((thread) => {
    const active = topActiveTicket(linkedRows(thread, rows));
    return { thread, active, rank: priorityRank(active?.task.priority || "medium") };
  });
  requests.sort((a, b) => a.rank - b.rank || Number(!a.active) - Number(!b.active) ||
    b.thread.updated.localeCompare(a.thread.updated));
  const decisions = requests.map(({ thread }) => thread);
  const blocked = rows.filter(({ task }) => task.status === "blocked").sort(rankTickets);
  const flagged = rows.filter(({ task }) => task.flag && task.status !== "done").sort(rankTickets);
  // Bring explicit urgency and decisions on active work ahead of routine blockers.
  const all = [
    ...requests.map(({ thread, rank }) => ({ thread, rank })),
    ...blocked.map((row) => ({ row, rank: priorityRank(row.task.priority) }))
  ].sort((a, b) => a.rank - b.rank);
  return { decisions, blocked, flagged, all };
}
