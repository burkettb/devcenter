import type { ProjectTask } from "../types";

/** A paste-ready prompt that hands one ticket to an agent session. */
export function dispatchPrompt(task: ProjectTask, project: { name: string; path?: string }): string {
  const lines = [
    `Work on ${task.id} in ${project.name}: ${task.title}`,
    "",
    project.path ? `Repo: ${project.path}` : `Project: ${project.name} (no checkout found on the DevCenter machine)`
  ];
  if (task.branch) {
    lines.push(`Branch: ${task.branch}`);
  }
  if (task.priority) {
    lines.push(`Priority: ${task.priority}`);
  }
  if (task.status === "blocked" && task.blocked_on) lines.push(`Waiting on: ${task.blocked_on}`);
  if (task.what) {
    lines.push("", `What: ${task.what}`);
  }
  if (task.why) {
    lines.push(`Why: ${task.why}`);
  }
  if (task.done_when?.length) {
    lines.push("Done when:", ...task.done_when.map((item) => `- ${item}`));
  }
  if (task.testing?.length) {
    lines.push("Testing:", ...task.testing.map((item) => `- ${item}`));
  }
  if (task.flag) {
    lines.push("", `Check this first. ${task.flag}`);
  }
  if (task.notes?.trim()) {
    lines.push("", "Notes:", task.notes.trim());
  }
  lines.push(
    "",
    `Start with \`devcenter task start ${task.id}\` and read .devcenter/context.md. When you stop, set the task to done or blocked, log what happened with \`devcenter log\`, and run \`devcenter sync\`.`
  );
  return lines.join("\n");
}
