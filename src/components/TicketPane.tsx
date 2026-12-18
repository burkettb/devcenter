import type { TaskSaved } from "../types";
import { useEffect, useRef, useState } from "react";
import { TicketHandoff } from "./Handoff";
import { missingSummary } from "../lib/work";
import { deleteTask, EditConflict, updateTask } from "../lib/api";
import { dispatchPrompt } from "../lib/dispatch";
import { taskStatusLabels, taskStatusOrder } from "../lib/format";
import { Button } from "../slate/core/Button";
import { Dialog } from "../slate/feedback/Dialog";
import { Alert } from "../slate/feedback/Alert";
import { Input } from "../slate/forms/Input";
import { Select } from "../slate/forms/Select";
import { Textarea } from "../slate/forms/Textarea";
import type { ProjectTask, TaskChanges, TaskStatus, ThreadCard, WorkProject } from "../types";

function lines(value: string): string[] {
  return value
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
}

function Field({ label, text, items }: { label: string; text?: string; items?: string[] }) {
  if (!text && !items?.length) {
    return null;
  }
  const single = items?.length === 1 ? items[0] : text;
  return (
    <div className="dc-field">
      <p>
        <strong>{label}:</strong> {single}
      </p>
      {items && items.length > 1 ? (
        <ul>
          {items.map((item) => (
            <li key={item}>{item}</li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

export interface TicketDraft {
  original: ProjectTask;
  values: { title: string; what: string; why: string; doneWhen: string; blockedOn: string; testing: string; priority: string; notes: string };
}

/** One ticket, written for a person first. Agent detail stays folded at the bottom. */
export function TicketPane({
  task,
  project,
  drafts,
  related,
  onSaved
}: {
  task: ProjectTask;
  project: WorkProject;
  drafts: Map<string, TicketDraft>;
  related: { thread: ThreadCard; changed: boolean }[];
  onSaved: TaskSaved;
}) {
  const key = `${project.id}/${task.id}`;
  const [editing, setEditing] = useState(drafts.has(key));
  const editAction = useRef<HTMLSpanElement>(null);
  const returnFocus = useRef(false);
  useEffect(() => {
    if (!editing && returnFocus.current) {
      editAction.current?.closest("button")?.focus();
      returnFocus.current = false;
    }
  }, [editing]);
  const [conflict, setConflict] = useState<EditConflict>();
  const missing = missingSummary(task);
  function stopEditing() {
    returnFocus.current = true;
    drafts.delete(key);
    setEditing(false);
    setConflict(undefined);
    setError("");
  }
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [copied, setCopied] = useState(false);
  const [deleting, setDeleting] = useState<ProjectTask>();

  useEffect(() => {
    if (!copied) {
      return;
    }
    const timer = window.setTimeout(() => setCopied(false), 2000);
    return () => window.clearTimeout(timer);
  }, [copied]);

  async function run(action: () => Promise<ProjectTask[] | Awaited<ReturnType<typeof deleteTask>>>): Promise<boolean> {
    try {
      setBusy(true);
      setError("");
      const result = await action();
      if (Array.isArray(result)) onSaved(project.id, result);
      else onSaved(project.id, result.tasks, result);
      return true;
    } catch (actionError) {
      if (actionError instanceof EditConflict) setConflict(actionError);
      setError(actionError instanceof Error ? actionError.message : "The ticket could not be saved.");
      return false;
    } finally {
      setBusy(false);
    }
  }

  const change = (changes: TaskChanges, original = task) => run(() => updateTask(project.path, original, changes));

  async function copyPrompt() {
    try {
      await navigator.clipboard.writeText(dispatchPrompt(task, { name: project.name, path: project.checkout }));
      setCopied(true);
    } catch {
      setError("This browser blocked the clipboard.");
    }
  }

  if (editing) {
    return (
      <TicketForm
        task={task}
        busy={busy}
        error={error}
        draft={drafts.get(key)}
        persist={(draft) => drafts.set(key, draft)}
        conflict={conflict}
        onCancel={stopEditing}
        onSave={async (changes, original) => {
          if (Object.keys(changes).length === 0 || (await change(changes, original))) {
            stopEditing();
          }
        }}
      />
    );
  }

  const readable = Boolean(task.what || task.why || task.done_when?.length);

  return (
    <article className="dc-ticket">
      <p className="dc-ticket-context">
        {project.name} · {task.id}
        {task.priority ? ` · ${task.priority} priority` : ""}
      </p>
      <h2>{task.title}</h2>

      {error ? <Alert tone="danger">{error}</Alert> : null}
      {task.status === "blocked" && <div className="dc-waiting"><strong>Waiting on:</strong> {task.blocked_on || "No reason recorded. Use Edit to add one."}</div>}
      {task.flag ? (
        <div className="dc-flag">
          <p>{task.flag}</p>
          <div>
            <Button size="sm" variant="secondary" disabled={busy} onClick={() => void change({ status: "done", flag: "" })}>
              Mark Done
            </Button>
            <Button size="sm" variant="ghost" disabled={busy} onClick={() => void change({ flag: "" })}>
              Keep Ticket
            </Button>
          </div>
        </div>
      ) : null}

      {readable ? (
        <div className="dc-ticket-body">
          <Field label="What" text={task.what} />
          <Field label="Why" text={task.why} />
          <Field label="Done when" items={task.done_when} />
        </div>
      ) : (
        <p className="dc-subtle">This ticket has no plain-language summary yet. Use Edit to add one, or read the agent notes below.</p>
      )}

      {task.testing?.length ? <details className="dc-agent-notes"><summary>Testing</summary>
        <ol>{task.testing.map((step) => <li key={step}>{step}</li>)}</ol>
      </details> : null}
      {missing.length > 0 && task.status !== "done" && <p className="dc-meta">Before scheduling, add {missing.join(", ")} with Edit.</p>}
      <div className="dc-ticket-actions">
        <Select
          aria-label="Status"
          value={task.status}
          disabled={busy}
          options={taskStatusOrder.filter((value) => !missing.length || value === task.status || value === "inbox" || value === "done").map((value) => ({ value, label: taskStatusLabels[value] }))}
          onChange={(event) => void change({ status: event.target.value as TaskStatus })}
        />
        <Button variant="primary" onClick={() => void copyPrompt()}>
          <span aria-live="polite">{copied ? "Copied" : "Copy Prompt for Agent"}</span>
        </Button>
        <Button variant="ghost" disabled={busy} onClick={() => { setConflict(undefined); setError(""); setEditing(true); }}>
          <span ref={editAction}>Edit</span>
        </Button>
        <Button variant="ghost" disabled={busy} onClick={() => setDeleting(task)}>Delete</Button>
      </div>
      {deleting && <Dialog
        open
        title={`Delete ${deleting.id}?`}
        description={deleting.title}
        onClose={busy ? undefined : () => setDeleting(undefined)}
        footer={<>
          <Button disabled={busy} onClick={() => setDeleting(undefined)}>Cancel</Button>
          <Button variant="danger" loading={busy} onClick={async () => {
            await run(() => deleteTask(project.path, deleting));
            setDeleting(undefined);
          }}>Confirm Delete</Button>
        </>}
      >
        You can undo this for 10 minutes while the board stays open.
      </Dialog>}

      {related.length > 0 && <div className="dc-related"><strong>Conversations</strong>
        {related.map(({ thread, changed }) => <TicketHandoff key={thread.id} thread={thread} changed={changed} />)}
      </div>}
      {task.notes || task.branch ? (
        <details className="dc-agent-notes" open={!readable}>
          <summary>Agent notes</summary>
          {task.branch ? (
            <p>
              Branch <code>{task.branch}</code>
            </p>
          ) : null}
          {task.notes ? <p>{task.notes}</p> : null}
        </details>
      ) : null}
    </article>
  );
}

function TicketForm({
  task: latest,
  draft,
  persist,
  conflict,
  busy,
  error,
  onCancel,
  onSave
}: {
  task: ProjectTask;
  draft?: TicketDraft;
  persist: (draft: TicketDraft) => void;
  conflict?: EditConflict;
  busy: boolean;
  error: string;
  onCancel: () => void;
  onSave: (changes: TaskChanges, original: ProjectTask) => Promise<void>;
}) {
  // Compare with the ticket as it was when editing began. Agents may update other
  // fields meanwhile, and saving must not put the old values back.
  const [task] = useState(draft?.original ?? latest);
  const message = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (error) message.current?.focus();
  }, [error, conflict]);
  const [title, setTitle] = useState(draft?.values.title ?? task.title);
  const [what, setWhat] = useState(draft?.values.what ?? task.what ?? "");
  const [why, setWhy] = useState(draft?.values.why ?? task.why ?? "");
  const [doneWhen, setDoneWhen] = useState(draft?.values.doneWhen ?? (task.done_when ?? []).join("\n"));
  const [blockedOn, setBlockedOn] = useState(draft?.values.blockedOn ?? task.blocked_on ?? "");
  const [testing, setTesting] = useState(draft?.values.testing ?? (task.testing ?? []).join("\n"));
  const [priority, setPriority] = useState(draft?.values.priority ?? task.priority ?? "");
  const [notes, setNotes] = useState(draft?.values.notes ?? task.notes ?? "");

  useEffect(() => {
    persist({ original: task, values: { title, what, why, doneWhen, blockedOn, testing, priority, notes } });
  }, [task, title, what, why, doneWhen, blockedOn, testing, priority, notes]);

  const changes: TaskChanges = {};
  if (title !== task.title) changes.title = title;
  if (what !== (task.what ?? "")) changes.what = what.trim();
  if (why !== (task.why ?? "")) changes.why = why.trim();
  if (doneWhen !== (task.done_when ?? []).join("\n")) changes.done_when = lines(doneWhen);
  if (blockedOn !== (task.blocked_on ?? "")) changes.blocked_on = blockedOn.trim();
  if (testing !== (task.testing ?? []).join("\n")) changes.testing = lines(testing);
  if (priority !== (task.priority ?? "")) changes.priority = priority;
  if (notes !== (task.notes ?? "")) changes.notes = notes;

  const priorities = ["high", "medium", "low"];
  if (task.priority && !priorities.includes(task.priority)) {
    priorities.unshift(task.priority);
  }

  return (
    <form
      className="dc-form"
      onSubmit={(event) => {
        event.preventDefault();
        if (!busy && !conflict) void onSave(changes, task);
      }}
    >
      {error && <div tabIndex={-1} ref={message}><Alert tone="danger">{error}</Alert></div>}
      {conflict && <div className="dc-conflict">
        {conflict.fields.map((field) => <div key={field}>
          <strong>Saved {field.replace("_", " ")}</strong>
          <p>{[conflict.current[field]].flat().join("\n") || "(empty)"}</p>
          <strong>Your {field.replace("_", " ")}</strong>
          <p>{[changes[field] ?? task[field]].flat().join("\n") || "(empty)"}</p>
        </div>)}
        <Button type="button" disabled={busy || !title.trim()} onClick={() => {
          const reviewed = { ...task };
          for (const field of conflict.fields) Object.assign(reviewed, { [field]: conflict.current[field] });
          void onSave(changes, reviewed);
        }}>Save my version</Button>
        <Button type="button" variant="ghost" onClick={onCancel}>Discard my draft</Button>
      </div>}
      <Input label="Title" required autoFocus value={title} onChange={(event) => setTitle(event.target.value)} />
      <Textarea label="What" rows={2} value={what} onChange={(event) => setWhat(event.target.value)} />
      <Textarea label="Why" rows={2} value={why} onChange={(event) => setWhy(event.target.value)} />
      <Textarea label="Done when" rows={3} value={doneWhen} helpText="One per line." onChange={(event) => setDoneWhen(event.target.value)} />
      <Input label="Waiting on" value={blockedOn} helpText="Who or what can unblock this ticket?" onChange={(event) => setBlockedOn(event.target.value)} />
      <Textarea label="Testing" rows={2} value={testing} helpText="Optional. One step per line." onChange={(event) => setTesting(event.target.value)} />
      <Select
        label="Priority"
        value={priority}
        options={[{ value: "", label: "None" }, ...priorities.map((value) => ({ value, label: value }))]}
        onChange={(event) => setPriority(event.target.value)}
      />
      <Textarea label="Agent notes" rows={6} value={notes} onChange={(event) => setNotes(event.target.value)} />
      <div className="dc-ticket-actions">
        <Button type="submit" variant="primary" loading={busy} disabled={!title.trim() || Boolean(conflict)}>
          Save
        </Button>
        <Button type="button" variant="ghost" disabled={busy} onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </form>
  );
}
