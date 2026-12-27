import type { ShortlistItem, ThreadCard } from "../types";
import { linkedRows, missingSummary, rankTickets, threadUrl, type Row } from "./work";

export type Suggestion = { item: ShortlistItem; row?: Row; review?: boolean; stale?: boolean };

const week = 7 * 86_400_000;

function recent(date: string, now: number) {
  const age = now - Date.parse(date);
  return age >= -86_400_000 && age < week;
}

function cleanLine(text: string, limit: number) {
  return text.length <= limit && !/(?:^|\s)(?:~?\/|https?:\/\/)|[\r\n]/i.test(text);
}

// A review is a time box, not an estimate for completing the underlying work.
function handoff(thread: ThreadCard, now: number): Suggestion | undefined {
  const link = threadUrl(thread.link);
  const title = thread.action_items[0]?.split(/(?<=[.!?])\s+(?=On [^:]+:|https?:\/\/|~?\/)/)[0].trim();
  const why = thread.left_off.split(/(?<=[.!?])\s/).find(line => line && cleanLine(line, 200));
  if (!link || !thread.project || !recent(thread.updated, now) || !title || !cleanLine(title, 140) ||
      !why || title === why || /\b(when|once|waiting (on|for))\b/i.test(title)) return;
  return { review: true, item: {
    project: thread.project, title, why, minutes: 15, updated: thread.updated, link
  } };
}

function decision(row: Row, now: number): Suggestion | undefined {
  const { task, project } = row;
  const updated = task.updated || task.created || "";
  if (!["next", "in_progress"].includes(task.status) || task.flag || !recent(updated, now) ||
      !/^(choose|decide|pick|approve)\b/i.test(task.title) || missingSummary(task).length ||
      !task.why || !cleanLine(task.why, 200) || !cleanLine(task.title, 140)) return;
  return { row, review: true, item: {
    project: project.name, title: task.title, why: task.why, minutes: 15, updated,
    ticket: `${project.id}/${task.id}`
  } };
}

// Compare at the recorded precision. A date alone doesn't say which edit
// happened first on that day.
function newer(handoff: string, saved: string) {
  const time = Date.parse(handoff);
  if (!Number.isFinite(time)) return false;
  return saved.length === 10 ? new Date(time).toISOString().slice(0, 10) > saved : time > Date.parse(saved);
}

function projectKey(name: string) {
  return name.toLowerCase().replace(/[ _-]/g, "");
}

// Derive the four slots after each poll, local edit or undo. Never rewrite
// private notes or advance the date someone last checked a recommendation.
export function shortlistRows(items: ShortlistItem[], rows: Row[], threads: ThreadCard[], now = Date.now()) {
  const cards = new Map<string, ThreadCard>();
  for (const thread of threads) {
    const link = threadUrl(thread.link);
    if (!link) continue;
    const previous = cards.get(link);
    if (!previous || (Date.parse(thread.updated) || 0) > (Date.parse(previous.updated) || 0)) cards.set(link, thread);
  }

  const result: Suggestion[] = [];
  const older: Suggestion[] = [];
  const projects = new Set<string>();
  const used = new Set<Row>();
  const links = new Set<string>();

  function add(suggestion: Suggestion, related: Row[] = []) {
    const { item, row } = suggestion;
    if (result.length >= 4 || (row && used.has(row))) return;
    result.push(suggestion);
    projects.add(projectKey(item.project));
    if (row) {
      projects.add(projectKey(row.project.id));
      used.add(row);
    }
    for (const ticket of related) used.add(ticket);
    if (item.link) links.add(threadUrl(item.link) || item.link);
  }

  function addRequest(link: string, card: ThreadCard) {
    if (card.state !== "needs_you" || links.has(link) || projects.has(projectKey(card.project))) return;
    const suggestion = handoff(card, now);
    if (!suggestion) return;
    const related = linkedRows(card, rows).filter(({ task }) => task.status !== "done");
    if (related.some(row => used.has(row)) || (card.tasks.length && !related.length)) return;
    add(suggestion, related);
  }

  for (const item of items) {
    if (result.length === 4) return result;
    const matches = item.ticket ? rows.filter(({ project, task }) => item.ticket === `${project.id}/${task.id}`) : [];
    const row = matches.length === 1 ? matches[0] : undefined;
    const link = threadUrl(item.link || "");
    const card = link && cards.get(link);
    const superseded = card && newer(card.updated, item.updated);
    if (row?.task.status === "done") {
      if (link && !superseded) links.add(link);
      continue;
    }
    // An explicit open ticket stays actionable even when its discussion is hidden.
    if (!row && link && card && superseded) {
      addRequest(link, card);
      continue;
    }
    const stale = !recent(item.updated, now);
    if (stale || (!row && !link)) older.push({ item, row, stale });
    else add({ item, row });
  }

  for (const [link, card] of cards) {
    if (result.length === 4) return result;
    addRequest(link, card);
  }
  if (result.length < 4) {
    for (const row of rows.filter(row => !used.has(row)).sort(rankTickets)) {
      if (projects.has(projectKey(row.project.id))) continue;
      const suggestion = decision(row, now);
      if (suggestion) add(suggestion);
      if (result.length === 4) return result;
    }
  }
  for (const suggestion of older) {
    if (suggestion.item.link && links.has(threadUrl(suggestion.item.link) || suggestion.item.link)) continue;
    add(suggestion);
  }
  return result;
}
