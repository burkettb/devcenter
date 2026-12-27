import assert from "node:assert/strict";
import { it } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { changedSince, attentionQueue, linkedRows, missingSummary, rankTickets, rowsFor, threadUrl } from "../src/lib/work";
import type { ThreadCard, WorkProject } from "../src/types";
import { shortlistRows } from "../src/lib/shortlist";
import { NowView } from "../src/views/NowView";
import { TicketsView } from "../src/views/TicketsView";

const projects: WorkProject[] = [
  { id: "alpha", name: "Alpha", path: "alpha", tasks: [
    { id: "1", title: "Wait for feedback", status: "blocked", flag: "Already fixed?", priority: "low" },
    { id: "2", title: "Pick a date", status: "in_progress", flag: "Duplicate?" },
    { id: "3", title: "Old ticket", status: "done", flag: "Old flag" }
  ] },
  { id: "beta", name: "Beta", path: "beta", tasks: [
    { id: "1", title: "Write the guide", status: "in_progress", priority: "high" }
  ] }
];
const thread: ThreadCard = {
  id: "thread", title: "Planning", project: "alpha", kind: "", state: "needs_you",
  summary: "", left_off: "", action_items: ["Choose a date."], loose_ends: [],
  tasks: ["1"], updated: "2025-01-01", link: "[Planning](t3-thread://v2/example/one)"
};
const rows = rowsFor(projects);
const noop = () => {};

it("includes flagged work in both status counts and deduplicates the combined queue", () => {
  const queue = attentionQueue(rows, [thread]);
  assert.equal(queue.all.length, 2);
  assert.equal(queue.flagged.length, 2);
  assert.equal(queue.blocked.length, 1);
  assert.equal(rows.slice().sort(rankTickets)[0].project.id, "beta");
  const work = { projects, threads: [thread], generatedAt: "", warnings: [], threadsUnavailable: false, ticketsIncomplete: false };
  const now = renderToStaticMarkup(createElement(NowView, { work, onFilter: noop, onOpenTicket: noop, onThreads: noop }));
  const tickets = renderToStaticMarkup(createElement(TicketsView, { projects, threads: [thread], drafts: new Map(), onSaved: noop, onSelect: noop }));
  assert.match(now, /In progress <strong>2/);
  assert.match(tickets, /In Progress <span>2/);
  assert.match(now, /Blocked <span>1/);
  assert.match(tickets, /Blocked <span>1/);
  assert.match(now, /May be outdated/);
  assert.match(now, /Choose a date\./);
});

it("resolves local and qualified references without guessing ambiguous IDs", () => {
  assert.equal(linkedRows(thread, rows)[0].project.id, "alpha");
  assert.equal(linkedRows({ ...thread, tasks: ["beta/1"] }, rows)[0].project.id, "beta");
  assert.deepEqual(linkedRows({ ...thread, project: "" }, rows), []);
  assert.equal(threadUrl(thread.link), "t3-thread://v2/example/one");
  assert.equal(threadUrl("t3-thread://v2/example/two"), "t3-thread://v2/example/two");
  assert.equal(threadUrl("unrecognized"), undefined);
});

it("does not show a selected ticket that is outside the search results", () => {
  const html = renderToStaticMarkup(createElement(TicketsView, {
    projects, threads: [], drafts: new Map(), selected: { project: "beta", id: "1" },
    query: "not found", onSelect: noop, onSaved: noop
  }));
  assert.doesNotMatch(html, /Write the guide|Confirm Delete|Copy Prompt/);
  assert.deepEqual(missingSummary({ what: "Test", why: " ", done_when: [""] }), ["Why", "Done when"]);
});

it("places waiting decisions and blockers ahead of even high-priority cleanup", () => {
  const cleanup = Array.from({ length: 35 }, (_, i) => ({
    ...rows[1], task: { ...rows[1].task, id: String(i + 10), priority: "high" }
  }));
  const { all } = attentionQueue([...cleanup, rows[0]], [thread, { ...thread, id: "other" }]);
  assert.equal(all.length, 3);
  assert.ok(all.slice(0, 3).every((item) => "thread" in item || item.row.task.status === "blocked"));
});

