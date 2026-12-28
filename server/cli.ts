#!/usr/bin/env node
import path from "node:path";
import process from "node:process";
import {
  attachSidecar,
  commitSidecar,
  detachSidecar,
  doctorSidecar,
  ensureSidecar,
  pushDevCenter,
  statusSidecar,
  type SidecarResult
} from "./sidecar";
import { autoMemoryWarnings, taskFileWarnings } from "./health";
import { expandTilde, homeConfigPath, resolveDevCenterHome, writeConfiguredHome } from "./home";
import {
  addTask,
  appendAgentLog,
  deleteTask,
  describeTask,
  listProjects,
  listTasks,
  setTaskStatus,
  sweepBacklogToInbox,
  syncMemory,
  taskStatuses
} from "./memory";
import { addQuestion, applyAnswers, applyInstructions, readQuestions, removeQuestion } from "./questions";
import {
  boardStatusLine,
  installService,
  openBoard,
  restartService,
  serviceStatus,
  uninstallService,
  type ServiceResult
} from "./service";
import { readThreads, saveThread } from "./work";
import type { ThreadState } from "../src/types";

function usage(): string {
  return `Usage: devcenter <command> [arguments] [options]

Project memory (run inside a project, or pass a path):
  attach [path]                   Attach sidecar memory (AGENTS.md, CLAUDE.md, .devcenter/).
  status [path]                   Inspect sidecar links, ignore state, and pending changes.
  doctor [path]                   Repair missing sidecar files, symlinks, and exclude entries.
  detach [path] [--clean-exclude] Remove local sidecar symlinks.
  ensure [path]                   Hook-friendly attach check: silent outside git repos,
                                  restores links for known projects, hints when unmanaged,
                                  and prints the project standards and context.

Communication:
  task list                       Show open tasks for this project.
  task add <title> [options]      Add a task to the inbox (--what, --why, --blocked-on, --done-when,
                                  --priority, --status, --branch; --notes holds agent detail).
  task describe <id> [options]    Write the readable half of a ticket (--title, --what, --why,
                                  --blocked-on, --done-when; repeat --done-when for more than one).
  task start <id>                 Mark a task in_progress.
  task done <id>                  Mark a task done.
  task set <id> <status>          Set any status (${taskStatuses.join(", ")}).
  task rm <id>                    Delete a task (the home repo's git history is the undo).
  task sweep [--all] [--dry-run]  Move backlog tasks to the inbox for triage
                                  (this project, or every project with --all).
  thread list                     Show thread cards that are still open, across projects.
  thread save <id> [options]      Record where a thread stands (--title, --project, --kind, --state,
                                  --summary, --left-off, --link; repeat --action, --loose-end, --task).
  thread settle <id>              Take a thread off the board.
  question list                   Show questions on the board, across projects.
  question add <id> [options]     Ask the user something on the board, or update it (--project, --question,
                                  --because, --pick, --then, --link; repeat --option "answer | detail").
  question remove <id>            Drop a question that no longer needs an answer.
  question apply                  Note every board answer in its project's decisions.md, clear those
                                  questions, and print messages for conversations that may be open.
  log <message>                   Append a dated note to this project's agent log.

Board:
  open                            Open the board in a browser.
  service install                 Build the app and run the board at login (launchd).
  service restart                 Rebuild and restart the board (after pulling updates).
  service status                  Show whether the board service is installed and up.
  service uninstall               Stop the board and remove the launchd agent.

DevCenter repo:
  list                            Summarize all attached projects and task counts.
  sync [-m msg]                   Commit memory changes, pull --rebase, and push.
  commit [path] [-m msg]          Commit only this project's memory.
  push                            Push the DevCenter repo.
  home [path]                     Show the resolved DevCenter home (memory repo), or set
                                  it in ~/.devcenter/config.json. DEVCENTER_HOME overrides.

Options:
  -m, --message <message>         Commit message.
  --clean-exclude                 With detach, remove exclude entries only when one worktree is registered.
  -h, --help                      Show this help.
`;
}

function printResult(result: { messages: string[]; warnings: string[] }): void {
  for (const message of result.messages) {
    if (message) {
      console.log(message);
    }
  }

  for (const warning of result.warnings) {
    if (warning) {
      console.warn(`warning: ${warning}`);
    }
  }
}

function takePath(args: string[]): string {
  const pathArg = args.find((arg) => !arg.startsWith("-"));
  return pathArg ?? ".";
}

function takeOption(args: string[], names: string[]): string | undefined {
  for (let index = 0; index < args.length; index += 1) {
    if (names.includes(args[index])) {
      const value = args[index + 1];
      if (value === undefined || value.startsWith("--")) {
        throw new Error(`${args[index]} requires a value.`);
      }
      args.splice(index, 2);
      return value;
    }
  }

  return undefined;
}

function takeOptions(args: string[], names: string[]): string[] | undefined {
  const values: string[] = [];
  for (let value = takeOption(args, names); value !== undefined; value = takeOption(args, names)) {
    values.push(value);
  }
  return values.length > 0 ? values : undefined;
}

