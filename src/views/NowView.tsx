import { useState } from "react";
import { setThreadState } from "../lib/api";
import { shortlistRows } from "../lib/shortlist";
import { Questions } from "../components/Questions";
import { Shortlist } from "../components/Shortlist";
import { HandoffBody, HandoffDate, threadStateLabels } from "../components/Handoff";
import { priorityRank, taskStatusLabels } from "../lib/format";
import {
  attentionQueue, changedSince, linkedRows, rankTickets, rowsFor,
  threadUrl, ticketAge, topActiveTicket, type Row, type TicketRef
} from "../lib/work";
import { Button } from "../slate/core/Button";
import { Alert } from "../slate/feedback/Alert";
import type { Question, ThreadCard, ThreadState, WorkResponse } from "../types";

type OpenTicket = (ref: TicketRef, filter?: string) => void;

function Conversation({ thread, rows, onOpen, onChange }: {
  thread: ThreadCard;
  rows: Row[];
  onOpen: OpenTicket;
  onChange: (thread: ThreadCard) => void;
}) {
  const [copy, setCopy] = useState("");
  const tickets = linkedRows(thread, rows);
  const url = threadUrl(thread.link);
  const hidden = thread.state === "settled";
  const decision = thread.state === "needs_you";
  const active = decision && topActiveTicket(tickets);
  const action = decision && thread.action_items[0]?.replace(/https?:\/\/\S+/g, "").replace(/[: ]+$/, "");
  async function copyLink() {
    try {
      await navigator.clipboard.writeText(thread.link);
      setCopy("Copied");
      window.setTimeout(() => setCopy(""), 2000);
    } catch {
      setCopy("blocked");
    }
  }
  return (
    <details className="dc-thread">
      <summary>
        <span className="dc-kind" data-kind={thread.state}>{threadStateLabels[thread.state]}</span>
        <strong>{action || thread.title}</strong>
        <span className="dc-meta">{[thread.project, action && thread.title].filter(Boolean).join(" · ")}{thread.project || action ? " · " : ""}<HandoffDate updated={thread.updated} changed={changedSince(thread, rows)} /></span>
        {active && <span className="dc-meta">In progress · {active.task.title}</span>}
      </summary>
      <div className="dc-ticket-body">
        <HandoffBody thread={thread} />
        {tickets.length > 0 && <div><strong>Related tickets</strong><ul>
          {tickets.map(({ project, task }) => <li key={project.id + task.id}>
            <button className="dc-link" onClick={() => onOpen({ project: project.id, id: task.id })}>{task.title}</button> · {taskStatusLabels[task.status]}
          </li>)}
        </ul></div>}
        {tickets.length < thread.tasks.length && <p>Some ticket references are missing or ambiguous.</p>}
        <div className="dc-ticket-actions">
          {url ? <a className="sds-btn sds-btn--primary" href={url}>Open in T3</a> : <span>No T3 link saved</span>}
          {thread.link && <Button size="sm" variant="secondary" onClick={copyLink}>{copy === "Copied" ? copy : "Copy link"}</Button>}
          <Button size="sm" variant="ghost" onClick={() => onChange(thread)}>{hidden ? "Restore to Now" : "Hide from Now"}</Button>
        </div>
        {copy === "blocked" && <input aria-label="Thread link" readOnly value={thread.link} onFocus={(e) => e.target.select()} />}
        <p className="dc-meta">Hiding only changes this board. The conversation stays open in T3.</p>
      </div>
    </details>
  );
}

function TicketLine({ row: { project, task }, attention, filter, onOpen }: { filter: string; row: Row; attention?: boolean; onOpen: OpenTicket }) {
  const blocked = task.status === "blocked";
  return (
    <button className="dc-now-ticket" onClick={() => onOpen({ project: project.id, id: task.id }, filter)}>
      {attention && <span className="dc-kind" data-kind={blocked ? "blocked" : "flag"}>{blocked ? "Blocked" : "Double-check"}</span>}
      <strong>{task.title}</strong>
      <span className="dc-meta">{project.name} · {task.id}{ticketAge(task) && ` · ${ticketAge(task)}`}{priorityRank(task.priority) <= 1 && ` · ${task.priority} priority`}{task.flag && (!attention || blocked) && " · Double-check"}</span>
      {attention && blocked && <span className="dc-reason"><strong>Waiting on:</strong> {task.blocked_on || "No reason recorded yet."}</span>}
      {attention && task.flag && <span className="dc-reason">{task.flag}</span>}
    </button>
  );
}

const groups = ["Focus", "Decisions", "Blocked", "Double-check"] as const;

