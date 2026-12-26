import type { TaskSaved } from "../types";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { NewTaskDialog } from "../components/TaskBoard";
import { TicketPane, type TicketDraft } from "../components/TicketPane";
import { updateTask } from "../lib/api";
import { priorityRank, taskStatusLabels } from "../lib/format";
import { changedSince, ticketAge, linkedRows, missingSummary, rankTickets, rowsFor, type Row, type TicketRef } from "../lib/work";
import { Button } from "../slate/core/Button";
import { Input } from "../slate/forms/Input";
import { Select } from "../slate/forms/Select";
import type { ProjectTask, TaskStatus, ThreadCard, WorkProject } from "../types";

type Filter = TaskStatus | "flagged" | "open";
const filters: Filter[] = ["open", "in_progress", "next", "blocked", "inbox", "backlog", "flagged", "done"];

function filterLabel(filter: Filter): string {
  if (filter === "open") return "All open";
  if (filter === "flagged") return "Double-check";
  return taskStatusLabels[filter];
}

function matches(task: ProjectTask, filter: Filter): boolean {
  if (filter === "open") return task.status !== "done";
  if (filter === "flagged") return Boolean(task.flag) && task.status !== "done";
  return task.status === filter;
}

function refFor({ project, task }: Row) {
  return { project: project.id, id: task.id };
}

