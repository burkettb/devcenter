import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Button } from "./slate/core/Button";
import { IconButton } from "./slate/core/IconButton";
import { TopNavShell } from "./slate/dashboard/TopNavShell";
import { Alert } from "./slate/feedback/Alert";
import { Spinner } from "./slate/feedback/Spinner";
import {
  countTaskStatuses,
  formatRelative,
  projectMatchesDashboardFilter,
  rootFolder,
  type DashboardFilterKey
} from "./lib/format";
import { fetchWork, restoreTask } from "./lib/api";
import type { ProjectsResponse, ProjectSummary, ProjectTask, WorkResponse } from "./types";
import { DashboardView } from "./views/DashboardView";
import { NowView } from "./views/NowView";
import { RepositoryView } from "./views/RepositoryView";
import { StandardsView } from "./views/StandardsView";
import type { TicketRef } from "./lib/work";
import type { TicketDraft } from "./components/TicketPane";
import { TicketsView } from "./views/TicketsView";

type ViewKey = "now" | "tickets" | "dashboard" | "repo" | "standards";

const navItems: Array<{ key: ViewKey; label: string }> = [
  { key: "now", label: "Now" },
  { key: "tickets", label: "Tickets" },
  { key: "dashboard", label: "Projects" }
];

const refreshMs = 20_000;

interface Route {
  view: ViewKey;
  ticket?: TicketRef;
  filter?: string;
  projectId?: string;
  query?: string;
}

/** #/now, #/tickets/<project>/<id>, #/tickets?status=inbox, #/dashboard, #/standards */
function parseRoute(hash: string): Route {
  const [pathPart, queryPart] = hash.replace(/^#\/?/, "").split("?");
  const [view, project, id] = pathPart.split("/").map(decodeURIComponent);
  const params = new URLSearchParams(queryPart);
  const filter = params.get("status") ?? undefined;
  if (view === "tickets") {
    return { view, filter, query: params.get("q") ?? "", projectId: params.get("project") ?? "", ticket: project && id ? { project, id } : undefined };
  }
  return { view: view === "dashboard" || view === "standards" ? view : "now" };
}

type Deletion = { taskId: string; undoId: string };

function DeleteNotice({ deletion, dismiss, restored }: {
  deletion: Deletion;
  dismiss: () => void;
  restored: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    const timer = window.setTimeout(dismiss, 10 * 60_000);
    return () => window.clearTimeout(timer);
  }, [deletion.undoId]);
  async function undo() {
    setBusy(true);
    setError("");
    try {
      await restoreTask(deletion.undoId);
      restored();
      dismiss();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not restore ticket.");
      setBusy(false);
    }
  }
  return <div className="dc-notice" role="status">
    {error || `Deleted ${deletion.taskId}.`}{" "}
    <button className="dc-link" disabled={busy} onClick={undo}>{error ? "Try again" : "Undo"}</button>
    <button className="dc-link" onClick={dismiss}>Dismiss</button>
  </div>;
}

