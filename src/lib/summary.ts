type Summary = { what?: unknown; why?: unknown; done_when?: unknown };

export function missingSummary(task: Summary): string[] {
  const filled = (value: unknown) => typeof value === "string" && value.trim().length > 0;
  const missing = [];
  if (!filled(task.what)) missing.push("What");
  if (!filled(task.why)) missing.push("Why");
  const checklist = Array.isArray(task.done_when) ? task.done_when : [task.done_when];
  if (!checklist.some(filled)) missing.push("Done when");
  return missing;
}

// Older records can be edited in place or closed. Scheduling needs a complete
// summary, and an edit must not remove a field from scheduled work.
export function checkSummary(next: Summary & { status?: unknown }, previous?: Summary & { status?: unknown }) {
  if (!next.status || next.status === "inbox" || next.status === "done") return;
  const missing = missingSummary(next);
  if (!missing.length) return;
  if (previous?.status === next.status && missing.every((field) => missingSummary(previous).includes(field))) return;
  throw new Error(`Add ${missing.join(", ")} before scheduling. Save unfinished tickets in Inbox.`);
}