it("uses recorded activity within a priority and flags changes after the handoff", () => {
  const older = { ...rows[0], task: { ...rows[0].task, title: "A", created: "2024-04-01" } };
  const newer = { ...rows[0], task: { ...rows[0].task, title: "Z", updated: "2025-03-01" } };
  assert.deepEqual([older, newer, rows[3]].sort(rankTickets), [rows[3], newer, older]);
  assert.equal(changedSince(thread, [newer]), true);
  assert.equal(changedSince(thread, [older]), false);
});

it("prioritizes decisions on urgent active work and explains what is waiting", () => {
  const urgent = { ...thread, id: "urgent", updated: "2024-01-01", tasks: ["beta/1"], action_items: ["Approve the outline"] };
  const { all } = attentionQueue(rows, [thread, urgent]);
  assert.ok("thread" in all[0] && all[0].thread === urgent);
  assert.ok("thread" in all[1] && all[1].thread === thread);
  const work = { projects, threads: [urgent], generatedAt: "", warnings: [], threadsUnavailable: false, ticketsIncomplete: false };
  const html = renderToStaticMarkup(createElement(NowView, { work, onFilter: noop, onOpenTicket: noop, onThreads: noop }));
  assert.match(html, /In progress · Write the guide/);
});

it("keeps the suggested order, shows evidence without invented percentages and retains the queues", () => {
  const item = { project: "Beta", title: "Pick a cover", minutes: 20, why: "The printer needs artwork.", updated: "2020-01-03" };
  const shortlist = [
    { ...item, link: thread.link, progress: "Two sketches ready" },
    { ...item, ticket: "alpha/3", title: "Already finished" },
    { ...item, ticket: "alpha/2", title: "Book the printer" },
    { ...item, ticket: "missing/2", title: "Moved away" }
  ];
  const work = { projects, threads: [{ ...thread, updated: "2020-01-01" }], generatedAt: "", warnings: [], threadsUnavailable: false, ticketsIncomplete: false, shortlist };
  const html = renderToStaticMarkup(createElement(NowView, { work, onFilter: noop, onOpenTicket: noop, onThreads: noop }));
  const top = html.split('<details class="dc-queues"')[0];
  assert.match(top, /Up next.*href="t3-thread:\/\/v2\/example\/one".*Pick a cover.*20 min.*printer needs artwork.*Two sketches ready.*May be outdated.*Book the printer/);
  assert.doesNotMatch(top, /Already finished|%|Choose a date/);
  assert.match(top, /Moved away.*Ticket unavailable/);
  assert.match(html, /Work queues and conversations.*Choose a date/);
  const unavailable = { ...work, shortlist: shortlist.slice(-1) };
  const fallback = renderToStaticMarkup(createElement(NowView, {
    work: unavailable, onFilter: noop, onOpenTicket: noop, onThreads: noop
  }));
  assert.match(fallback, /Ticket unavailable.*<details class="dc-queues" open="".*Choose a date/);
});

const now = Date.parse("2026-01-10T12:00:00Z");
const ask = { ...thread, tasks: [], action_items: ["Compare the two covers."], updated: "2026-01-10T09:00:00Z",
  left_off: "Both covers are printed. The deadline is Friday." };
const pick = { title: "Pick a cover", project: "Alpha", minutes: 20, why: "The printer needs a choice.",
  updated: "2026-01-10", ticket: "alpha/2", link: "t3-thread://v2/example/one" };

