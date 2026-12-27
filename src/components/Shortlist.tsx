import { shortlistRows, threadUrl, type Row, type TicketRef } from "../lib/work";
import type { ShortlistItem } from "../types";

type Suggestions = ReturnType<typeof shortlistRows>;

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
  suggestions: Suggestions;
  onOpen: (ref: TicketRef) => void;
}) {
  return <section className="dc-shortlist" aria-labelledby="shortlist-title">
    <header>
      <h1 id="shortlist-title">Up next</h1>
      <span>Suggested order · Est. time</span>
    </header>
    <ol>
      {suggestions.map(({ item, row }, index) => {
        const date = new Date(item.updated);
        const stale = Date.now() - date.getTime() >= 7 * 86_400_000;
        return <li key={`${item.ticket || item.link}:${index}`}>
          <span className="dc-rank" aria-hidden="true">{index + 1}</span>
          <h2><Destination item={item} row={row} onOpen={onOpen} /></h2>
          <span className="dc-estimate">{item.minutes} min</span>
          <p>{item.why}</p>
          <div className="dc-evidence">
            <strong>{item.project}</strong>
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
