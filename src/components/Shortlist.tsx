import type { Suggestion } from "../lib/shortlist";
import { threadUrl, type Row, type TicketRef } from "../lib/work";
import type { ShortlistItem } from "../types";

function Destination({ item, row, onOpen }: {
  item: ShortlistItem;
  row?: Row;
  onOpen: (ref: TicketRef) => void;
}) {
  const url = threadUrl(item.link ?? "");
  if (url) {
    return <a href={url}>{item.title}<span aria-hidden="true"> ↗</span><span className="dc-sr"> in T3</span></a>;
  }
  if (row) {
    return <button type="button" onClick={() => onOpen({ project: row.project.id, id: row.task.id })}>
      {item.title}<span aria-hidden="true"> →</span>
    </button>;
  }
  return <>{item.title} <small className="dc-stale">Ticket unavailable</small></>;
}

export function Shortlist({ suggestions, onOpen }: {
  suggestions: Suggestion[];
  onOpen: (ref: TicketRef) => void;
}) {
  return <section className="dc-shortlist" aria-labelledby="shortlist-title">
    <header>
      <h1 id="shortlist-title">Up next</h1>
      <span>Suggested order · Est. time</span>
    </header>
    <ol>
      {suggestions.map(({ item, row, review, stale }, index) => {
        const date = new Date(item.updated);
        return <li key={`${item.ticket || item.link}:${index}`}>
          <span className="dc-rank" aria-hidden="true">{index + 1}</span>
          <h2><Destination item={item} row={row} onOpen={onOpen} /></h2>
          <span className="dc-estimate">{item.minutes} min{review && " review"}</span>
          <p>{item.why}</p>
          <div className="dc-evidence">
            <strong>{item.project}</strong>
            {review && <span>{row ? "Ticket" : "Handoff"} · {date.toLocaleDateString(undefined, { month: "short", day: "numeric", timeZone: "UTC" })}</span>}
            {row && item.link && <button className="dc-link" type="button"
              onClick={() => onOpen({ project: row.project.id, id: row.task.id })}>{row.task.id} →</button>}
            {item.progress && <span>{item.progress}</span>}
            {stale && <time dateTime={item.updated} className="dc-stale">
              May be outdated · {date.toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" })}
            </time>}
          </div>
        </li>;
      })}
    </ol>
  </section>;
}
