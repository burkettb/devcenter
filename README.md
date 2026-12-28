# DevCenter

DevCenter is a communication layer between you and the AI agents working across your projects. Standards, project context, and tasks flow out to every agent automatically; task updates and handoff notes flow back — all through plain files in git, with a local dashboard on top.

Every managed project gets a **sidecar**: private memory stored in your DevCenter *home* repo and symlinked into the project checkout. Agents launched inside a project automatically read the shared standards, current context, and open tasks — and write back task updates and handoff notes. The project repo's own git never sees any of it.

## The two-repo model

DevCenter separates the **app** (this repo, public, stateless) from your **home** (a private repo holding all memory):

```
devcenter (this repo — the app)
├── standards/defaults.yaml          ← built-in conventions every environment inherits
├── server/                          ← CLI + scan server
├── src/                             ← dashboard
└── docs/                            ← product and setup docs

your DevCenter home (private repo, e.g. devcenter-personal)
├── shortlist.yaml                   ← suggested next actions, in order (optional)
├── questions.yaml                   ← questions waiting on the board (optional)
├── threads.yaml                     ← saved conversation handoffs (optional)
├── standards/global.yaml            ← environment overlay (what this environment does differently)
└── projects/<name>/
    ├── AGENTS.md                    ← agent instructions + protocol
    └── .devcenter/
        ├── project.yaml             ← identity, status, current focus
        ├── tasks.yaml               ← task list (agents update this)
        ├── context.md               ← state, problems, next steps
        ├── decisions.md             ← durable decisions
        ├── agent-log.md             ← dated agent handoff notes
        ├── standards.yaml           ← project-specific overrides
        └── global-standards.yaml    ← generated snapshot of defaults + overlay

project checkout (e.g. ~/dev/MyApp)
├── AGENTS.md  → symlink into sidecar   (read by Codex etc.)
├── CLAUDE.md  → symlink to AGENTS.md   (read by Claude Code)
└── .devcenter → symlink into sidecar
```

The symlinks are ignored through each project's `.git/info/exclude`, so nothing DevCenter-related is ever tracked or pushed by the project repo. One app install serves whichever home belongs on that machine — so a personal device and a work device can share the app and the built-in conventions while keeping their memory completely separate. See [docs/SETUP.md](docs/SETUP.md).

## Setup

```bash
git clone <this repo> ~/dev/devcenter
cd ~/dev/devcenter
npm install
npm link                                  # puts `devcenter` on your PATH

# create (or clone) your private home repo, then point this machine at it:
devcenter home ~/dev/devcenter-personal
```

Full first-time, second-device, and work-environment walkthroughs — including Claude Code and Codex hook wiring — are in [docs/SETUP.md](docs/SETUP.md).

## CLI

Attach a project (run inside it, or pass a path):

```bash
devcenter attach            # create sidecar memory + symlinks
devcenter status            # inspect links, ignore state, pending changes
devcenter doctor            # repair links, missing files, exclude entries
devcenter detach            # remove local symlinks (memory stays in the home)
devcenter ensure            # hook-friendly: silent outside git repos, restores
                            # links for known projects, hints when unmanaged
```

Communicate (agents and humans, from inside any attached project):

```bash
devcenter task list
devcenter task add "Fix flaky auth test" --priority high   # lands in the inbox
devcenter task start MA-001
devcenter task done MA-001
devcenter task rm MA-002
devcenter task sweep --all --dry-run   # preview moving backlog into the inbox
devcenter log "Refactored auth middleware; tests green."
```

Across all projects:

```bash
devcenter list              # every project, status, and task counts
devcenter sync              # refresh standards snapshots, commit memory, pull --rebase, push
devcenter home [path]       # show or set this machine's DevCenter home
```

## The agent protocol

Each sidecar `AGENTS.md` instructs agents to:

1. Read global standards, project overrides, context, and tasks before working.
2. Claim a task (`in_progress`) when one covers their work.
3. Before finishing: mark tasks done, add tasks for discovered follow-ups, append a dated `agent-log.md` summary, refresh `context.md`, and run `devcenter sync`.

New tasks start in the `inbox` status. Triage them in Tickets or on the project board so agent-proposed follow-ups never pile up unreviewed. Task completions and new tasks flow back through `tasks.yaml` and `agent-log.md`, land in the home repo via `devcenter sync`, and show up in the dashboard and `devcenter list`.

### Readable tickets

A ticket has two halves. `title`, `what`, `why` and `done_when` are short and plain, for the person deciding. `notes` holds the technical detail, for the agent doing the work. An optional `flag` records a doubt about the ticket itself ("Looks done: ...").

```bash
devcenter task add "Back up the photo library" \
  --what "Copy the library to a second disk every night." \
  --why "One failed disk loses everything." \
  --done-when "A restore has been tested" \
  --notes "technical detail for agents"
devcenter task describe DC-012 --what "..." --why "..." --done-when "..."
```

The board, CLI and API accept a title alone as an inbox draft. Add What, Why and Done when before scheduling it. Use `--blocked-on "Design approval"` with `task add` or `task describe` to record a blocker. Testing steps and agent notes are optional.

### Thread cards

`threads.yaml` in the home repo records where each agent conversation stands, so it can be closed without losing anything. `devcenter thread save <id>` writes a card (state is `needs_you`, `unfinished`, `settle` or `settled`), `thread list` shows the open ones, and `thread settle <id>` hides a card. Hiding a card leaves the conversation open in T3. Restore it from Hidden conversations. The date is the last saved handoff. After seven days the board flags it as potentially outdated. Use `--link` for a T3 link and `--task project/id` to disambiguate ticket IDs.