export function App() {
  const [deletions, setDeletions] = useState<Deletion[]>([]);
  function rememberDeletion({ taskId, undoId }: Deletion) {
    setDeletions((items) => [...items, { taskId, undoId }]);
  }
  const [route, setRoute] = useState<Route>(() => parseRoute(window.location.hash));
  const lastTickets = useRef("#/tickets");
  useEffect(() => {
    if (route.view === "tickets") lastTickets.current = window.location.hash;
  }, [route]);
  const loadVersion = useRef(0);
  const [drafts] = useState(() => new Map<string, TicketDraft>());
  useEffect(() => {
    function warnOnReload(event: BeforeUnloadEvent) {
      if (drafts.size) event.preventDefault();
    }
    window.addEventListener("beforeunload", warnOnReload);
    return () => window.removeEventListener("beforeunload", warnOnReload);
  }, [drafts]);
  const [work, setWork] = useState<WorkResponse>();
  const [refreshing, setRefreshing] = useState(false);
  const [workError, setWorkError] = useState("");
  const [data, setData] = useState<ProjectsResponse>();
  const [selectedId, setSelectedId] = useState<string>();
  const [repoOpen, setRepoOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [showOptionalMetadataIssues, setShowOptionalMetadataIssues] = useState(false);
  const [activeFilters, setActiveFilters] = useState<DashboardFilterKey[]>([]);
  const [hiddenRootFolders, setHiddenRootFolders] = useState<string[]>([]);

  async function loadProjects() {
    try {
      setLoading(true);
      setError("");
      const response = await fetch("/api/projects");
      if (!response.ok) {
        throw new Error(await response.text());
      }

      const payload = (await response.json()) as ProjectsResponse;
      setData(payload);
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : "Projects could not be loaded.");
    } finally {
      setLoading(false);
    }
  }

  const view: ViewKey = repoOpen ? "repo" : route.view;

  function setView(next: ViewKey) {
    setRepoOpen(next === "repo");
    if (next !== "repo") {
      window.location.hash = next === "tickets" ? lastTickets.current : `#/${next}`;
    }
  }

  const loadWork = useCallback(async (manual = false) => {
    if (manual) setRefreshing(true);
    const version = ++loadVersion.current;
    try {
      const response = await fetchWork();
      if (version !== loadVersion.current) return;
      setWork(response);
      setWorkError("");
    } catch (loadError) {
      if (version !== loadVersion.current) return;
      setWorkError(loadError instanceof Error ? loadError.message : "DevCenter is not responding.");
    } finally {
      if (manual) setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    const onHash = () => {
      setRepoOpen(false);
      setRoute(parseRoute(window.location.hash));
    };
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);

  // Agents edit these files while the page is open, so keep it current.
  useEffect(() => {
    const refresh = () => {
      if (document.visibilityState === "visible") {
        void loadWork();
      }
    };
    refresh();
    const timer = window.setInterval(refresh, refreshMs);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [loadWork]);

  // The full repository scan is slow; run it only when a page needs it.
  const needsScan = view === "dashboard" || view === "repo" || view === "standards";
  useEffect(() => {
    if (needsScan && !data) {
      void loadProjects();
    }
  }, [needsScan, data]);

  const openTicket = useCallback((ref?: TicketRef, filter?: string, projectId?: string, query?: string, replace = false) => {
    const ticket = ref ? `/${encodeURIComponent(ref.project)}/${encodeURIComponent(ref.id)}` : "";
    const params = new URLSearchParams();
    if (filter) params.set("status", filter);
    if (projectId) params.set("project", projectId);
    if (query) params.set("q", query);
    const hash = `#/tickets${ticket}${params.size ? "?" + params : ""}`;
    if (replace) window.history.replaceState(null, "", hash);
    else if (window.location.hash !== hash) window.history.pushState(null, "", hash);
    setRoute(parseRoute(hash));
  }, []);

  function applyWorkTasks(projectId: string, tasks: ProjectTask[], deletion?: Deletion) {
    if (deletion) rememberDeletion(deletion);
    loadVersion.current++;
    setData(undefined);
    setWork((current) =>
      current && {
        ...current,
        projects: current.projects.map((project) => (project.id === projectId ? { ...project, tasks } : project))
      }
    );
  }

  const projects = data?.projects ?? [];

  const rootFolders = useMemo(() => {
    return [...new Set(projects.map(rootFolder))].sort((left, right) =>
      left.localeCompare(right, undefined, { sensitivity: "base" })
    );
  }, [projects]);

  const dashboardProjects = useMemo(() => {
    const folderFiltered =
      hiddenRootFolders.length > 0 ? projects.filter((project) => !hiddenRootFolders.includes(rootFolder(project))) : projects;

    if (activeFilters.length === 0) {
      return folderFiltered;
    }

    return folderFiltered.filter((project) => activeFilters.every((filter) => projectMatchesDashboardFilter(project, filter)));
  }, [projects, activeFilters, hiddenRootFolders]);

  const selectedProject: ProjectSummary | undefined = useMemo(
    () => projects.find((project) => project.id === selectedId),
    [projects, selectedId]
  );

  function handleFiltersChange(next: string[]) {
    const nextFilters = next as DashboardFilterKey[];
    const added = nextFilters.find((filter) => !activeFilters.includes(filter));

    // Dirty/clean are mutually exclusive; selecting one drops the other.
    let reconciled = nextFilters;
    if (added === "dirty") {
      reconciled = nextFilters.filter((filter) => filter !== "clean");
    } else if (added === "clean") {
      reconciled = nextFilters.filter((filter) => filter !== "dirty");
    }

    if (added === "optionalMetadataIssues") {
      setShowOptionalMetadataIssues(true);
    }

    setActiveFilters(reconciled);
  }

  function openProject(project: ProjectSummary) {
    setSelectedId(project.id);
    setView("repo");
  }

  /** Patch one project's tasks in place after an edit — no full rescan needed. */
  function applyTaskUpdate(projectId: string, tasks: ProjectTask[], deletion?: Deletion) {
    if (deletion) rememberDeletion(deletion);
    void loadWork();
    setData((current) => {
      if (!current) {
        return current;
      }

      return {
        ...current,
        projects: current.projects.map((project) =>
          project.id === projectId ? { ...project, tasks, taskCounts: countTaskStatuses(tasks) } : project
        )
      };
    });
  }

  return (
    <TopNavShell
      logo="DevCenter"
      nav={navItems.map((item) => ({ key: item.key, label: item.label, active: view === item.key }))}
      onNavigate={(item) => setView(item.key as ViewKey)}
      actions={
        <>
          {needsScan ? (
            <span className="dc-updated">{loading ? "Scanning repos…" : `Scanned ${formatRelative(data?.generatedAt).toLowerCase()}`}</span>
          ) : work && <time className="dc-updated" dateTime={work.generatedAt}>
            Updated {new Date(work.generatedAt).toLocaleTimeString()}
          </time>}
          <Button variant="ghost" size="sm" onClick={() => setView("standards")}>
            Standards
          </Button>
          {loading || refreshing ? (
            <Spinner size="sm" label={refreshing ? "Refreshing board" : "Rescanning repositories"} />
          ) : (
            <IconButton icon="arrow-path" label="Refresh" onClick={() => void (needsScan ? loadProjects() : loadWork(true))} />
          )}
        </>
      }
    >
      {deletions.map((deletion) => <DeleteNotice key={deletion.undoId} deletion={deletion}
        dismiss={() => setDeletions((items) => items.filter((item) => item.undoId !== deletion.undoId))}
        restored={() => { void loadWork(); setData(undefined); }} />)}
      {workError ? (
        <Alert tone="danger" title="Not up to date" style={{ marginBottom: "var(--space-4)" }}>
          {workError} What you see below may be old. Retrying every 20 seconds.
        </Alert>
      ) : null}
      {!needsScan && work?.warnings.length ? (
        <Alert tone="warning" style={{ marginBottom: "var(--space-4)" }}>
          {work.warnings.join(" ")}
        </Alert>
      ) : null}

      {data?.warnings.length ? (
        <Alert tone="warning" style={{ marginBottom: "var(--space-4)" }}>
          {data.warnings.join(" ")}
        </Alert>
      ) : null}

      {error ? (
        <Alert tone="danger" title="Projects Could Not Be Loaded" style={{ marginBottom: "var(--space-4)" }}>
          {error}
        </Alert>
      ) : null}

      {view === "dashboard" ? (
        <DashboardView
          projects={dashboardProjects}
          scanRoot={data?.scanRoot}
          generatedAt={data?.generatedAt}
          showOptionalMetadataIssues={showOptionalMetadataIssues}
          onShowOptionalMetadataIssuesChange={setShowOptionalMetadataIssues}
          activeFilters={activeFilters}
          onFiltersChange={handleFiltersChange}
          rootFolders={rootFolders}
          hiddenRootFolders={hiddenRootFolders}
          onHiddenRootFoldersChange={setHiddenRootFolders}
          onOpenProject={openProject}
        />
      ) : null}
      {view === "repo" ? (
        <RepositoryView
          project={selectedProject}
          onBack={() => setView("dashboard")}
          showOptionalMetadataIssues={showOptionalMetadataIssues}
          onTaskSaved={applyTaskUpdate}
        />
      ) : null}
      {!needsScan && !work && !workError ? <Spinner size="sm" label="Loading tickets" /> : null}
      {work ? (
        <div hidden={view !== "now"}>
        <NowView
          work={work}
          onOpenTicket={openTicket}
          onFilter={(filter) => openTicket(undefined, filter)}
          onQuestions={(questions) => {
            loadVersion.current++;
            setWork((current) => current && { ...current, questions });
          }}
          onThreads={(threads) => {
            loadVersion.current++;
            setWork((current) => current && { ...current, threads });
          }}
        />
        </div>
      ) : null}
      {view === "tickets" && work ? (
        <TicketsView
          projects={work.projects}
          threads={work.threads}
          drafts={drafts}
          projectId={route.projectId}
          query={route.query}
          selected={route.ticket}
          filter={route.filter}
          onSelect={openTicket}
          onSaved={applyWorkTasks}
        />
      ) : null}
      {view === "standards" ? <StandardsView data={data} onBack={() => setView("dashboard")} /> : null}
    </TopNavShell>
  );
}
