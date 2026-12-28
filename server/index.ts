import fs from "node:fs/promises";
import http from "node:http";
import path from "node:path";
import express from "express";
import { createServer as createViteServer } from "vite";
import { loadRuntimeConfig, loadStandards } from "./config";
import { collapseSharedSidecars, discoverProjects, withExtraProjects } from "./discovery";
import { DeleteConflict, TaskConflict, collectProject, createProjectTask, removeForUndo, readProjectDocument, updateProjectTask, type ProjectTaskChanges } from "./devcenter";
import { collectBranchCommits } from "./git";
import { resolveDevCenterHome } from "./home";
import { isAllowedHost, listenHost, viteAllowedHosts } from "./network";
import { answerQuestion, questionFile } from "./questions";
import { collectWork, saveThread } from "./work";
import type { ProjectTask, BranchCommitsResponse, DocumentResponse, ProjectsResponse, TaskCreateResponse, TaskUpdateResponse, ThreadState } from "../src/types";

const isProduction = process.env.NODE_ENV === "production";

function isPathInside(parent: string, child: string): boolean {
  const resolvedParent = path.resolve(parent);
  const resolvedChild = path.resolve(child);
  return resolvedChild === resolvedParent || resolvedChild.startsWith(`${resolvedParent}${path.sep}`);
}

function isServedProject(config: { scanRoot: string; extraProjects: string[] }, projectPath: string): boolean {
  return [config.scanRoot, ...config.extraProjects].some((root) => isPathInside(root, projectPath));
}

function stringList(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string" && Boolean(item.trim())) : [];
}