export function TicketsView({
  projects, threads, drafts, projectId = "", query = "", selected, filter: requestedFilter, onSelect, onSaved
}: {
  projects: WorkProject[];
  threads: ThreadCard[];
  drafts: Map<string, TicketDraft>;
  projectId?: string;
  query?: string;
  selected?: TicketRef;
  filter?: string;
  onSelect: (ref: TicketRef | undefined, filter: string, project: string, query: string, replace?: boolean) => void;
  onSaved: TaskSaved;
}) {
  const flagStatus = requestedFilter?.startsWith("flagged-") ? requestedFilter.slice(8) : "";
  const subset = flagStatus && Object.hasOwn(taskStatusLabels, flagStatus) ? flagStatus as TaskStatus : undefined;
  const filter = subset ? "flagged" : filters.includes(requestedFilter as Filter) ? requestedFilter as Filter : selected ? "open" : "in_progress";
  const scope = subset ? "flagged-" + subset : filter;
  const [creating, setCreating] = useState(false);
  const [showFilters, setShowFilters] = useState(Boolean(projectId || query));
  const [shortcuts, setShortcuts] = useState(() => typeof window === "undefined" || localStorage.getItem("ticketKeys") !== "off");
  const listPosition = useRef<{ scroll: number; project: string; id: string } | undefined>(undefined);
  const mobileBack = useRef<HTMLButtonElement>(null);
  const [undo, setUndo] = useState<{ before: Row; after: ProjectTask }>();
  const [undoError, setUndoError] = useState("");
  const focusNext = useRef(false);
  const pane = useRef<HTMLDivElement>(null);
  const all = useMemo(() => rowsFor(projects), [projects]);
  const inScope = useMemo(() => {
    const text = query.trim().toLowerCase();
    return all.filter(({ project, task }) => (!projectId || project.id === projectId) &&
      (!text || [task.id, task.title, task.what, task.why, task.notes, task.flag, task.blocked_on,
        ...task.done_when ?? [], ...task.testing ?? [], project.name]
        .some((value) => value?.toLowerCase().includes(text))));
  }, [all, projectId, query]);
  const rows = useMemo(() => inScope.filter(({ task }) =>
    matches(task, filter) && (!subset || task.status === subset)).sort(rankTickets), [inScope, filter, subset]);
  const [pinned, setPinned] = useState<TicketRef>();
  const target = selected ?? pinned;
  const match = (row: Row) => row.project.id === target?.project && row.task.id === target.id;
  const current = rows.find(match) ?? (selected ? (!projectId && !query && !requestedFilter ? all.find(match) : undefined) : rows[0]);
  const index = current ? rows.indexOf(current) : -1;
  const key = current && `${current.project.id}/${current.task.id}`;
  const related = current ? threads.filter((thread) => linkedRows(thread, all).some((row) =>
    row.project.id === current.project.id && row.task.id === current.task.id)).map((thread) => ({ thread, changed: changedSince(thread, all) })) : [];

  useLayoutEffect(() => {
    const active = document.querySelector<HTMLElement>(".dc-tickets .dc-filters [aria-pressed=true]");
    const strip = active?.parentElement;
    if (strip && active && strip.scrollWidth > strip.clientWidth) {
      const offset = active.getBoundingClientRect().left - strip.getBoundingClientRect().left;
      if (offset < 0) strip.scrollLeft += offset;
      else if (offset + active.offsetWidth > strip.clientWidth) strip.scrollLeft += offset + active.offsetWidth - strip.clientWidth;
    }
  }, [filter, Boolean(selected)]);

  function select(row: Row) {
    const entering = !selected && window.matchMedia("(max-width: 768px)").matches;
    if (entering) {
      const scroll = pane.current?.closest("main")?.scrollTop ?? 0;
      listPosition.current = { scroll, ...refFor(row) };
    }
    focusNext.current = true;
    onSelect(refFor(row), scope, projectId, query, !entering);
  }

  function backToList() {
    if (listPosition.current) window.history.back();
    else onSelect(undefined, scope, projectId, query, true);
  }

  useLayoutEffect(() => {
    const main = pane.current?.closest("main");
    const mobile = window.matchMedia("(max-width: 768px)").matches;
    const button = document.querySelector<HTMLButtonElement>(".dc-ticket-row[aria-current]");
    if (current) setPinned(refFor(current));
    if (mobile && main) {
      if (selected) {
        main.scrollTop = 0;
        if (!drafts.has(key ?? "")) mobileBack.current?.focus({ preventScroll: true });
      } else if (listPosition.current) {
        const { scroll, project, id } = listPosition.current;
        main.scrollTop = scroll;
        const last = Array.from(main.querySelectorAll<HTMLButtonElement>(".dc-ticket-row"))
          .find((item) => item.dataset.ticket === project + "/" + id);
        (last ?? button)?.focus({ preventScroll: true });
        listPosition.current = undefined;
      }
    } else {
      if (focusNext.current) button?.focus({ preventScroll: true });
      button?.scrollIntoView({ block: "nearest" });
    }
    focusNext.current = false;
    if (pane.current) pane.current.scrollTop = 0;
  }, [key, Boolean(selected)]);

  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (!shortcuts || creating || document.querySelector("dialog[open]") || event.metaKey || event.ctrlKey || event.altKey ||
        (event.target as HTMLElement).closest("input, textarea, select, form, dialog, [contenteditable]")) return;
      const step = event.key === "j" ? 1 : event.key === "k" ? -1 : 0;
      const next = step && rows[index + step];
      if (next) {
        event.preventDefault();
        select(next);
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  const saved: TaskSaved = (project, tasks, deletion) => {
    onSaved(project, tasks, deletion);
    if (deletion) setUndo(undefined);
    if (!current || project !== current.project.id) return;
    const after = tasks.find((task) => task.id === current.task.id);
    if (after && (after.status !== current.task.status || after.flag !== current.task.flag)) {
      setUndo({ before: current, after });
      setUndoError("");
    }
    if (!after || !matches(after, filter) || (subset && after.status !== subset)) {
      const next = rows[index + 1] ?? rows[index - 1];
      if (next) select(next);
      else onSelect(undefined, scope, projectId, query, true);
    }
  };

  async function revert() {
    if (!undo) return;
    const { before: { task, project }, after } = undo;
    try {
      const tasks = await updateTask(project.path, after, {
        ...(task.status !== after.status ? { status: task.status } : {}),
        ...(task.flag !== after.flag ? { flag: task.flag ?? "" } : {})
      });
      onSaved(project.id, tasks);
      setUndo(undefined);
      select(undo.before);
    } catch (error) {
      setUndoError(error instanceof Error ? error.message : "Could not undo this change.");
    }
  }

  return <div className="dc-tickets" data-detail={Boolean(selected)}>
    <h1 className="dc-sr">Tickets</h1>
    <div className="dc-tickets-head">
      <div role="group" className="dc-filters" aria-label="Ticket status">
        {filters.map((status) => {
          const count = inScope.filter(({ task }) => matches(task, status)).length;
          return <button key={status} aria-pressed={filter === status} onClick={() => {
            setPinned(undefined);
            onSelect(undefined, status, projectId, query);
          }}>{filterLabel(status)} <span>{count}</span></button>;
        })}
      </div>
      <div className="dc-tickets-tools" data-expanded={showFilters}>
        <Button className="dc-mobile-filters" aria-expanded={showFilters} onClick={() => setShowFilters(!showFilters)}>
          {showFilters ? "Hide filters" : projectId || query ? "Filters applied" : "Search & filter"}
        </Button>
        <Select aria-label="Project" value={projectId}
          options={[{ value: "", label: "All projects" }, ...projects.map((p) => ({ value: p.id, label: p.name }))]}
          onChange={(event) => {
            setPinned(undefined);
            onSelect(undefined, scope, event.target.value, query);
          }} />
        <Input type="search" aria-label="Search tickets" placeholder="Search tickets" value={query} onChange={(event) => {
          setPinned(undefined);
          onSelect(undefined, scope, projectId, event.target.value, true);
        }} />
        <Button variant="secondary" onClick={() => setCreating(true)}>New Ticket</Button>
        <label className="dc-meta"><input type="checkbox" checked={shortcuts} onChange={(event) => {
          setShortcuts(event.target.checked);
          localStorage.setItem("ticketKeys", event.target.checked ? "on" : "off");
        }} /> J / K to move</label>
      </div>
    </div>
    {subset && <p className="dc-subset">{rows.length} to double-check in {taskStatusLabels[subset]} · <button className="dc-link" onClick={() => onSelect(undefined, "flagged", projectId, query)}>Clear status</button></p>}
    {undo && <div className="dc-notice" role="status">{undoError || `Updated ${undo.after.id}.`} <button className="dc-link" onClick={revert}>Undo</button> <button className="dc-link" onClick={() => setUndo(undefined)}>Dismiss</button></div>}
    <div className="dc-sr" role="status">{current ? `${current.project.name}, ${current.task.title}` : "No matching tickets"}</div>
    <div className="dc-tickets-split">
      <div className="dc-ticket-list">
        {rows.map(({ project, task }) => {
            const active = project.id === current?.project.id && task.id === current.task.id;
            return <button key={project.id + "/" + task.id} data-ticket={project.id + "/" + task.id} className="dc-ticket-row" aria-current={active || undefined}
              tabIndex={active || (index < 0 && task === rows[0]?.task) ? 0 : -1} onClick={() => select({ project, task })}
              onKeyDown={(e) => {
                const step = e.key === "ArrowDown" ? 1 : e.key === "ArrowUp" ? -1 : 0;
                if (step && rows[index + step]) { e.preventDefault(); select(rows[index + step]); }
              }}>
              <span>{task.title}</span>
              <small>{[
                project.name,
                ticketAge(task),
                filter === "open" || filter === "flagged" ? taskStatusLabels[task.status] : "",
                priorityRank(task.priority) <= 1 ? `${task.priority} priority` : "",
                task.flag && filter !== "flagged" ? "Double-check" : "",
                task.status !== "done" && missingSummary(task).length ? "Needs summary" : "",
                drafts.has(`${project.id}/${task.id}`) ? "Editing" : ""
              ].filter(Boolean).join(" · ")}</small>
            </button>;
        })}
        {rows.length === 0 && <p className="dc-subtle">No matching tickets. Try another status or clear the search.</p>}
      </div>
      <div className="dc-ticket-pane" ref={pane}>
        <button className="dc-link dc-mobile-back" ref={mobileBack} onClick={backToList}>← Back to {filterLabel(filter)}</button>
        {selected && !current && <p role="status">This ticket is no longer in this list. Pick another ticket or change the filters.</p>}
        {current && key && <TicketPane key={key} task={current.task} project={current.project} onSaved={saved} drafts={drafts} related={related} />}
      </div>
    </div>
    {creating && <NewTaskDialog projects={projects} initialProject={projectId} onClose={() => setCreating(false)} onSaved={onSaved}
      onCreated={(project, id, status) => onSelect({ project, id }, status, project, "")} />}
  </div>;
}