it("frees a linked slot on completion, suppresses the matching request and restores it on undo", () => {
  const spare = { ...ask, project: "beta", link: "t3-thread://v2/example/two" };
  const list = [pick, ...[1, 2, 3].map(id => ({ ...pick, ticket: undefined, link: pick.link + id }))];
  const done = rows.map(row => row.task.id === "2" ? { ...row, task: { ...row.task, status: "done" as const } } : row);
  const choose = (current: typeof rows) => shortlistRows(list, current, [ask, spare], now).map(s => s.item.link);
  assert.deepEqual(choose(rows), list.map(s => s.link));
  assert.deepEqual(choose(done), [...list.slice(1).map(s => s.link), spare.link]);
  assert.deepEqual(choose(rows), list.map(s => s.link));
});

it("replaces yesterday's ask with a newer handoff and skips waiting, done and stale work", () => {
  const [updated] = shortlistRows([{ ...pick, ticket: undefined, updated: "2026-01-09" }], rows, [ask], now);
  assert.equal(updated.item.title, ask.action_items[0]);
  assert.equal(updated.item.why, "Both covers are printed.");
  assert.equal(updated.review, true);
  assert.deepEqual(shortlistRows([], rows, [
    { ...ask, action_items: ["Review once the proof arrives."] },
    { ...ask, tasks: ["alpha/3"] },
    { ...ask, left_off: "Files in ~/drafts" },
    { ...ask, updated: "2026-01-01" }
  ], now), []);
});

it("uses recent clear choices without a shortlist file and keeps routine fixes out", () => {
  const task = { ...rows[1].task, title: "Choose the cover", updated: "2026-01-09", flag: undefined,
    what: "Review both.", why: "Start the print run.", done_when: ["One is approved."] };
  const row = { ...rows[1], task };
  const stale = { ...pick, project: "Gamma", ticket: undefined, updated: "2025-01-01" };
  assert.deepEqual(shortlistRows([], [row], [], now).map(s => s.item.ticket), ["alpha/2"]);
  assert.equal(shortlistRows([stale], [row], [], now)[0].row, row);
  for (const change of [{ title: "Fix a warning" }, { updated: "2025-01-01" }, { flag: "Check first" }, { why: "" }]) {
    assert.deepEqual(shortlistRows([], [{ ...row, task: { ...task, ...change } }], [], now), []);
  }
});

it("uses the latest saved state, including a same-day resolution, without hiding an open ticket", () => {
  const saved = { ...pick, ticket: undefined, updated: "2026-01-10T06:00:00Z" };
  for (const card of [
    { ...ask, state: "settled" as const },
    { ...ask, action_items: ["Review when the proof arrives."] },
    { ...ask, tasks: ["alpha/3"] }
  ]) {
    const previous = { ...ask, updated: "2026-01-10T07:00:00Z" };
    assert.deepEqual(shortlistRows([saved], rows, [card, previous], now), []);
    assert.equal(shortlistRows([pick], rows, [card], now)[0].row, rows[1]);
  }
  assert.deepEqual(shortlistRows([saved, saved], rows, [ask], now).map(s => s.item.title), [ask.action_items[0]]);
});

it("retiring one decision allows a later ask on that link and avoids duplicate cross-project tickets", () => {
  const finished = { ...pick, ticket: "alpha/3", updated: "2026-01-08" };
  const next = { ...ask, tasks: ["beta/1"] };
  const task = { ...rows[3].task, title: "Choose the cover", updated: "2026-01-09",
    what: "Compare the proofs.", why: "Start printing.", done_when: ["One is approved."] };
  const beta = { ...rows[3], task };
  const all = [...rows.slice(0, 3), beta];
  assert.deepEqual(shortlistRows([finished], all, [next], now).map(s => s.item.title), [ask.action_items[0]]);
  const saved = { ...pick, link: undefined, project: "Beta", ticket: "beta/1" };
  assert.deepEqual(shortlistRows([saved], all, [next], now).map(s => s.item.title), [pick.title]);
  assert.deepEqual(shortlistRows([], [{ ...beta, task: { ...task, status: "blocked" } }], [], now), []);
});