async function mapWithConcurrency<T, R>(
  items: T[],
  limit: number,
  mapper: (item: T, index: number) => Promise<R>
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let nextIndex = 0;

  async function worker() {
    while (nextIndex < items.length) {
      const currentIndex = nextIndex;
      nextIndex += 1;
      results[currentIndex] = await mapper(items[currentIndex], currentIndex);
    }
  }

  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

async function rootExists(scanRoot: string): Promise<boolean> {
  try {
    const stats = await fs.stat(scanRoot);
    return stats.isDirectory();
  } catch {
    return false;
  }
}

async function createApp() {
  const config = await loadRuntimeConfig();
  const { home } = await resolveDevCenterHome();
  const homeProjects = path.join(home, "projects");
  // Ticket writes may also target a project's own folder in the home repo. Documents
  // and git history may not: from there they would expose the private repo around it.
  const takesTasks = (projectPath: string) =>
    isServedProject(config, projectPath) || path.dirname(path.resolve(projectPath)) === path.resolve(homeProjects);
  const app = express();
  const server = http.createServer(app);
  const findProjects = async () =>
    collapseSharedSidecars(
      await withExtraProjects(
        await discoverProjects(config.scanRoot, config.maxDepth, config.excludeSubdirectories),
        config.extraProjects
      )
    );

  // A web page can point its own domain at 127.0.0.1, so only answer to names we expect.
  app.use((request, response, next) => {
    if (isAllowedHost(request.headers.host, process.env.DEV_CENTER_HOST)) {
      next();
      return;
    }
    response.status(403).json({ error: "Unexpected Host header. Set DEV_CENTER_HOST to serve the board under another name." });
  });
  app.use(express.json());

  app.get("/api/health", (_request, response) => {
    response.json({
      ok: true,
      scanRoot: config.scanRoot,
      maxDepth: config.maxDepth,
      generatedAt: new Date().toISOString()
    });
  });

  app.get("/api/work", async (_request, response, next) => {
    try {
      response.json(await collectWork(home, (await findProjects()).map((project) => project.path)));
    } catch (error) {
      next(error);
    }
  });

  app.post("/api/thread", async (request, response) => {
    const body = (request.body ?? {}) as { id?: unknown; state?: unknown };
    if (typeof body.id !== "string" || typeof body.state !== "string") {
      response.status(400).json({ error: "id and state are required." });
      return;
    }
    try {
      response.json({ threads: await saveThread(home, body.id, { state: body.state as ThreadState }) });
    } catch (error) {
      response.status(400).json({ error: error instanceof Error ? error.message : "Thread could not be updated." });
    }
  });

  app.post("/api/question", async (request, response) => {
    const body = (request.body ?? {}) as { id?: unknown; choice?: unknown; note?: unknown };
    if (typeof body.id !== "string") {
      response.status(400).json({ error: "id is required." });
      return;
    }
    try {
      const answer = typeof body.choice === "string"
        ? { choice: body.choice, note: typeof body.note === "string" ? body.note.trim() : "" }
        : undefined;
      response.json({ questions: await answerQuestion(home, body.id, answer) });
    } catch (error) {
      response.status(400).json({ error: error instanceof Error ? error.message : "The answer could not be saved." });
    }
  });

  app.get("/api/question-file", async (request, response) => {
    const file = await questionFile(home, String(request.query.name ?? ""));
    if (!file || !/\.(png|jpe?g|gif|webp|mp4)$/i.test(file)) {
      response.status(404).json({ error: "No such picture." });
      return;
    }
    response.sendFile(file, { dotfiles: "allow" });
  });

  app.get("/api/projects", async (_request, response, next) => {
    try {
      const warnings: string[] = [];
      const standards = await loadStandards();

      if (!(await rootExists(config.scanRoot))) {
        warnings.push(`Scan root does not exist: ${config.scanRoot}`);
        const payload: ProjectsResponse = {
          scanRoot: config.scanRoot,
          generatedAt: new Date().toISOString(),
          warnings,
          standards,
          projects: []
        };
        response.json(payload);
        return;
      }

      const discoveredProjects = await findProjects();
      const projects = await mapWithConcurrency(discoveredProjects, 4, (project) =>
        collectProject(project.path, config.scanRoot, standards, project.isRepo, project.siblingPaths)
      );

      const payload: ProjectsResponse = {
        scanRoot: config.scanRoot,
        generatedAt: new Date().toISOString(),
        warnings,
        standards,
        projects
      };

      response.json(payload);
    } catch (error) {
      next(error);
    }
  });

  app.get("/api/document", async (request, response, next) => {
    try {
      const projectPath = String(request.query.path ?? "");
      const relativePath = String(request.query.doc ?? "");

      if (!projectPath || !relativePath) {
        response.status(400).json({ error: "path and doc query parameters are required." });
        return;
      }

      if (!isServedProject(config, projectPath)) {
        response.status(403).json({ error: "Project path is outside the configured scan root." });
        return;
      }

      const content = await readProjectDocument(projectPath, relativePath);
      const payload: DocumentResponse = { projectPath, relativePath, content };
      response.json(payload);
    } catch (error) {
      next(error);
    }
  });

  app.post("/api/task", async (request, response, next) => {
    try {
      const body = (request.body ?? {}) as { path?: unknown; taskId?: unknown; changes?: unknown; original?: ProjectTask };
      const projectPath = typeof body.path === "string" ? body.path : "";
      const taskId = typeof body.taskId === "string" ? body.taskId : "";
      const changes = body.changes && typeof body.changes === "object" ? (body.changes as Record<string, unknown>) : {};

      if (!projectPath || !taskId) {
        response.status(400).json({ error: "path and taskId are required." });
        return;
      }

      if (!takesTasks(projectPath)) {
        response.status(403).json({ error: "Project path is outside the configured scan root." });
        return;
      }

      const taskChanges: ProjectTaskChanges = {};
      for (const key of ["title", "status", "priority", "branch", "what", "why", "blocked_on", "flag", "notes"] as const) {
        if (typeof changes[key] === "string") {
          taskChanges[key] = changes[key] as string;
        }
      }
      for (const key of ["done_when", "testing"] as const) {
        if (Array.isArray(changes[key])) {
          taskChanges[key] = stringList(changes[key]);
        }
      }

      try {
        const tasks = await updateProjectTask(projectPath, taskId, taskChanges, body.original);
        const payload: TaskUpdateResponse = { projectPath, taskId, tasks };
        response.json(payload);
      } catch (error) {
        if (error instanceof TaskConflict) {
          response.status(409).json({ error: error.message, current: error.current, fields: error.fields });
          return;
        }
        // Task updates fail on user-correctable input (missing file, unknown
        // id, invalid status), so report them as request errors.
        response.status(400).json({ error: error instanceof Error ? error.message : "Task could not be updated." });
      }
    } catch (error) {
      next(error);
    }
  });

  app.post("/api/tasks", async (request, response, next) => {
    try {
      const body = (request.body ?? {}) as Record<string, unknown>;
      const projectPath = typeof body.path === "string" ? body.path : "";
      if (!projectPath) {
        response.status(400).json({ error: "path is required." });
        return;
      }
      if (!takesTasks(projectPath)) {
        response.status(403).json({ error: "Project path is outside the configured scan root." });
        return;
      }

      const text = (key: string) => (typeof body[key] === "string" ? (body[key] as string) : undefined);
      try {
        const created = await createProjectTask(projectPath, {
          title: text("title") ?? "",
          status: text("status"),
          priority: text("priority"),
          what: text("what"),
          blocked_on: text("blocked_on"),
          why: text("why"),
          done_when: stringList(body.done_when),
          testing: stringList(body.testing),
          notes: text("notes")
        });
        const payload: TaskCreateResponse = { projectPath, taskId: created.id, tasks: created.tasks };
        response.json(payload);
      } catch (error) {
        response.status(400).json({ error: error instanceof Error ? error.message : "Task could not be created." });
      }
    } catch (error) {
      next(error);
    }
  });

  const deletions = new Map<string, () => Promise<ProjectTask[]>>();
  app.post("/api/task/restore", async (request, response) => {
    const id = request.body?.undoId;
    const restore = deletions.get(id);
    if (!restore) {
      response.status(410).json({ error: "This deletion can no longer be undone." });
      return;
    }
    deletions.delete(id); // a second click must not restore it twice
    try {
      response.json({ tasks: await restore() });
    } catch (error) {
      deletions.set(id, restore); // keep the only copy until a retry works
      response.status(error instanceof DeleteConflict ? 409 : 400).json({
        error: error instanceof Error ? error.message : "Could not restore the ticket."
      });
    }
  });

  app.delete("/api/task", async (request, response, next) => {
    try {
      const projectPath = String(request.query.path ?? "");
      const taskId = String(request.query.taskId ?? "");
      if (!projectPath || !taskId) {
        response.status(400).json({ error: "path and taskId query parameters are required." });
        return;
      }
      if (!takesTasks(projectPath)) {
        response.status(403).json({ error: "Project path is outside the configured scan root." });
        return;
      }

      try {
        if (!request.body?.original?.revision) {
          throw new DeleteConflict("Refresh and review the ticket before deleting.");
        }
        const { tasks, restore } = await removeForUndo(projectPath, taskId, request.body.original);
        const undoId = crypto.randomUUID();
        deletions.set(undoId, restore);
        setTimeout(() => deletions.delete(undoId), 10 * 60_000).unref();
        response.json({ projectPath, taskId, tasks, undoId });
      } catch (error) {
        response.status(error instanceof DeleteConflict ? 409 : 400).json({ error: error instanceof Error ? error.message : "Task could not be deleted." });
      }
    } catch (error) {
      next(error);
    }
  });

  app.get("/api/branch-commits", async (request, response, next) => {
    try {
      const projectPath = String(request.query.path ?? "");
      const branch = String(request.query.branch ?? "");

      if (!projectPath || !branch) {
        response.status(400).json({ error: "path and branch query parameters are required." });
        return;
      }

      if (!isServedProject(config, projectPath)) {
        response.status(403).json({ error: "Project path is outside the configured scan root." });
        return;
      }

      const commits = await collectBranchCommits(projectPath, branch);
      if (!commits) {
        response.status(404).json({ error: `Branch "${branch}" was not found in this repository.` });
        return;
      }

      const payload: BranchCommitsResponse = { projectPath, branch, commits };
      response.json(payload);
    } catch (error) {
      next(error);
    }
  });

  if (isProduction) {
    const clientDist = path.resolve(process.cwd(), "dist/client");
    app.use(express.static(clientDist));
    app.use((request, response, next) => {
      if (request.method !== "GET" || request.path.startsWith("/api/")) {
        next();
        return;
      }

      response.sendFile(path.join(clientDist, "index.html"));
    });
  } else {
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        // Hot reload shares the board's port. By default it opens its own on every address.
        hmr: { server },
        allowedHosts: viteAllowedHosts(process.env.DEV_CENTER_HOST)
      },
      appType: "spa"
    });
    app.use(vite.middlewares);
  }

  app.use((error: unknown, _request: express.Request, response: express.Response, _next: express.NextFunction) => {
    const message = error instanceof Error ? error.message : "Unknown server error.";
    response.status(500).json({ error: message });
  });

  return { server, config };
}

const { server, config } = await createApp();

server.listen({ port: config.port, host: listenHost(process.env.DEV_CENTER_HOST) }, () => {
  console.log(`DevCenter running at http://localhost:${config.port}`);
  console.log(`Scanning ${config.scanRoot} with max depth ${config.maxDepth}`);
});