function takeSummary(args: string[]) {
  return {
    what: takeOption(args, ["--what"]),
    blocked_on: takeOption(args, ["--blocked-on"]),
    why: takeOption(args, ["--why"]),
    done_when: takeOptions(args, ["--done-when"])
  };
}

async function runThreadCommand(args: string[]): Promise<{ messages: string[]; warnings: string[] }> {
  const [subcommand, ...rest] = args;
  const { home } = await resolveDevCenterHome();
  switch (subcommand) {
    case "list":
    case undefined: {
      const open = (await readThreads(home)).filter((thread) => thread.state !== "settled");
      return {
        messages: open.length
          ? open.map((thread) => `[${thread.state}] ${thread.id} ${thread.title}${thread.project ? ` (${thread.project})` : ""}`)
          : ["No open thread cards."],
        warnings: []
      };
    }
    case "save": {
      const changes = {
        title: takeOption(rest, ["--title"]),
        project: takeOption(rest, ["--project"]),
        kind: takeOption(rest, ["--kind"]),
        state: takeOption(rest, ["--state"]) as ThreadState | undefined,
        summary: takeOption(rest, ["--summary"]),
        left_off: takeOption(rest, ["--left-off"]),
        link: takeOption(rest, ["--link"]),
        action_items: takeOptions(rest, ["--action"]),
        loose_ends: takeOptions(rest, ["--loose-end"]),
        tasks: takeOptions(rest, ["--task"]),
        updated: new Date().toISOString()
      };
      const [id = ""] = rest;
      await saveThread(home, id, changes);
      return { messages: [`saved thread ${id}`], warnings: [] };
    }
    case "settle": {
      const [id = ""] = rest;
      await saveThread(home, id, { state: "settled" });
      return { messages: [`settled thread ${id}`], warnings: [] };
    }
    default:
      throw new Error(`Unknown thread subcommand: ${subcommand}`);
  }
}

async function runQuestionCommand(args: string[]): Promise<{ messages: string[]; warnings: string[] }> {
  const [subcommand, ...rest] = args;
  const { home } = await resolveDevCenterHome();
  switch (subcommand) {
    case "list":
    case undefined: {
      const warnings: string[] = [];
      const questions = await readQuestions(home, warnings);
      return {
        messages: questions.length
          ? questions.map(({ id, project, question, answer }) => `[${answer ? "answered" : "open"}] ${id} ${question} (${project})`)
          : ["No questions on the board."],
        warnings
      };
    }
    case "add": {
      const fields = {
        project: takeOption(rest, ["--project"]),
        question: takeOption(rest, ["--question"]),
        because: takeOption(rest, ["--because"]),
        options: takeOptions(rest, ["--option"]),
        pick: takeOption(rest, ["--pick"]),
        then: takeOption(rest, ["--then"]),
        link: takeOption(rest, ["--link"])
      };
      const [id = "", ...extra] = rest;
      if (id.startsWith("-") || extra.length) throw new Error(`Unexpected argument: ${id.startsWith("-") ? id : extra[0]}`);
      await addQuestion(home, { id, ...fields });
      return { messages: [`saved question ${id}`], warnings: [] };
    }
    case "remove": {
      const [id = ""] = rest;
      await removeQuestion(home, id);
      return { messages: [`removed question ${id}`], warnings: [] };
    }
    case "apply": {
      const applied = await applyAnswers(home);
      return { messages: [applyInstructions(applied).join("\n")], warnings: applied.warnings };
    }
    default:
      throw new Error(`Unknown question subcommand: ${subcommand}`);
  }
}

async function runServiceCommand(args: string[]): Promise<ServiceResult> {
  const [subcommand] = args;
  switch (subcommand) {
    case "install":
      return installService();
    case "restart":
      return restartService();
    case "uninstall":
      return uninstallService();
    case "status":
    case undefined:
      return serviceStatus();
    default:
      throw new Error(`Unknown service subcommand: ${subcommand}`);
  }
}