export function NowView({ work, onOpenTicket, onFilter, onThreads, onQuestions }: {
  work: WorkResponse;
  onOpenTicket: OpenTicket;
  onFilter: (filter: string) => void;
  onThreads: (threads: ThreadCard[]) => void;
  onQuestions?: (questions: Question[]) => void;
}) {
  const [group, setGroup] = useState<typeof groups[number]>("Focus");
  const [expanded, setExpanded] = useState(false);
  const [undo, setUndo] = useState<ThreadCard>();
  const [error, setError] = useState("");
  const rows = rowsFor(work.projects);
  const { all, decisions, blocked, flagged } = attentionQueue(rows, work.threads);
  const active = rows.filter(({ task }) => task.status === "in_progress").sort(rankTickets);
  const next = rows.filter(({ task }) => task.status === "next").sort(rankTickets);
  const inbox = rows.filter(({ task }) => task.status === "inbox");
  const counts = [all.length, decisions.length, blocked.length, flagged.length];
  const queue = group === "Focus" ? all : group === "Decisions" ? decisions.map((thread) => ({ thread })) :
    (group === "Blocked" ? blocked : flagged).map((row) => ({ row }));
  const visible = expanded ? queue : queue.slice(0, 6);
  const inQueue = new Set(visible.flatMap((item) => "row" in item ? [item.row.task] : []));
  const other = work.threads.filter((t) => t.state === "unfinished" || t.state === "settle");
  const hidden = work.threads.filter((t) => t.state === "settled");
  async function change(thread: ThreadCard, state: ThreadState) {
    try {
      setError("");
      onThreads(await setThreadState(thread.id, state));
      setUndo(state === "settled" ? thread : undefined);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not update the card.");
    }
  }
  function conversation(thread: ThreadCard) {
    return <Conversation key={thread.id} thread={thread} rows={rows} onOpen={onOpenTicket}
      onChange={(card) => void change(card, card.state === "settled" ? card.hiddenFrom ?? "unfinished" : "settled")} />;
  }
  function section(label: string, status: string, items: Row[]) {
    const doubts = items.filter(({ task }) => task.flag).length;
    const preview = items.filter((item) => !inQueue.has(item.task)).slice(0, 5);
    return <section className="dc-work-section">
      <h2><button className="dc-heading-link" onClick={() => onFilter(status)}>{label} <span aria-hidden="true">→</span></button></h2>
      {doubts > 0 && <button className="dc-link" onClick={() => onFilter("flagged-" + status)}>{doubts} to double-check</button>}
      {preview.map((row) => <TicketLine filter={status} key={row.project.id + row.task.id} row={row} onOpen={onOpenTicket} />)}
    </section>;
  }
  const suggestions = shortlistRows(work.shortlist ?? [], rows, work.threads);
  const queues = <>
    <header>
      {suggestions.length || work.questions?.length ? <h2>Work queues</h2> : <h1>Your move</h1>}
      <p>{work.ticketsIncomplete && "Partial totals · "}
        {[["In progress", active.length, "in_progress"], ["Next", next.length, "next"], ["Inbox", inbox.length, "inbox"]].map(([label, count, status]) =>
          <button key={status} className="dc-count" onClick={() => onFilter(String(status))}>{label} <strong>{count}</strong></button>)}
      </p>
    </header>
    {error && <Alert tone="danger">{error}</Alert>}
    {undo && <Alert tone="info">Hidden from Now. <button className="dc-link" onClick={() => void change(undo, undo.state)}>Undo</button></Alert>}
    {work.threadsUnavailable && <Alert tone="warning">Conversation summaries are unavailable.</Alert>}
    <div className="dc-now-columns">
      <div>
        <section className="dc-queue">
          <div role="group" aria-label="Your move" className="dc-filters">
            {groups.map((label, index) => <button key={label} aria-pressed={group === label} onClick={() => { setGroup(label); setExpanded(false); }}>
              {label} <span>{(index === 0 || index === 1) && work.threadsUnavailable ? "?" : counts[index]}</span>
            </button>)}
          </div>
          {group === "Blocked" && blocked.some(({ task }) => task.flag) && <div className="dc-overlap">
            <button className="dc-link" onClick={() => onFilter("flagged-blocked")}>{blocked.filter(({ task }) => task.flag).length} blocked tickets to double-check</button>
          </div>}
          {visible.map((item) => "thread" in item ? conversation(item.thread) :
            <TicketLine key={item.row.project.id + item.row.task.id} row={item.row} filter={group === "Double-check" || item.row.task.status !== "blocked" ? "flagged" : "blocked"} attention onOpen={onOpenTicket} />)}
          {queue.length === 0 && !work.threadsUnavailable && !work.ticketsIncomplete && <p>No items in this group.</p>}
          {queue.length > 6 && <button className="dc-link" onClick={() => setExpanded(!expanded)}>{expanded ? "Show fewer" : `Show all ${queue.length}`}</button>}
        </section>
        {other.length > 0 && <section className="dc-work-section"><h2>Other conversations</h2>{other.map(conversation)}</section>}
        {hidden.length > 0 && <details className="dc-hidden"><summary>Hidden conversations ({hidden.length})</summary>{hidden.map(conversation)}</details>}
      </div>
      <aside>{section("In progress", "in_progress", active)}{section("Next tickets", "next", next)}</aside>
    </div>
  </>;

  // Questions replace the shortlist: both name the next decision, and only one can take the answer.
  if (work.questions?.length) {
    return <div className="dc-now">
      <Questions questions={work.questions} onChange={(questions) => onQuestions?.(questions)} />
      <details className="dc-queues">
        <summary>Work queues and conversations</summary>
        {queues}
      </details>
    </div>;
  }

  return <div className="dc-now">
    {suggestions.length ? <>
      <Shortlist suggestions={suggestions} onOpen={onOpenTicket} />
      <details className="dc-queues" open={!suggestions.some(({ item, row, stale }) => !stale && (item.link || row))}>
        <summary>Work queues and conversations</summary>
        {queues}
      </details>
    </> : queues}
  </div>;
}
