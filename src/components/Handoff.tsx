import { formatRelative } from "../lib/format";
import { threadUrl } from "../lib/work";
import type { ThreadCard, ThreadState } from "../types";

export const threadStateLabels: Record<ThreadState, string> = {
  needs_you: "Decision",
  unfinished: "Unfinished",
  settle: "Ready to hide",
  settled: "Hidden"
};

export function HandoffDate({ updated, changed }: { updated: string; changed?: boolean }) {
  const date = new Date(updated);
  if (Number.isNaN(date.getTime())) return <>Save date unknown</>;
  const stale = Date.now() - date.getTime() >= 7 * 86400000;
  return <time dateTime={updated} title={date.toLocaleString()}>
    Saved {formatRelative(updated).toLowerCase()}{changed ? <span className="dc-stale"> · Linked ticket changed since</span> : stale ? <span className="dc-stale"> · May be outdated</span> : null}
  </time>;
}

export function HandoffBody({ thread, showLast = true }: { thread: ThreadCard; showLast?: boolean }) {
  return <>
    {thread.summary && <p><strong>What:</strong> {thread.summary}</p>}
    {showLast && thread.left_off && <p><strong>Left off:</strong> {thread.left_off}</p>}
    {thread.action_items.length > 0 && <div><strong>Your move:</strong><ul>{thread.action_items.map((item) => <li key={item}>{item}</li>)}</ul></div>}
    {thread.loose_ends.length > 0 && <div><strong>Not ticketed yet:</strong><ul>{thread.loose_ends.map((item) => <li key={item}>{item}</li>)}</ul></div>}
  </>;
}

export function TicketHandoff({ thread, changed }: { thread: ThreadCard; changed: boolean }) {
  const url = threadUrl(thread.link);
  return <section className="dc-handoff">
    <div className="dc-meta">
      <span className="dc-kind" data-kind={thread.state}>{threadStateLabels[thread.state]}</span>
      {" · "}<HandoffDate updated={thread.updated} changed={changed} />
    </div>
    <h3>{thread.title}</h3>
    <p><strong>Left off:</strong> {thread.left_off || "No last step recorded."}</p>
    <details>
      <summary>Read handoff</summary>
      <div className="dc-ticket-body"><HandoffBody thread={thread} showLast={false} /></div>
    </details>
    {url && <a className="dc-link" href={url}>Open in T3</a>}
  </section>;
}