async function runTaskCommand(args: string[]): Promise<SidecarResult> {
  const [subcommand, ...rest] = args;

  switch (subcommand) {
    case "list":
    case undefined:
      return listTasks(".");
    case "add": {
      const priority = takeOption(rest, ["-p", "--priority"]);
      const status = takeOption(rest, ["--status"]);
      const notes = takeOption(rest, ["-n", "--notes"]);
      const branch = takeOption(rest, ["-b", "--branch"]);
      const summary = takeSummary(rest);
      const title = rest.filter((arg) => !arg.startsWith("-")).join(" ");
      return addTask(".", title, { priority, status, notes, branch, ...summary });
    }
    case "describe": {
      const title = takeOption(rest, ["--title"]);
      const summary = takeSummary(rest);
      const [id] = rest;
      if (!id || rest.length > 1) {
        throw new Error(`task describe takes one task id. Quote option values that contain spaces.${rest.length > 1 ? ` Got: ${rest.join(" ")}` : ""}`);
      }
      return describeTask(".", id, { title, ...summary });
    }
    case "start": {
      const [id] = rest;
      if (!id) {
        throw new Error("task start requires a task id.");
      }
      return setTaskStatus(".", id, "in_progress");
    }
    case "done": {
      const [id] = rest;
      if (!id) {
        throw new Error("task done requires a task id.");
      }
      return setTaskStatus(".", id, "done");
    }
    case "set": {
      const [id, status] = rest;
      if (!id || !status) {
        throw new Error("task set requires a task id and a status.");
      }
      return setTaskStatus(".", id, status);
    }
    case "rm": {
      const [id] = rest;
      if (!id) {
        throw new Error("task rm requires a task id.");
      }
      return deleteTask(".", id);
    }
    case "sweep": {
      const options = { all: false, dryRun: false };
      for (const arg of rest) {
        if (arg === "--all") {
          options.all = true;
        } else if (arg === "--dry-run") {
          options.dryRun = true;
        } else {
          throw new Error(`Unexpected argument ${JSON.stringify(arg)}. Usage: devcenter task sweep [--all] [--dry-run]`);
        }
      }
      return sweepBacklogToInbox(".", options);
    }
    default:
      throw new Error(`Unknown task subcommand: ${subcommand}`);
  }
}

async function main(argv: string[]): Promise<number> {
  const [command, ...args] = argv;

  if (!command || command === "--help" || command === "-h") {
    console.log(usage());
    return command ? 0 : 1;
  }

  switch (command) {
    case "attach": {
      const result = await attachSidecar(takePath(args));
      printResult(result);
      return result.exitCode;
    }
    case "status": {
      const result = await statusSidecar(takePath(args));
      result.messages.push(await boardStatusLine());
      printResult(result);
      return result.exitCode;
    }
    case "doctor": {
      const result = await doctorSidecar(takePath(args));
      result.warnings.push(
        ...(await taskFileWarnings(path.join(result.storagePath, ".devcenter", "tasks.yaml"))),
        ...(await autoMemoryWarnings(result.projectPath))
      );
      printResult(result);
      return result.exitCode;
    }
    case "detach": {
      const cleanExclude = args.includes("--clean-exclude");
      const result = await detachSidecar(takePath(args.filter((arg) => arg !== "--clean-exclude")), { cleanExclude });
      printResult(result);
      return result.exitCode;
    }
    case "task": {
      const result = await runTaskCommand(args);
      printResult(result);
      return result.exitCode;
    }
    case "thread": {
      printResult(await runThreadCommand(args));
      return 0;
    }
    case "question": {
      printResult(await runQuestionCommand(args));
      return 0;
    }
    case "log": {
      const message = args.join(" ");
      const result = await appendAgentLog(".", message);
      printResult(result);
      return result.exitCode;
    }
    case "list": {
      const result = await listProjects();
      printResult(result);
      return result.exitCode;
    }
    case "sync": {
      const message = takeOption(args, ["-m", "--message"]);
      const result = await syncMemory(undefined, message);
      printResult(result);
      return result.exitCode;
    }
    case "commit": {
      const message = takeOption(args, ["-m", "--message"]);
      const result = await commitSidecar(takePath(args), message);
      printResult(result);
      return result.exitCode;
    }
    case "push": {
      const result = await pushDevCenter();
      printResult(result);
      return result.exitCode;
    }
    case "ensure": {
      const result = await ensureSidecar(takePath(args));
      // Only attached projects get the board line; ensure stays quiet elsewhere.
      // It sits right under the status line, ahead of the printed project files.
      const statusIndex = result.messages.findIndex((message) => /^DevCenter: ".*" attached/.test(message));
      if (statusIndex !== -1) {
        result.messages.splice(statusIndex + 1, 0, await boardStatusLine());
      }
      printResult(result);
      return result.exitCode;
    }
    case "service": {
      const result = await runServiceCommand(args);
      printResult(result);
      return result.exitCode;
    }
    case "open": {
      const result = await openBoard();
      printResult(result);
      return result.exitCode;
    }
    case "home": {
      const target = args.find((arg) => !arg.startsWith("-"));
      if (target) {
        const resolved = path.resolve(expandTilde(target));
        const configPath = await writeConfiguredHome(resolved);
        console.log(`DevCenter home set to ${resolved} (${configPath})`);
        return 0;
      }

      const resolution = await resolveDevCenterHome();
      const sourceLabel =
        resolution.source === "env"
          ? "DEVCENTER_HOME"
          : resolution.source === "config"
            ? homeConfigPath()
            : "app repo fallback";
      console.log(`${resolution.home} (from ${sourceLabel})`);
      return 0;
    }
    default:
      throw new Error(`Unknown command: ${command}. Run devcenter --help.`);
  }
}

main(process.argv.slice(2))
  .then((exitCode) => {
    process.exitCode = exitCode;
  })
  .catch((error: unknown) => {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`error: ${message}`);
    process.exitCode = 1;
  });