### Questions

An agent can ask on the board instead of waiting in a conversation. Now shows each question with its answers, a suggestion and space for a note.

```bash
devcenter question add watering-skip --project garden \
  --question "How much rain should skip a watering?" \
  --because "The schedule works. I'd use 5 mm because lighter rain didn't reach the roots." \
  --option "2 mm | Skips more often" --option "5 mm" --pick "5 mm" \
  --then "Set the threshold" --link "t3-thread://v2/example/one"
devcenter question list
devcenter question remove watering-skip
devcenter question apply
```

`question apply` notes every answer in its project's `decisions.md` and takes those questions off the board. It prints a message for each linked conversation, and the agent running it sends that message only if the conversation is still open. "None of these" is only noted. Nothing else starts. If you answered on another machine, run `devcenter sync` there first.

Questions are kept in `questions.yaml`. For pictures or a draft, put the files in `questions/` in the home repo and add `media` (a list of `file` and `caption`) or `draft` (a file name) to the question.

## Standards

Standards layer in three levels, each deep-merging over the previous (arrays and scalars replace):

1. **Built-in defaults** — [standards/defaults.yaml](standards/defaults.yaml), shipped with the app: commit format, pushing/branching rules, gitignore hygiene, CI/CD shape.
2. **Environment overlay** — `standards/global.yaml` in your home repo: what this environment does differently (e.g. a work machine requiring PRs everywhere).
3. **Project overrides** — each sidecar's `.devcenter/standards.yaml`.

Attach, doctor, and sync materialize the merged first two layers into each sidecar's `global-standards.yaml` — a generated snapshot agents read through the project checkout. Edit the sources and run `devcenter sync`; never edit the snapshot.

## Dashboard

Run the board as a login service so it is always at the same URL:

```bash
devcenter service install   # build, then run at login via launchd (macOS)
devcenter open              # open http://localhost:4173
devcenter service status    # installed? answering? where is the log?
devcenter service restart   # rebuild and restart after pulling updates
devcenter service uninstall
```

`devcenter ensure` and `devcenter status` print the board URL, or a hint when it is not running. For development, `npm run dev` serves the same app with hot reload.

**Now** shows a short list of suggested actions. You or an agent can keep it in `shortlist.yaml` at the root of the private home. Put the most useful decision first. Give each row a stopping point that fits in 15–60 minutes.

```yaml
- project: Photo editor
  title: Pick the default crop
  why: Compare the two prints and choose the one that keeps everyone in frame.
  minutes: 15
  progress: Both samples printed · One choice left
  updated: 2026-12-26
  ticket: photos/P-12
```

Set `ticket` (project folder and ticket ID), `link` (a T3 conversation URL), or both. With both, the title opens the conversation and the ticket ID opens its details. Closing the ticket removes the suggestion. Undo brings it back. Hiding a handoff alone doesn't close a linked ticket.

Now recalculates up to four actions after edits, on return to the tab and every 20 seconds while visible. For conversation-only entries, a newer handoff replaces the ask or retires it if there's no longer a decision. Use a UTC timestamp like `2026-01-20T12:34:56Z` in `updated` to distinguish changes on the same day. Empty slots go to recent requests for a decision, then to clearly described tickets starting with Choose, Decide, Pick or Approve. These get a 15-minute review window. That's time to review the choice, not a prediction of how long the whole ticket will take.

With `shortlist.yaml` present, `devcenter ensure` asks agents to put quick choices on the board as questions, save other outstanding decisions when handing off changes, and update the same conversation when resolved. An empty list (`[]`) enables this reminder without pinning any actions.

Keep `progress` factual or omit it. Use a percentage only for a known total. Refresh `updated` when you verify the recommendation. After seven days saved actions move behind fresh ones and show their date. Automatic suggestions use local tickets and saved handoffs from the last week. They work without a shortlist file and never rewrite it or read live conversation history. Run `devcenter sync` to share saved changes across machines.

**Work queues and conversations** opens below the list. With no suggestions, Now shows these queues directly. Focus prioritizes decisions linked to active work and urgent blockers. Double-check includes flagged blockers. Tickets sort across projects by priority, then recent activity when recorded. Opening a ticket from a queue keeps you in that queue.

**Tickets** keeps the project, search and selection in the URL. Use the arrow keys on the list or `j` and `k` to move. Unsaved edits survive switching tickets in the same tab until reload. If another editor changes the same field, review the saved value and your draft before replacing it. You can undo a deletion for ten minutes while the tab and server stay open. Reloading the tab clears the undo notice.

Both views read the home repo directly and refresh every 20 seconds, so a project appears even without a checkout on this machine.

**Projects** scans `~/dev` by default and renders repository health (branches, dirty state, ahead/behind, stashes, worktrees), aggregated tasks, docs, standards compliance, and per-repo pages with branch maps and commit timelines.

Override the scan root with `DEV_CENTER_ROOT=/path npm run dev`, or copy `devcenter.config.example.json` to `devcenter.config.json`:

```json
{
  "scanRoot": "~/dev",
  "maxDepth": 3,
  "port": 4173,
  "excludeSubdirectories": [],
  "extraProjects": []
}
```

The scan skips dot-directories and anything outside `scanRoot`. List repos like that in `extraProjects` (e.g. `"~/.dotfiles"`) or `DEV_CENTER_EXTRA_PROJECTS=~/a,~/b` to show them anyway.

## Development

```bash
npm test           # node test runner over server/*.test.ts
npm run build      # typecheck + vite build
```
