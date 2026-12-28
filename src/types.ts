export type TaskStatus = "inbox" | "backlog" | "next" | "in_progress" | "blocked" | "done";

export type IssueSeverity = "info" | "warning" | "error";

export interface ProjectMetadata {
  name?: string;
  summary?: string;
  status?: string;
  stack: string[];
  current_focus?: string;
  owner?: string;
  created?: string;
  tags: string[];
}

export interface ProjectTask {
  id: string;
  revision?: string;
  title: string;
  status: TaskStatus;
  updated?: string;
  created?: string;
  priority?: string;
  branch?: string;
  /** Plain-language summary for a person: what changes, why it matters, what bounds it. */
  what?: string;
  why?: string;
  done_when?: string[];
  blocked_on?: string;
  testing?: string[];
  /** One-sentence doubt about the ticket itself, such as "Looks done: ...". */
  flag?: string;
  /** Full technical detail, written by and for agents. */
  notes?: string;
}

export type ThreadState = "needs_you" | "unfinished" | "settle" | "settled";

/** Where an agent conversation stands, so it can be closed without losing anything. */
export interface ThreadCard {
  id: string;
  title: string;
  project: string;
  kind: string;
  state: ThreadState;
  summary: string;
  left_off: string;
  action_items: string[];
  loose_ends: string[];
  tasks: string[];
  updated: string;
  link: string;
  hiddenFrom?: Exclude<ThreadState, "settled">;
}

export interface WorkProject {
  id: string;
  name: string;
  /** Sidecar folder in the home repo; task writes go here. */
  path: string;
  /** The project's checkout on this machine, when there is one. */
  checkout?: string;
  summary?: string;
  focus?: string;
  tasks: ProjectTask[];
}

export interface ShortlistItem {
  project: string;
  title: string;
  why: string;
  minutes: number;
  progress?: string;
  updated: string;
  link?: string;
  ticket?: string;
}

export interface QuestionOption {
  label: string;
  detail?: string;
  media?: string;
}

export interface QuestionMedia {
  file: string;
  caption?: string;
}

export interface QuestionAnswer {
  choice: string;
  note?: string;
  at: string;
}

/** The way out when no offered answer fits. It needs a note. */
export const noneOfThese = "None of these";

/** A decision an agent wrote so it can be answered on the board. */
export interface Question {
  id: string;
  project: string;
  question: string;
  because: string;
  options: QuestionOption[];
  pick?: string;
  media: QuestionMedia[];
  draft?: string;
  then?: string;
  checked?: string;
  link?: string;
  answer?: QuestionAnswer;
}

export interface WorkResponse {
  generatedAt: string;
  questions?: Question[];
  shortlist?: ShortlistItem[];
  warnings: string[];
  projects: WorkProject[];
  threads: ThreadCard[];
  threadsUnavailable: boolean;
  ticketsIncomplete: boolean;
}

export interface TaskCounts {
  inbox: number;
  backlog: number;
  next: number;
  in_progress: number;
  blocked: number;
  done: number;
}

export interface ProjectDocument {
  key: string;
  label: string;
  relativePath: string;
  exists: boolean;
  empty: boolean;
  bytes: number;
  updatedAt?: string;
}

export interface LastCommit {
  hash?: string;
  subject?: string;
  author?: string;
  date?: string;
}

export interface LocalGitBranch {
  name: string;
  upstream?: string;
  upstreamMissing?: boolean;
  ahead?: number;
  behind?: number;
  lastCommitDate?: string;
  stale?: boolean;
}

export interface RemoteGitBranch {
  name: string;
  lastCommitDate?: string;
  head?: string;
}

export interface GitWorktree {
  path: string;
  branch?: string;
  head?: string;
  siblingStatus?: "clean" | "dirty" | "unknown";
}

export interface GitStashEntry {
  name: string;
  index: number;
  message: string;
  date?: string;
  hash?: string;
}

export interface GitDirtyFile {
  status: string;
  path: string;
  originalPath?: string;
}

export interface GitGraphCommit {
  hash: string;
  shortHash: string;
  parents: string[];
  date?: string;
  author?: string;
  subject: string;
  refs: string[];
  graph: string;
  head?: boolean;
}

export interface GitState {
  isRepo: boolean;
  currentBranch?: string;
  detachedHead?: string;
  localBranches: LocalGitBranch[];
  remoteBranches: RemoteGitBranch[];
  worktrees: GitWorktree[];
  worktreeListUnavailable?: boolean;
  stashes: GitStashEntry[];
  dirtyFiles: GitDirtyFile[];
  graph: GitGraphCommit[];
  localBranchCount: number;
  remoteBranchCount: number;
  branchCount: number;
  staleBranchCount: number;
  orphanBranchCount: number;
  worktreeCount: number;
  stashCount: number;
  dirty: boolean;
  statusUnknown?: boolean;
  uncommittedCount: number;
  untrackedCount: number;
  ahead?: number;
  behind?: number;
  hasUpstream: boolean;
  remoteCount: number;
  lastCommit: LastCommit;
  errors: string[];
}

export interface BranchIntent {
  name: string;
  role?: string;
  status?: string;
  parent?: string;
  purpose?: string;
  worktree?: string;
  notes: string[];
}

export interface BranchCommit {
  hash: string;
  shortHash: string;
  date?: string;
  author?: string;
  subject: string;
  filesChanged?: number;
  insertions?: number;
  deletions?: number;
}

export interface BranchCommitsResponse {
  projectPath: string;
  branch: string;
  commits: BranchCommit[];
}

export interface ComplianceIssue {
  severity: IssueSeverity;
  code: string;
  message: string;
  file?: string;
  optional?: boolean;
}

export interface DevCenterStandards {
  branch_naming: Record<string, string>;
  required_files: string[];
  task_statuses: TaskStatus[];
  preferred_license?: string;
}

export interface ProjectSummary {
  id: string;
  name: string;
  path: string;
  relativePath: string;
  status: string;
  lastModified?: string;
  /** Newest dirty-file mtime or local branch tip — "when did I last touch this". */
  lastChange?: string;
  metadata: ProjectMetadata;
  metadataExists: boolean;
  tasks: ProjectTask[];
  taskCounts: TaskCounts;
  branchIntents: BranchIntent[];
  branchIntentsExist: boolean;
  documents: ProjectDocument[];
  contextUpdatedAt?: string;
  lastAiUpdate?: string;
  git: GitState;
  compliance: ComplianceIssue[];
  attention: string[];
}

export interface ProjectsResponse {
  scanRoot: string;
  generatedAt: string;
  warnings: string[];
  standards: DevCenterStandards;
  projects: ProjectSummary[];
}

export interface TaskChanges {
  title?: string;
  status?: TaskStatus;
  priority?: string;
  branch?: string;
  what?: string;
  why?: string;
  done_when?: string[];
  blocked_on?: string;
  testing?: string[];
  flag?: string;
  notes?: string;
}

export interface TaskCreateResponse {
  projectPath: string;
  taskId: string;
  tasks: ProjectTask[];
}

export type TaskSaved = (projectId: string, tasks: ProjectTask[], deletion?: { taskId: string; undoId: string }) => void;

export interface TaskUpdateResponse {
  projectPath: string;
  taskId: string;
  tasks: ProjectTask[];
}

export interface DocumentResponse {
  projectPath: string;
  relativePath: string;
  content: string;
}
