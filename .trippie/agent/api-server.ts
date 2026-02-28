import express from 'express';
import cors from 'cors';
import fs from 'fs';
import http from 'http';
import net from 'net';
import path from 'path';
import { fileURLToPath } from 'url';
import { spawn } from 'child_process';
import { loadConfig } from './config.js';
import { StateManager } from './state-manager.js';
import { TaskQueue } from './task-queue.js';
import { FeedbackManager } from './feedback-store.js';
import { parseRoadmap } from './roadmap-parser.js';
import { rebuildProjectKnowledge } from './project-knowledge.js';
import { deriveLocalPath } from './repo-manager.js';
import {
  getProjectMode,
  setProjectMode,
  readTemplate,
  saveUserTemplate,
  getUserFilePath,
  importRoadmapFromPath,
  generateGreenfieldRoadmap,
} from './project-mode.js';
import { callLLMForText } from './llm-text.js';
import {
  loadRegistry,
  saveRegistry,
  createProject,
  activateProject,
  removeProject,
  getActiveProject,
  updateProject,
} from './project-registry.js';
import { loadGlobalSettings, saveGlobalSettings } from './global-settings.js';
import { pushToHub, pushStatus, type HubSyncConfig } from './hub-sync.js';
import type {
  AgentConfig,
  LLMProvider,
  RoadmapFeature,
  TaskType,
  TaskPriority,
  ProjectMode,
  TemplateType,
  ProjectEntry,
  GlobalSettings,
} from './types.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// ============ Hub vs Project-Agent Mode ============
// Hub mode:          running from the central Trippie install dir (has projects.json)
// Project-agent mode: running from a project's {dataDir}/agent/ (no projects.json, parent has settings.json)
const IS_HUB = fs.existsSync(path.join(__dirname, 'projects.json'));

// Hub-only endpoint prefixes — served locally by the hub process.
// Anything NOT in this set is proxied to the active project agent.
// Only 'run', 'pause', and 'schedule' require a live agent process.
const HUB_PATHS = new Set([
  // Core hub endpoints
  'health', 'projects', 'active-project', 'global-settings', 'hub-tokens', 'deploy', 'deploy-status',
  // Project data (file ops) — no live agent needed
  'settings', 'repo', 'analyze', 'project-mode', 'setup', 'llm-models',
  // State / tasks / feedback / logs — backed by in-memory singletons set up in loadProjectContext
  'state', 'progress', 'queue', 'tasks', 'feedback', 'logs',
]);

// ============ Initialization ============

// In project-agent mode the port comes from the project's settings.json (agentPort)
let PORT = Number(process.env.TRIPPIE_API_PORT) || (IS_HUB ? 3001 : 3002);

console.log('[API] Loading configuration...');
const config: AgentConfig = loadConfig();

// Project-scoped singletons — re-initialized when the active project changes
let stateManager: StateManager = new StateManager(config.statePath);
let taskQueue: TaskQueue = new TaskQueue(path.join(__dirname, 'task-queue.json'));
let feedbackManager: FeedbackManager = new FeedbackManager(path.join(__dirname, 'feedback.json'));
let roadmapFeatures: RoadmapFeature[] = [];
let activeProject: ProjectEntry | null = null;

/** Returns the data directory of the active project (falls back to agent dir) */
function activeDataDir(): string {
  return activeProject?.dataDir ?? __dirname;
}

/** Build hub-sync config from global settings + active project id */
function hubSyncCfg(): HubSyncConfig {
  const gs = loadGlobalSettings(__dirname);
  return { ...gs.hubSync, projectId: activeProject?.id };
}

/** Dynamically resolved settings.json path for the active project */
function activeSettingsPath(): string {
  return path.join(activeDataDir(), 'settings.json');
}

/** Load (or reload) all project-scoped resources for a given project entry */
function loadProjectContext(project: ProjectEntry): void {
  console.log(`[API] Loading context for project: ${project.name} (${project.id})`);
  stateManager = new StateManager(project.statePath);
  taskQueue = new TaskQueue(path.join(project.dataDir, 'task-queue.json'));
  feedbackManager = new FeedbackManager(path.join(project.dataDir, 'feedback.json'));
  activeProject = project;

  // Sync config with the project's persisted settings so hub-local endpoints
  // (analyze, settings, repo) see the correct projectRoot and repo config.
  try {
    const settingsPath = path.join(project.dataDir, 'settings.json');
    const s = fs.existsSync(settingsPath)
      ? (JSON.parse(fs.readFileSync(settingsPath, 'utf-8')) as Record<string, unknown>)
      : {};
    const repo = s.repo as { url?: string; branch?: string; localPath?: string } | undefined;
    const resolvedRoot = (repo?.localPath && fs.existsSync(repo.localPath))
      ? repo.localPath
      : project.projectRoot;
    config.projectRoot = resolvedRoot;
    config.repo = repo?.url ? { url: repo.url, branch: repo.branch || 'main', localPath: repo.localPath } : undefined;
    config.statePath = project.statePath;
  } catch {
    config.projectRoot = project.projectRoot;
  }

  roadmapFeatures = [];
  try {
    const settingsPathForMode = path.join(project.dataDir, 'settings.json');
    const projectMode = getProjectMode(settingsPathForMode);
    let roadmapPath = config.roadmapPath;
    if (projectMode === 'brownfield') {
      const bfPath = path.join(project.dataDir, 'brownfield-roadmap.md');
      if (fs.existsSync(bfPath)) roadmapPath = bfPath;
    } else {
      const gfPath = path.join(project.dataDir, 'greenfield-generated-roadmap.md');
      if (fs.existsSync(gfPath)) roadmapPath = gfPath;
    }
    roadmapFeatures = parseRoadmap(roadmapPath);
    console.log(
      `[API] Parsed ${roadmapFeatures.length} features from roadmap (${projectMode}: ${roadmapPath})`
    );
  } catch (error) {
    console.error('[API] Failed to parse roadmap:', error);
  }

  stateManager.initializeFromRoadmap(roadmapFeatures);
  const synced = taskQueue.syncStatusesFromState(stateManager);
  if (synced > 0) console.log(`[API] Synced ${synced} task status(es) from state manager`);
}

if (IS_HUB) {
  // ── Hub mode: just load the registry, no project context ──────────────────
  console.log('[HUB] Loading project registry...');
  const registry = loadRegistry(__dirname);
  const count = registry.projects.length;
  activeProject = getActiveProject(__dirname);
  if (activeProject) {
    console.log(
      `[HUB] ${count} project(s) | Active: ${activeProject.name} → :${activeProject.agentPort ?? 3002}`
    );
  } else {
    console.log(`[HUB] ${count} project(s) | No active project`);
  }
} else {
  // ── Project-agent mode: load context for this project ─────────────────────
  // dataDir is the parent of this agent/ directory (the project's .trippie/ folder)
  const dataDir = path.resolve(__dirname, '..');
  try {
    const s = JSON.parse(fs.readFileSync(path.join(dataDir, 'settings.json'), 'utf-8'));
    if (s?.agentPort) PORT = s.agentPort;
  } catch { /* use default PORT */ }

  // Build a synthetic ProjectEntry for this deployment
  const syntheticProject: ProjectEntry = {
    id: 'local',
    name: path.basename(path.resolve(dataDir, '..')), // parent dir name as project name
    description: '',
    projectRoot: path.resolve(dataDir, '..'),
    dataDir,
    statePath: path.join(dataDir, 'agent-state.json'),
    agentPort: PORT,
    createdAt: new Date().toISOString(),
    lastAccessedAt: new Date().toISOString(),
  };
  loadProjectContext(syntheticProject);
}

// ============ Helpers ============

/** Quick TCP probe — resolves true if something is listening on the port within 300 ms */
function isPortOpen(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = new net.Socket();
    const done = (result: boolean) => { socket.destroy(); resolve(result); };
    socket.setTimeout(300);
    socket.once('connect', () => done(true));
    socket.once('error', () => done(false));
    socket.once('timeout', () => done(false));
    socket.connect(port, '127.0.0.1');
  });
}

// ============ Express App Setup ============

const app = express();

app.use(cors());
app.use(express.json());

// Serve dashboard static files
const dashboardPath = path.join(__dirname, 'dashboard');
app.use(express.static(dashboardPath));

// ============ Hub Proxy Middleware ============
// In hub mode: intercept non-hub requests and forward them to the active project's agent.
// In project-agent mode: pass through to the handlers below.
if (IS_HUB) {
  app.use('/api/trippie', (req, res, next) => {
    const firstSeg = req.path.split('/').filter(Boolean)[0] ?? '';
    if (!firstSeg || HUB_PATHS.has(firstSeg)) return next(); // serve locally

    const port = activeProject?.agentPort;
    if (!port) {
      return res.status(503).json({
        error: 'No active project',
        hint: 'Select a project from the dashboard',
      });
    }

    // Build full path + query string
    const targetPath = '/api/trippie' + req.path + (req.url.includes('?') ? req.url.slice(req.url.indexOf('?')) : '');
    const options: http.RequestOptions = {
      hostname: 'localhost',
      port,
      path: targetPath,
      method: req.method,
      headers: { ...req.headers, host: `localhost:${port}` },
    };

    const pr = http.request(options, (proxyRes) => {
      res.writeHead(proxyRes.statusCode ?? 502, proxyRes.headers);
      proxyRes.pipe(res, { end: true });
    });

    pr.on('error', (err: NodeJS.ErrnoException) => {
      if (res.headersSent) return;
      const refused = err.code === 'ECONNREFUSED';
      res.status(503).json({
        error: refused ? `Project agent not running on :${port}` : `Proxy error: ${err.message}`,
        hint: refused ? `cd "${activeProject?.dataDir}/agent" && npm run api` : undefined,
      });
    });
    req.pipe(pr, { end: true });
  });
}

// ============ Agent State Endpoints ============

/** GET /api/trippie/state — Returns the current agent state */
app.get('/api/trippie/state', (_req, res) => {
  try {
    const state = stateManager.getState();
    res.json(state);
  } catch (error) {
    console.error('[API] Error reading state:', error);
    res.status(500).json({ error: 'Failed to read agent state' });
  }
});

/** GET /api/trippie/progress — Returns a progress summary with counts */
app.get('/api/trippie/progress', (_req, res) => {
  try {
    const summary = stateManager.getProgressSummary();
    res.json(summary);
  } catch (error) {
    console.error('[API] Error getting progress:', error);
    res.status(500).json({ error: 'Failed to get progress summary' });
  }
});

/** GET /api/trippie/health — Health check */
app.get('/api/trippie/health', (_req, res) => {
  res.json({
    status: 'ok',
    timestamp: new Date().toISOString(),
    version: '1.0.0',
  });
});

// ============ Task Queue Endpoints ============

/** GET /api/trippie/queue — Returns the full task queue */
app.get('/api/trippie/queue', (_req, res) => {
  try {
    const tasks = taskQueue.listTasks();
    res.json(tasks);
  } catch (error) {
    console.error('[API] Error reading queue:', error);
    res.status(500).json({ error: 'Failed to read task queue' });
  }
});

/** POST /api/trippie/tasks — Add a new task to the queue */
app.post('/api/trippie/tasks', (req, res) => {
  try {
    const { title, type, priority, description } = req.body;

    if (!title || !type || !priority || !description) {
      return res.status(400).json({
        error: 'Missing required fields: title, type, priority, description',
      });
    }

    if (!['feature', 'bug', 'improvement'].includes(type)) {
      return res.status(400).json({
        error: 'Invalid type. Must be: feature, bug, or improvement',
      });
    }

    if (![1, 2, 3, 4, 5].includes(priority)) {
      return res.status(400).json({
        error: 'Invalid priority. Must be 1-5 (1=Critical, 5=Backlog)',
      });
    }

    const task = taskQueue.addTask(title, type as TaskType, priority as TaskPriority, description);
    res.status(201).json(task);
  } catch (error) {
    console.error('[API] Error adding task:', error);
    res.status(500).json({ error: 'Failed to add task' });
  }
});

/** PATCH /api/trippie/tasks/:id/priority — Update task priority */
app.patch('/api/trippie/tasks/:id/priority', (req, res) => {
  try {
    const { id } = req.params;
    const { priority } = req.body;

    if (!priority || ![1, 2, 3, 4, 5].includes(priority)) {
      return res.status(400).json({
        error: 'Invalid priority. Must be 1-5 (1=Critical, 5=Backlog)',
      });
    }

    const success = taskQueue.reprioritize(id, priority as TaskPriority);
    if (!success) {
      return res.status(404).json({ error: 'Task not found' });
    }

    res.json({ success: true, id, priority });
  } catch (error) {
    console.error('[API] Error updating priority:', error);
    res.status(500).json({ error: 'Failed to update priority' });
  }
});

/** POST /api/trippie/tasks/:id/pause — Pause a task with a reason */
app.post('/api/trippie/tasks/:id/pause', (req, res) => {
  try {
    const { id } = req.params;
    const { reason } = req.body;

    const success = taskQueue.pauseTask(id, reason || 'Paused by user');
    if (!success) {
      return res.status(404).json({ error: 'Task not found' });
    }

    res.json({ success: true, id });
  } catch (error) {
    console.error('[API] Error pausing task:', error);
    res.status(500).json({ error: 'Failed to pause task' });
  }
});

/** POST /api/trippie/tasks/:id/resume — Resume a paused task */
app.post('/api/trippie/tasks/:id/resume', (req, res) => {
  try {
    const { id } = req.params;

    const success = taskQueue.resumeTask(id);
    if (!success) {
      return res.status(404).json({ error: 'Task not found or not paused' });
    }

    res.json({ success: true, id });
  } catch (error) {
    console.error('[API] Error resuming task:', error);
    res.status(500).json({ error: 'Failed to resume task' });
  }
});

/** DELETE /api/trippie/tasks/:id — Remove a task from the queue */
app.delete('/api/trippie/tasks/:id', (req, res) => {
  try {
    const { id } = req.params;

    const success = taskQueue.removeTask(id);
    if (!success) {
      return res.status(404).json({ error: 'Task not found' });
    }

    res.json({ success: true, id });
  } catch (error) {
    console.error('[API] Error removing task:', error);
    res.status(500).json({ error: 'Failed to remove task' });
  }
});

/** POST /api/trippie/tasks/sync — Sync task queue from roadmap */
app.post('/api/trippie/tasks/sync', (_req, res) => {
  try {
    const added = taskQueue.syncFromRoadmap(roadmapFeatures);
    res.json({ success: true, added, total: roadmapFeatures.length });
  } catch (error) {
    console.error('[API] Error syncing tasks:', error);
    res.status(500).json({ error: 'Failed to sync tasks from roadmap' });
  }
});

// ============ Feedback Endpoints ============

/** GET /api/trippie/feedback — Get all feedback entries */
app.get('/api/trippie/feedback', (_req, res) => {
  try {
    const entries = feedbackManager.getAllEntries();
    const lastSession = feedbackManager.getLastSessionAt();
    res.json({ entries, lastSessionAt: lastSession });
  } catch (error) {
    console.error('[API] Error reading feedback:', error);
    res.status(500).json({ error: 'Failed to read feedback' });
  }
});

/** POST /api/trippie/feedback — Add new feedback entry */
app.post('/api/trippie/feedback', (req, res) => {
  try {
    const { text, category, featureId } = req.body;

    if (!text) {
      return res.status(400).json({ error: 'Feedback text is required' });
    }

    const validCategories = ['general', 'feature-specific', 'code-quality', 'approach'];
    const safeCategory = validCategories.includes(category) ? category : 'general';

    const entry = feedbackManager.addFeedback(text, safeCategory, featureId || null);
    res.status(201).json(entry);
  } catch (error) {
    console.error('[API] Error adding feedback:', error);
    res.status(500).json({ error: 'Failed to add feedback' });
  }
});

/** GET /api/trippie/feedback/:featureId — Get feedback for a specific feature */
app.get('/api/trippie/feedback/:featureId', (req, res) => {
  try {
    const { featureId } = req.params;
    const entries = feedbackManager.getFeedbackForFeature(featureId);
    res.json(entries);
  } catch (error) {
    console.error('[API] Error reading feature feedback:', error);
    res.status(500).json({ error: 'Failed to read feature feedback' });
  }
});

// ============ Project Registry Endpoints ============

/** GET /api/trippie/projects — List all registered projects (augmented with stats + repo + agent status) */
app.get('/api/trippie/projects', async (_req, res) => {
  try {
    const registry = loadRegistry(__dirname);
    const projects = await Promise.all(registry.projects.map(async (p) => {
      let stats = { total: 0, completed: 0 };
      let repoUrl = '';
      // Read stats from task-queue.json (source of truth — agent-state can have stale entries)
      try {
        const queuePath = path.join(p.dataDir, 'task-queue.json');
        if (fs.existsSync(queuePath)) {
          const tq = JSON.parse(fs.readFileSync(queuePath, 'utf-8'));
          const queue: Array<{ status: string }> = tq.queue || [];
          if (queue.length > 0) {
            stats = {
              total: queue.length,
              completed: queue.filter((t) => t.status === 'completed').length,
            };
          } else if (fs.existsSync(p.statePath)) {
            // Fallback to agent-state if queue is empty (task sync not yet run)
            const agentState = JSON.parse(fs.readFileSync(p.statePath, 'utf-8'));
            const features: Array<{ status: string }> = agentState.features || [];
            stats = {
              total: features.length,
              completed: features.filter((f) => f.status === 'completed').length,
            };
          }
        } else if (fs.existsSync(p.statePath)) {
          // Fallback: no queue file yet
          const agentState = JSON.parse(fs.readFileSync(p.statePath, 'utf-8'));
          const features: Array<{ status: string }> = agentState.features || [];
          stats = {
            total: features.length,
            completed: features.filter((f) => f.status === 'completed').length,
          };
        }
      } catch {
        /* ignore */
      }
      // Read repo URL from project's settings.json
      try {
        const settingsPath = path.join(p.dataDir, 'settings.json');
        if (fs.existsSync(settingsPath)) {
          const s = JSON.parse(fs.readFileSync(settingsPath, 'utf-8'));
          repoUrl = s?.repo?.url || '';
        }
      } catch {
        /* ignore */
      }
      // Check whether the project's agent process is listening
      const agentRunning = p.agentPort ? await isPortOpen(p.agentPort) : false;
      return { ...p, stats, repoUrl, agentRunning };
    }));
    res.json({ projects, activeProjectId: registry.activeProjectId });
  } catch (error) {
    console.error('[API] Error reading project registry:', error);
    res.status(500).json({ error: 'Failed to read project registry' });
  }
});

/** POST /api/trippie/projects — Create a new project and activate it */
app.post('/api/trippie/projects', (req, res) => {
  try {
    const { name, description, projectRoot, dataDir, repoUrl, repoBranch } = req.body as {
      name?: string;
      description?: string;
      projectRoot?: string;
      dataDir?: string;
      repoUrl?: string;
      repoBranch?: string;
    };
    if (!name?.trim()) return res.status(400).json({ error: 'name is required' });
    if (!projectRoot?.trim()) return res.status(400).json({ error: 'projectRoot is required' });

    const entry = createProject(
      {
        name: name.trim(),
        description,
        projectRoot: projectRoot.trim(),
        dataDir,
        repoUrl,
        repoBranch,
      },
      __dirname
    );
    loadProjectContext(entry);
    console.log(`[API] Created and activated project: ${entry.name} (${entry.id})`);
    res.status(201).json({ success: true, project: entry });
  } catch (error) {
    console.error('[API] Error creating project:', error);
    res.status(500).json({ error: 'Failed to create project', details: String(error) });
  }
});

/** POST /api/trippie/projects/:id/activate — Switch to a different project */
app.post('/api/trippie/projects/:id/activate', (req, res) => {
  try {
    const { id } = req.params;
    const entry = activateProject(id, __dirname);
    loadProjectContext(entry);
    console.log(`[API] Activated project: ${entry.name} (${entry.id})`);
    res.json({ success: true, project: entry });
  } catch (error) {
    console.error('[API] Error activating project:', error);
    res.status(500).json({ error: 'Failed to activate project', details: String(error) });
  }
});

/** PATCH /api/trippie/projects/:id — Update project name/description/paused */
app.patch('/api/trippie/projects/:id', (req, res) => {
  try {
    const { id } = req.params;
    const { name, description, projectRoot, paused } = req.body as {
      name?: string;
      description?: string;
      projectRoot?: string;
      paused?: boolean;
    };
    const entry = updateProject(id, { name, description, projectRoot, paused }, __dirname);
    if (!entry) return res.status(404).json({ error: 'Project not found' });
    res.json({ success: true, project: entry });
  } catch (error) {
    console.error('[API] Error updating project:', error);
    res.status(500).json({ error: 'Failed to update project', details: String(error) });
  }
});

/** DELETE /api/trippie/projects/:id — Remove a project from the registry */
app.delete('/api/trippie/projects/:id', (req, res) => {
  try {
    const { id } = req.params;
    const removed = removeProject(id, __dirname);
    if (!removed) {
      return res.status(400).json({
        error: 'Cannot remove the active project. Activate another project first.',
      });
    }
    res.json({ success: true });
  } catch (error) {
    console.error('[API] Error removing project:', error);
    res.status(500).json({ error: 'Failed to remove project', details: String(error) });
  }
});

/** GET /api/trippie/active-project — Returns current active project entry */
app.get('/api/trippie/active-project', (_req, res) => {
  res.json(activeProject ?? null);
});

// ============ Deployment Endpoints ============

/** GET /api/trippie/deploy-status — Check whether the agent is deployed inside the project */
app.get('/api/trippie/deploy-status', (_req, res) => {
  if (!activeProject) return res.json({ deployed: false, deployPath: null, repoConfigured: false });
  const deployPath = path.join(activeProject.dataDir, 'agent');
  const deployed = fs.existsSync(path.join(deployPath, 'package.json'));
  let repoConfigured = false;
  try {
    const settingsPath = path.join(activeProject.dataDir, 'settings.json');
    if (fs.existsSync(settingsPath)) {
      const s = JSON.parse(fs.readFileSync(settingsPath, 'utf-8'));
      repoConfigured = !!s?.repo?.url;
    }
  } catch {
    /* ignore */
  }
  res.json({ deployed, deployPath, repoConfigured });
});

/** POST /api/trippie/deploy — Copy agent source into {projectRoot}/.trippie/agent/ */
app.post('/api/trippie/deploy', (_req, res) => {
  if (!activeProject) return res.status(400).json({ error: 'No active project' });
  const deployPath = path.join(activeProject.dataDir, 'agent');
  const SKIP = new Set([
    'node_modules',
    '.git',
    'dist',
    'agent-state.json',
    'task-queue.json',
    'feedback.json',
    'projects.json',
    'global-settings.json',
    'settings.json',
    'brownfield-analysis.json',
    '.env',
  ]);
  function copyDir(src: string, dest: string): void {
    fs.mkdirSync(dest, { recursive: true });
    for (const entry of fs.readdirSync(src)) {
      if (SKIP.has(entry) || entry.endsWith('.log') || entry.endsWith('.tmp')) continue;
      const srcPath = path.join(src, entry);
      const destPath = path.join(dest, entry);
      if (fs.statSync(srcPath).isDirectory()) {
        copyDir(srcPath, destPath);
      } else {
        fs.copyFileSync(srcPath, destPath);
      }
    }
  }
  try {
    copyDir(__dirname, deployPath);
    console.log(`[API] Agent deployed to: ${deployPath}`);
    res.json({ success: true, deployPath });
  } catch (error) {
    console.error('[API] Deploy failed:', error);
    res.status(500).json({ error: 'Deploy failed', details: String(error) });
  }
});

/** GET /api/trippie/global-settings — Returns global LLM/email/git settings */
app.get('/api/trippie/global-settings', (_req, res) => {
  try {
    const settings = loadGlobalSettings(__dirname);
    // Mask API key
    res.json({
      ...settings,
      llm: { ...settings.llm, apiKey: settings.llm.apiKey ? '***' : '' },
    });
  } catch (error) {
    console.error('[API] Error reading global settings:', error);
    res.status(500).json({ error: 'Failed to read global settings' });
  }
});

/** PUT /api/trippie/global-settings — Save global settings */
app.put('/api/trippie/global-settings', (req, res) => {
  try {
    const existing = loadGlobalSettings(__dirname);
    const { llm, email, git, hubSync } = req.body as Partial<GlobalSettings>;
    const updated: GlobalSettings = {
      llm: { ...existing.llm, ...(llm ?? {}) },
      email: { ...existing.email, ...(email ?? {}) },
      git: { ...existing.git, ...(git ?? {}) },
      hubSync: { ...existing.hubSync, ...(hubSync ?? {}) },
    };
    saveGlobalSettings(updated, __dirname);
    console.log('[API] Global settings saved');
    res.json({ success: true });
  } catch (error) {
    console.error('[API] Error saving global settings:', error);
    res.status(500).json({ error: 'Failed to save global settings', details: String(error) });
  }
});

// ============ Hub Token Management ============

interface HubTokenEntry {
  id: string;
  token: string;
  label: string;
  createdAt: string;
}
interface HubTokensFile {
  version: number;
  tokens: HubTokenEntry[];
}

function loadHubTokens(): HubTokensFile {
  const p = path.join(__dirname, 'hub-tokens.json');
  if (fs.existsSync(p)) {
    try { return JSON.parse(fs.readFileSync(p, 'utf-8')); } catch {}
  }
  return { version: 1, tokens: [] };
}

function saveHubTokens(data: HubTokensFile): void {
  const p = path.join(__dirname, 'hub-tokens.json');
  const tmp = p + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf-8');
  fs.renameSync(tmp, p);
}

/** POST /api/trippie/hub-tokens/generate — Generate a new agent API token */
app.post('/api/trippie/hub-tokens/generate', async (_req, res) => {
  try {
    const { randomBytes } = await import('crypto');
    const token = 'trippie_' + randomBytes(24).toString('hex');
    const id = 'tok_' + randomBytes(8).toString('hex');
    const entry: HubTokenEntry = { id, token, label: 'Agent', createdAt: new Date().toISOString() };
    const data = loadHubTokens();
    data.tokens.push(entry);
    saveHubTokens(data);
    console.log('[API] Hub token generated:', id);
    res.json({ id, token });
  } catch (error) {
    console.error('[API] Error generating hub token:', error);
    res.status(500).json({ error: 'Failed to generate token', details: String(error) });
  }
});

/** GET /api/trippie/hub-tokens — List all generated tokens (masked) */
app.get('/api/trippie/hub-tokens', (_req, res) => {
  try {
    const data = loadHubTokens();
    res.json({
      tokens: data.tokens.map(t => ({
        id: t.id,
        label: t.label,
        createdAt: t.createdAt,
        preview: t.token.slice(0, 14) + '…',
      })),
    });
  } catch (error) {
    res.status(500).json({ error: 'Failed to list tokens', details: String(error) });
  }
});

/** DELETE /api/trippie/hub-tokens/:id — Revoke a token */
app.delete('/api/trippie/hub-tokens/:id', (req, res) => {
  try {
    const data = loadHubTokens();
    data.tokens = data.tokens.filter(t => t.id !== req.params.id);
    saveHubTokens(data);
    res.json({ success: true });
  } catch (error) {
    res.status(500).json({ error: 'Failed to revoke token', details: String(error) });
  }
});

// ============ Settings Endpoints ============

/** GET /api/trippie/settings — Returns current persisted settings */
app.get('/api/trippie/settings', (_req, res) => {
  try {
    let settings = {};
    if (fs.existsSync(activeSettingsPath())) {
      settings = JSON.parse(fs.readFileSync(activeSettingsPath(), 'utf-8'));
    }
    // Merge with current config to show effective values
    const effective = {
      llm: {
        provider: config.llm.provider,
        model: config.llm.model,
        apiKey: config.llm.apiKey ? '***' : '',
        maxTurns: config.llm.maxTurns,
      },
      email: {
        recipientEmail: config.email.recipientEmail,
      },
      repo: config.repo
        ? { url: config.repo.url, branch: config.repo.branch, localPath: config.repo.localPath }
        : null,
    };
    res.json({ settings, effective });
  } catch (error) {
    console.error('[API] Error reading settings:', error);
    res.status(500).json({ error: 'Failed to read settings' });
  }
});

/** PUT /api/trippie/settings — Save settings (persisted to settings.json).
 *  Pass `llm: null` or `email: null` to clear a project-specific override
 *  and revert that section to the global default. */
app.put('/api/trippie/settings', (req, res) => {
  try {
    const { llm, email } = req.body;

    // Load existing settings (to merge/preserve unset fields)
    let existing: Record<string, unknown> = {};
    if (fs.existsSync(activeSettingsPath())) {
      existing = JSON.parse(fs.readFileSync(activeSettingsPath(), 'utf-8'));
    }

    // Validate provider if provided (non-null)
    const validProviders = ['claude-code', 'openai-codex', 'gemini-cli', 'aider', 'custom'];
    if (llm && llm?.provider && !validProviders.includes(llm.provider)) {
      return res
        .status(400)
        .json({ error: `Invalid provider. Must be one of: ${validProviders.join(', ')}` });
    }

    // Validate maxTurns if provided (non-null)
    if (
      llm &&
      llm?.maxTurns !== undefined &&
      (isNaN(llm.maxTurns) || llm.maxTurns < 1 || llm.maxTurns > 200)
    ) {
      return res.status(400).json({ error: 'maxTurns must be between 1 and 200' });
    }

    const updated: Record<string, unknown> = { ...existing };

    // llm === null  → clear project override, revert to global
    // llm === object → merge into project settings
    // llm === undefined → leave unchanged
    if (llm !== undefined) {
      if (llm === null) {
        delete updated.llm;
        const globalSettings = loadGlobalSettings(__dirname);
        config.llm.provider = globalSettings.llm.provider;
        config.llm.model = globalSettings.llm.model;
        config.llm.apiKey = globalSettings.llm.apiKey;
        config.llm.maxTurns = globalSettings.llm.maxTurns;
        config.llm.maxRetries = globalSettings.llm.maxRetries;
        config.llm.rateLimitSleepMs = globalSettings.llm.rateLimitSleepMs;
      } else {
        updated.llm = { ...((existing.llm as object) || {}), ...llm };
        if (llm.provider) config.llm.provider = llm.provider as LLMProvider;
        if (llm.model !== undefined) config.llm.model = llm.model as string;
        if (llm.apiKey) config.llm.apiKey = llm.apiKey as string;
        if (llm.maxTurns !== undefined) config.llm.maxTurns = Number(llm.maxTurns);
      }
    }

    // email === null  → clear project override, revert to global
    if (email !== undefined) {
      if (email === null) {
        delete updated.email;
        const globalSettings = loadGlobalSettings(__dirname);
        config.email.recipientEmail = globalSettings.email.recipientEmail;
      } else {
        updated.email = { ...((existing.email as object) || {}), ...email };
        if (email?.recipientEmail !== undefined) {
          config.email.recipientEmail = email.recipientEmail as string;
        }
      }
    }

    // Atomic write: tmp → rename
    const tmpPath = activeSettingsPath() + '.tmp';
    fs.writeFileSync(tmpPath, JSON.stringify(updated, null, 2), 'utf-8');
    fs.renameSync(tmpPath, activeSettingsPath());

    console.log('[API] Settings saved');
    pushToHub('settings', { settings: updated }, hubSyncCfg());
    res.json({ success: true, settings: updated });
  } catch (error) {
    console.error('[API] Error saving settings:', error);
    res.status(500).json({ error: 'Failed to save settings' });
  }
});

// ============ LLM Models Endpoint ============

/**
 * GET /api/trippie/llm-models?provider=xxx&apiKey=xxx
 * Fetches available models from the provider's API.
 * For Claude the list is static (no public models endpoint).
 */
app.get('/api/trippie/llm-models', async (req, res) => {
  const provider = (req.query.provider as string) || config.llm.provider;
  const apiKey = (req.query.apiKey as string) || config.llm.apiKey;

  try {
    type ModelEntry = { id: string; label: string };
    let models: ModelEntry[] = [];

    if (provider === 'gemini-cli') {
      if (!apiKey) {
        return res.status(400).json({ error: 'API key required to list Gemini models' });
      }
      const url = `https://generativelanguage.googleapis.com/v1beta/models?pageSize=50`;
      const r = await fetch(url, { headers: { 'x-goog-api-key': apiKey } });
      if (!r.ok) {
        const text = await r.text();
        return res
          .status(r.status)
          .json({ error: `Gemini API error ${r.status}: ${text.slice(0, 200)}` });
      }
      const data = (await r.json()) as {
        models?: Array<{
          name: string;
          displayName?: string;
          supportedGenerationMethods?: string[];
        }>;
      };
      models = (data.models || [])
        .filter((m) => m.supportedGenerationMethods?.includes('generateContent'))
        .map((m) => ({
          id: m.name.replace(/^models\//, ''),
          label: m.displayName || m.name.replace(/^models\//, ''),
        }));
    } else if (provider === 'openai-codex') {
      if (!apiKey) {
        return res.status(400).json({ error: 'API key required to list OpenAI models' });
      }
      const r = await fetch('https://api.openai.com/v1/models', {
        headers: { Authorization: `Bearer ${apiKey}` },
      });
      if (!r.ok) {
        const text = await r.text();
        return res
          .status(r.status)
          .json({ error: `OpenAI API error ${r.status}: ${text.slice(0, 200)}` });
      }
      const data = (await r.json()) as { data?: Array<{ id: string; created: number }> };
      models = (data.data || [])
        .filter((m) => /^(gpt-|o[0-9])/.test(m.id))
        .sort((a, b) => b.created - a.created)
        .slice(0, 25)
        .map((m) => ({ id: m.id, label: m.id }));
    } else {
      // Claude / aider / custom — return the static built-in list
      const staticModels: Record<string, ModelEntry[]> = {
        'claude-code': [
          { id: 'claude-opus-4-6', label: 'Claude Opus 4.6 — most capable' },
          { id: 'claude-sonnet-4-6', label: 'Claude Sonnet 4.6 — recommended' },
          { id: 'claude-haiku-4-5-20251001', label: 'Claude Haiku 4.5 — fastest' },
        ],
        aider: [],
        custom: [],
      };
      models = staticModels[provider] || [];
    }

    res.json({ models });
  } catch (error) {
    console.error('[API] Error fetching LLM models:', error);
    res.status(500).json({ error: String(error) });
  }
});

// ============ Repo Endpoints ============

/** GET /api/trippie/repo — Returns the current repo config (from settings.json) */
app.get('/api/trippie/repo', (_req, res) => {
  try {
    let settings: Record<string, unknown> = {};
    if (fs.existsSync(activeSettingsPath())) {
      settings = JSON.parse(fs.readFileSync(activeSettingsPath(), 'utf-8'));
    }
    const repo = (settings.repo as Record<string, string> | undefined) || null;
    res.json({
      configured: !!repo?.url,
      url: repo?.url || '',
      branch: repo?.branch || 'main',
      localPath: repo?.localPath || '',
    });
  } catch (error) {
    console.error('[API] Error reading repo config:', error);
    res.status(500).json({ error: 'Failed to read repo config' });
  }
});

/** PUT /api/trippie/repo — Save repo URL and branch to settings.json */
app.put('/api/trippie/repo', (req, res) => {
  try {
    const { url, branch } = req.body as { url?: string; branch?: string };

    let existing: Record<string, unknown> = {};
    if (fs.existsSync(activeSettingsPath())) {
      existing = JSON.parse(fs.readFileSync(activeSettingsPath(), 'utf-8'));
    }

    // Derive local path from URL so orchestrator knows where to clone
    const repoEntry = url
      ? {
          url: url.trim(),
          branch: (branch || 'main').trim(),
          localPath: deriveLocalPath(url.trim(), activeDataDir()),
        }
      : null;

    const updated = {
      ...existing,
      ...(repoEntry ? { repo: repoEntry } : { repo: null }),
    };

    const tmpPath = activeSettingsPath() + '.tmp';
    fs.writeFileSync(tmpPath, JSON.stringify(updated, null, 2), 'utf-8');
    fs.renameSync(tmpPath, activeSettingsPath());

    console.log(`[API] Repo config saved: ${url || '(cleared)'}`);
    res.json({ success: true, repo: repoEntry });
  } catch (error) {
    console.error('[API] Error saving repo config:', error);
    res.status(500).json({ error: 'Failed to save repo config' });
  }
});

/** POST /api/trippie/analyze — Force a full project re-analysis */
app.post('/api/trippie/analyze', (_req, res) => {
  try {
    const knowledgePath = path.join(activeDataDir(), 'project-knowledge.json');
    console.log('[API] Forcing project re-analysis...');
    const knowledge = rebuildProjectKnowledge(config.projectRoot, knowledgePath, config.repo?.url);
    console.log('[API] Re-analysis complete');
    pushToHub('analysis', {
      techStack: knowledge.techStack,
      architecture: knowledge.architecture,
      deployment: knowledge.deployment,
      generatedAt: knowledge.generatedAt,
    }, hubSyncCfg());
    res.json({
      success: true,
      generatedAt: knowledge.generatedAt,
      techStack: {
        language: knowledge.techStack.language,
        framework: knowledge.techStack.framework,
      },
      architecture: {
        projectType: knowledge.architecture.projectType,
        patterns: knowledge.architecture.patterns,
      },
      pipelines: knowledge.deployment.pipelines.length,
      database: knowledge.deployment.database,
      dbTables: Object.keys(knowledge.deployment.dbTables).length,
    });
  } catch (error) {
    console.error('[API] Re-analysis failed:', error);
    res.status(500).json({ error: 'Re-analysis failed', details: String(error) });
  }
});

// ============ Project Setup Endpoints ============

/** GET /api/trippie/project-mode — Returns the current project mode */
app.get('/api/trippie/project-mode', (_req, res) => {
  try {
    const mode = getProjectMode(activeSettingsPath());
    res.json({ mode });
  } catch (error) {
    console.error('[API] Error reading project mode:', error);
    res.status(500).json({ error: 'Failed to read project mode' });
  }
});

/** PUT /api/trippie/project-mode — Save project mode to settings.json */
app.put('/api/trippie/project-mode', (req, res) => {
  try {
    const { mode } = req.body as { mode?: string };
    if (mode !== 'brownfield' && mode !== 'greenfield') {
      return res.status(400).json({ error: 'Invalid mode. Must be "brownfield" or "greenfield"' });
    }
    setProjectMode(activeSettingsPath(), mode as ProjectMode);
    console.log(`[API] Project mode set to: ${mode}`);
    res.json({ success: true, mode });
  } catch (error) {
    console.error('[API] Error saving project mode:', error);
    res.status(500).json({ error: 'Failed to save project mode' });
  }
});

/** GET /api/trippie/setup/template/:type — Returns a template file content */
app.get('/api/trippie/setup/template/:type', (req, res) => {
  try {
    const { type } = req.params;
    const validTypes: TemplateType[] = [
      'brownfield-roadmap',
      'greenfield-overview',
      'greenfield-generated',
    ];
    if (!validTypes.includes(type as TemplateType)) {
      return res
        .status(400)
        .json({ error: `Invalid type. Must be one of: ${validTypes.join(', ')}` });
    }
    const content = readTemplate(type as TemplateType, activeDataDir());
    res.json({ type, content });
  } catch (error) {
    console.error('[API] Error reading template:', error);
    res.status(500).json({ error: 'Failed to read template' });
  }
});

/** PUT /api/trippie/setup/template/:type — Save user template content */
app.put('/api/trippie/setup/template/:type', (req, res) => {
  try {
    const { type } = req.params;
    const { content } = req.body as { content?: string };
    const validTypes: TemplateType[] = [
      'brownfield-roadmap',
      'greenfield-overview',
      'greenfield-generated',
    ];
    if (!validTypes.includes(type as TemplateType)) {
      return res
        .status(400)
        .json({ error: `Invalid type. Must be one of: ${validTypes.join(', ')}` });
    }
    if (typeof content !== 'string') {
      return res.status(400).json({ error: 'content must be a string' });
    }
    saveUserTemplate(type as TemplateType, content, activeDataDir());
    res.json({ success: true, type });
  } catch (error) {
    console.error('[API] Error saving template:', error);
    res.status(500).json({ error: 'Failed to save template' });
  }
});

/** POST /api/trippie/setup/import-roadmap — Import roadmap to task queue based on current mode */
app.post('/api/trippie/setup/import-roadmap', (_req, res) => {
  try {
    const mode = getProjectMode(activeSettingsPath());
    const filePath =
      mode === 'greenfield'
        ? path.join(activeDataDir(), 'greenfield-generated-roadmap.md')
        : path.join(activeDataDir(), 'brownfield-roadmap.md');

    if (!fs.existsSync(filePath)) {
      return res.status(404).json({
        error:
          `No ${mode === 'greenfield' ? 'generated greenfield roadmap' : 'brownfield roadmap'} found. ` +
          (mode === 'greenfield'
            ? 'Click "Generate Roadmap" first.'
            : 'Fill in the brownfield template and save it first.'),
      });
    }

    const result = importRoadmapFromPath(filePath, taskQueue, stateManager);
    // Refresh in-memory roadmap features
    roadmapFeatures = parseRoadmap(filePath);
    console.log(`[API] Imported ${result.imported} features from ${mode} roadmap`);
    res.json({ success: true, ...result, mode });
  } catch (error) {
    console.error('[API] Error importing roadmap:', error);
    res.status(500).json({ error: 'Failed to import roadmap', details: String(error) });
  }
});

/** POST /api/trippie/setup/generate-roadmap — Generate a greenfield roadmap via LLM */
app.post('/api/trippie/setup/generate-roadmap', async (req, res) => {
  try {
    const { overviewContent } = req.body as { overviewContent?: string };
    if (!overviewContent || overviewContent.trim().length < 50) {
      return res.status(400).json({ error: 'overviewContent is required (minimum 50 characters)' });
    }

    console.log('[API] Generating greenfield roadmap...');
    const result = await generateGreenfieldRoadmap(overviewContent, config);

    // Auto-save the generated roadmap so import-roadmap can use it
    saveUserTemplate('greenfield-generated', result.roadmap, activeDataDir());

    console.log(
      `[API] Roadmap generated: ${result.featureCount} features across ${result.monthCount} months (LLM: ${result.usedLLM})`
    );
    res.json({
      success: true,
      roadmap: result.roadmap,
      featureCount: result.featureCount,
      monthCount: result.monthCount,
      usedLLM: result.usedLLM,
    });
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    const stack = error instanceof Error ? error.stack : undefined;
    console.error('[API] Error generating roadmap:', msg, stack);
    res.status(500).json({ error: 'Failed to generate roadmap', details: msg });
  }
});

/** POST /api/trippie/setup/regenerate-greenfield-roadmap
 *  Analyzes the existing greenfield codebase (same as brownfield) then regenerates the roadmap,
 *  combining what has already been built with the original project overview.
 */
app.post('/api/trippie/setup/regenerate-greenfield-roadmap', async (_req, res) => {
  try {
    const knowledgePath = path.join(activeDataDir(), 'project-knowledge.json');
    console.log('[API] Regenerating greenfield roadmap — running codebase analysis...');
    const knowledge = rebuildProjectKnowledge(config.projectRoot, knowledgePath, config.repo?.url);

    // Read the saved greenfield overview (written when user first generated the roadmap)
    const overviewPath = getUserFilePath('greenfield-overview', activeDataDir());
    const overview = fs.existsSync(overviewPath) ? fs.readFileSync(overviewPath, 'utf-8') : '';

    const techSummary: string =
      ((knowledge as Record<string, unknown>).promptSummary as string) || '';
    const codebaseSummary: string =
      ((knowledge as Record<string, unknown>).codebase as Record<string, string> | undefined)
        ?.summary || '';

    const systemPrompt =
      'You are a senior software architect. A greenfield project was started and some features have been built. ' +
      'Using the original project overview AND a fresh codebase analysis, generate a development roadmap for the NEXT set of features to build. ' +
      'Rules:\n' +
      '- Do NOT re-describe features that are clearly already implemented in the codebase\n' +
      "- Suggest features that logically extend what's already been built\n" +
      '- Use the detected tech stack and actual file paths from the codebase analysis\n' +
      '- Every feature must add real user-facing value\n' +
      'Output ONLY valid Trippie roadmap markdown — no extra text, no code fences. Use this exact format:\n\n' +
      'Month N: [Theme]\n\n' +
      'N.M [Feature Title]\n' +
      'What: [one sentence describing user value]\n' +
      'AI Approach: [implementation strategy using the detected stack]\n' +
      'How it works:\n  - [step 1]\n  - [step 2]\n  - [step 3]\n' +
      'Files: [comma-separated: prefix new files with "New", edits with "update"]\n' +
      'Cost: $0\n' +
      'Impact: HIGH/MEDIUM/LOW - [reason]\n\n' +
      'Suggest 6–10 features grouped into 2–3 months.';

    const userPromptParts: string[] = [];
    if (overview.trim()) userPromptParts.push(`Original Project Overview:\n${overview}`);
    if (techSummary)
      userPromptParts.push(`Tech Stack & Architecture (from analysis):\n${techSummary}`);
    if (codebaseSummary)
      userPromptParts.push(`Existing Components & Services:\n${codebaseSummary}`);
    const userPrompt =
      userPromptParts.join('\n\n---\n\n') +
      '\n\nBased on the above, generate the next set of features to build for this project.';

    let roadmap: string;
    let usedLLM = true;
    try {
      roadmap = await callLLMForText(systemPrompt, userPrompt, config);
      if (!roadmap.trim()) throw new Error('empty response');
    } catch (llmErr) {
      console.warn('[API] LLM unavailable for greenfield regeneration, using pattern fallback');
      // Fall back to plain greenfield generation using the saved overview
      const fallback = await generateGreenfieldRoadmap(
        overview || 'Project regeneration requested.',
        config
      );
      roadmap = fallback.roadmap;
      usedLLM = false;
    }

    saveUserTemplate('greenfield-generated', roadmap, activeDataDir());
    console.log(`[API] Greenfield roadmap regenerated (LLM: ${usedLLM})`);
    res.json({ success: true, roadmap, usedLLM });
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    console.error('[API] Error regenerating greenfield roadmap:', msg);
    res.status(500).json({ error: 'Failed to regenerate roadmap', details: msg });
  }
});

/** POST /api/trippie/setup/suggest-tech-stack — LLM-suggest a tech stack from project overview */
app.post('/api/trippie/setup/suggest-tech-stack', async (req, res) => {
  try {
    const { projectName, domain, description, targetUsers, goals, features } = req.body as {
      projectName?: string;
      domain?: string;
      description?: string;
      targetUsers?: string;
      goals?: string[];
      features?: string[];
    };

    const systemPrompt =
      'You are a senior software architect. Given a project overview, recommend the most suitable tech stack. ' +
      'Respond ONLY with a valid JSON object — no markdown, no explanation, no code fences. ' +
      'The object must have exactly these string keys: language, framework, database, hosting, testing. ' +
      'Use short, lowercase values (e.g. "typescript", "react", "supabase", "vercel", "vitest").';

    const userPrompt = [
      projectName ? `Project: ${projectName}` : '',
      domain ? `Domain: ${domain}` : '',
      description ? `Description: ${description}` : '',
      targetUsers ? `Target users: ${targetUsers}` : '',
      goals?.length ? `Goals:\n${goals.map((g) => `- ${g}`).join('\n')}` : '',
      features?.length
        ? `Planned features:\n${features
            .slice(0, 10)
            .map((f, i) => `${i + 1}. ${f}`)
            .join('\n')}`
        : '',
    ]
      .filter(Boolean)
      .join('\n\n');

    if (userPrompt.trim().length < 10) {
      return res.status(400).json({ error: 'Not enough project info to suggest a tech stack.' });
    }

    console.log('[API] Suggesting tech stack via LLM...');
    const raw = await callLLMForText(systemPrompt, userPrompt, config);

    // Extract JSON from response (strip any accidental markdown wrapping)
    const jsonMatch = raw.match(/\{[\s\S]*\}/);
    if (!jsonMatch) throw new Error('LLM did not return a JSON object');
    const suggestion = JSON.parse(jsonMatch[0]) as Record<string, string>;

    const stack = {
      language: suggestion.language || 'TypeScript',
      framework: suggestion.framework || '',
      database: suggestion.database || '',
      hosting: suggestion.hosting || '',
      testing: suggestion.testing || '',
    };
    console.log(`[API] Tech stack suggested: ${JSON.stringify(stack)}`);
    res.json({ success: true, stack, usedLLM: true });
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    console.error('[API] Error suggesting tech stack:', msg);
    // Surface the real error so the user knows to fix their API key / credits
    res.status(500).json({
      error:
        msg.includes('credit') || msg.includes('billing')
          ? 'LLM API credits exhausted. Top up your account or switch provider in Settings.'
          : msg.includes('API key') || msg.includes('401') || msg.includes('403')
            ? 'Invalid API key. Check your key in Settings.'
            : 'LLM unavailable — check your API key and provider in Settings.',
      details: msg,
    });
  }
});

/** Pattern-based fallback when LLM is unavailable for brownfield suggestion */
function buildBrownfieldFallbackRoadmap(knowledge: Record<string, any>): string {
  const arch = (knowledge.architecture || {}) as Record<string, string>;
  const tech = (knowledge.techStack || {}) as Record<string, any>;
  const src = arch.srcDir || 'src';
  const lang = (tech.language as string) || 'TypeScript';
  const isTs = lang.toLowerCase().includes('typescript');
  const ext = isTs ? 'ts' : 'js';

  // Extract business-domain signals from codebase summary
  const codebaseSummary: string = knowledge.codebase?.summary || '';

  // Parse component names — lines like "Components: TripCard, TripList, ..."
  const componentLine = codebaseSummary.match(/Components?:([^\n]+)/i)?.[1] || '';
  const components = componentLine
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
    .slice(0, 6);

  // Parse service names — lines like "Services: tripService, userService, ..."
  const serviceLine = codebaseSummary.match(/Services?:([^\n]+)/i)?.[1] || '';
  const services = serviceLine
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
    .slice(0, 4);

  // Parse DB table names — lines like "Tables: trips, users, ..."  or  "DB tables ... : trips, ..."
  const tableLine = codebaseSummary.match(/(?:DB\s+)?[Tt]ables?[^:]*:([^\n]+)/)?.[1] || '';
  const tables = tableLine
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
    .slice(0, 6);

  // Derive entity name from the most prominent component or table
  // e.g. TripCard → "Trip", userService → "User", "trips" → "Trip"
  function toEntity(raw: string): string {
    return raw
      .replace(/(?:Card|List|Form|Page|Modal|Service|Context|Hook|Table|View|Item|Detail)$/i, '')
      .replace(/^use/i, '')
      .replace(/s$/, '') // naïve de-plural
      .trim();
  }

  // Collect unique entity names in priority order: components > tables > services
  const entitySet = new Set<string>();
  [...components, ...tables, ...services].forEach((raw) => {
    const e = toEntity(raw);
    if (e.length > 1) entitySet.add(e);
  });
  const entities = [...entitySet].slice(0, 6);

  // Determine the primary entity (most prominent noun in the app)
  const primary = entities[0] || 'Item';
  const secondary = entities[1] || primary;
  const tertiary = entities[2] || primary;

  // Identify a plausible domain verb based on common app patterns in the summary
  const summaryLower = codebaseSummary.toLowerCase();
  const isTravel =
    summaryLower.includes('trip') ||
    summaryLower.includes('travel') ||
    summaryLower.includes('itinerary');
  const isSocial =
    summaryLower.includes('friend') ||
    summaryLower.includes('follow') ||
    summaryLower.includes('community');
  const isMedia =
    summaryLower.includes('photo') ||
    summaryLower.includes('image') ||
    summaryLower.includes('video');
  const isMarket =
    summaryLower.includes('product') ||
    summaryLower.includes('order') ||
    summaryLower.includes('cart');
  const isHealth =
    summaryLower.includes('health') ||
    summaryLower.includes('workout') ||
    summaryLower.includes('patient');

  // Build a 2-month, 5-feature roadmap using discovered entities
  // Month 1: extend core entity workflows; Month 2: social/sharing/discoverability
  const lines: string[] = [];

  lines.push(`Month 1: ${primary} Experience Enhancement`);
  lines.push(``);

  // Feature 1.1 — enhanced detail / editing for primary entity
  lines.push(`1.1 ${primary} Detail & Inline Editing`);
  lines.push(
    `What: Let users view full ${primary.toLowerCase()} details and edit fields without leaving the page.`
  );
  lines.push(
    `AI Approach: Inline editable fields with optimistic updates, saving to the existing ${primary.toLowerCase()} service.`
  );
  lines.push(`How it works:`);
  lines.push(`  - Tap any ${primary.toLowerCase()} field to switch it to an editable input`);
  lines.push(`  - Save on blur or Enter; revert on Escape`);
  lines.push(`  - Show a confirmation toast on success or an inline error on failure`);
  const detailComponent = components.find((c) => /detail|view|info/i.test(c)) || `${primary}Detail`;
  lines.push(`Files: New ${src}/components/${detailComponent}.${ext}x, update ${src}/components`);
  lines.push(`Cost: $0`);
  lines.push(`Impact: HIGH - Reduces friction for the most common user action`);
  lines.push(``);

  // Feature 1.2 — smart filtering / search for primary entity list
  lines.push(`1.2 ${primary} Search & Smart Filters`);
  lines.push(
    `What: Add real-time search and contextual filters to the ${primary.toLowerCase()} list so users find what they need instantly.`
  );
  lines.push(
    `AI Approach: Debounced client-side filtering with optional server-side full-text search for large datasets.`
  );
  lines.push(`How it works:`);
  lines.push(
    `  - Search bar filters ${primary.toLowerCase()}s by name and key fields as the user types`
  );
  lines.push(`  - Filter chips (date range, status, tags) narrow results without a full reload`);
  lines.push(`  - Active filters persist across navigation via URL query params`);
  const listComponent = components.find((c) => /list|grid|feed/i.test(c)) || `${primary}List`;
  lines.push(
    `Files: New ${src}/hooks/use${primary}Search.${ext}, update ${src}/components/${listComponent}.${ext}x`
  );
  lines.push(`Cost: $0`);
  lines.push(
    `Impact: HIGH - Immediately useful once the ${primary.toLowerCase()} count grows beyond a handful`
  );
  lines.push(``);

  // Feature 1.3 — bulk actions / batch operations
  lines.push(`1.3 Bulk ${primary} Actions`);
  lines.push(
    `What: Allow users to select multiple ${primary.toLowerCase()}s and apply an action (delete, archive, tag) in one step.`
  );
  lines.push(
    `AI Approach: Checkbox-select pattern with a floating action bar that appears when items are selected.`
  );
  lines.push(`How it works:`);
  lines.push(`  - Long-press or check a ${primary.toLowerCase()} to enter selection mode`);
  lines.push(`  - Floating bar shows available bulk actions`);
  lines.push(`  - Confirmation dialog prevents accidental destructive actions`);
  lines.push(
    `Files: New ${src}/components/${primary}BulkBar.${ext}x, update ${src}/components/${listComponent}.${ext}x`
  );
  lines.push(`Cost: $0`);
  lines.push(
    `Impact: MEDIUM - Saves repetitive taps for power users managing many ${primary.toLowerCase()}s`
  );
  lines.push(``);

  // Month 2 — social or secondary entity
  const month2Theme = isSocial
    ? `${primary} Sharing & Community`
    : isTravel
      ? `Discovery & Collaboration`
      : isMedia
        ? `Media & Gallery`
        : isMarket
          ? `${secondary} Recommendations & History`
          : isHealth
            ? `Progress Tracking & Insights`
            : `${secondary} Workflows & Notifications`;
  lines.push(`Month 2: ${month2Theme}`);
  lines.push(``);

  // Feature 2.1 — share / export / collaboration
  if (isSocial || isTravel) {
    lines.push(`2.1 Share ${primary} with Others`);
    lines.push(
      `What: Generate a shareable link or invite collaborators to view or edit a ${primary.toLowerCase()}.`
    );
    lines.push(
      `AI Approach: Create a share token stored on the ${primary.toLowerCase()} record; render a read-only view for non-members.`
    );
    lines.push(`How it works:`);
    lines.push(`  - "Share" button generates a unique link (copy to clipboard)`);
    lines.push(`  - Recipient opens the link and sees a read-only preview`);
    lines.push(`  - Owner can revoke the link at any time from ${primary.toLowerCase()} settings`);
    lines.push(`Files: New ${src}/pages/${primary}SharedView.${ext}x, update ${src}/services`);
  } else if (isMedia) {
    lines.push(`2.1 ${primary} Media Gallery`);
    lines.push(
      `What: Attach and browse photos or files directly on a ${primary.toLowerCase()} detail page.`
    );
    lines.push(
      `AI Approach: Upload to storage bucket, store references in the ${primary.toLowerCase()} record, render a responsive grid.`
    );
    lines.push(`How it works:`);
    lines.push(`  - Drag-and-drop or tap to upload images/files`);
    lines.push(`  - Gallery grid shows thumbnails with lightbox on tap`);
    lines.push(`  - Delete removes both the storage object and the DB reference`);
    lines.push(
      `Files: New ${src}/components/${primary}Gallery.${ext}x, New ${src}/services/mediaService.${ext}`
    );
  } else {
    lines.push(`2.1 ${secondary} Dashboard & Summary`);
    lines.push(
      `What: Give users a high-level view of their ${secondary.toLowerCase()} activity with key metrics at a glance.`
    );
    lines.push(
      `AI Approach: Aggregate data from existing tables and render summary cards on the home screen.`
    );
    lines.push(`How it works:`);
    lines.push(`  - Summary cards show total count, recent activity, and status breakdown`);
    lines.push(`  - Clicking a card deep-links into the relevant filtered list`);
    lines.push(`  - Data refreshes automatically when the user navigates to the dashboard`);
    lines.push(`Files: New ${src}/components/${secondary}Summary.${ext}x, update ${src}/pages`);
  }
  const primarySvcFile =
    services.find((s) => new RegExp(primary, 'i').test(s)) || `${primary.toLowerCase()}Service`;
  lines.push(`Cost: $0`);
  lines.push(
    `Impact: HIGH - Directly extends the core ${primary.toLowerCase()} workflow users already rely on`
  );
  lines.push(``);

  // Feature 2.2 — notifications / activity feed
  lines.push(`2.2 Activity Notifications`);
  lines.push(
    `What: Notify users when something changes on a ${primary.toLowerCase()} they own or follow.`
  );
  lines.push(
    `AI Approach: Write a notifications table; poll on app focus and show an in-app badge + list.`
  );
  lines.push(`How it works:`);
  lines.push(
    `  - Events (new comment, status change, collaborator action) insert a notification row`
  );
  lines.push(`  - Bell icon in the nav bar shows unread count`);
  lines.push(`  - Tapping a notification navigates to the relevant ${primary.toLowerCase()}`);
  const notifTable = tables.includes('notifications')
    ? 'notifications'
    : 'notifications (new table)';
  lines.push(
    `Files: New ${src}/components/NotificationBell.${ext}x, New ${src}/services/notificationService.${ext}`
  );
  lines.push(`Cost: $0`);
  lines.push(
    `Impact: MEDIUM - Keeps users engaged without requiring them to manually check for updates`
  );
  lines.push(``);

  // Trailing note
  lines.push(
    `<!-- LLM unavailable — roadmap generated from codebase analysis (${entities.slice(0, 4).join(', ')}). Edit feature titles and details to match your actual plans, then click Import to Queue. -->`
  );

  return lines.join('\n') + '\n';
}

/** POST /api/trippie/setup/suggest-brownfield-roadmap — LLM-suggest a roadmap from codebase analysis */
app.post('/api/trippie/setup/suggest-brownfield-roadmap', async (_req, res) => {
  try {
    const knowledgePath = path.join(activeDataDir(), 'project-knowledge.json');
    if (!fs.existsSync(knowledgePath)) {
      return res.status(404).json({
        error:
          'No codebase analysis found. Run "Analyze Project" in Settings (or start the agent once) to build project knowledge first.',
      });
    }

    const knowledge = JSON.parse(fs.readFileSync(knowledgePath, 'utf-8')) as Record<string, any>;
    const techSummary: string = knowledge.promptSummary || '';
    const codebaseSummary: string = knowledge.codebase?.summary || '';
    if (!techSummary && !codebaseSummary) {
      return res
        .status(400)
        .json({ error: 'Project knowledge file is empty or malformed. Re-run codebase analysis.' });
    }

    const systemPrompt =
      'You are an experienced product manager who deeply understands software. ' +
      'Look at the existing components, services, and data models of this codebase and infer what the app does and who uses it. ' +
      'Then suggest a development roadmap of NEW USER-FACING BUSINESS FEATURES that logically extend what the app already does. ' +
      'IMPORTANT RULES:\n' +
      '- Suggest features users would love, not technical improvements (no "add tests", "refactor", "improve performance", "add error handling")\n' +
      '- Every feature must extend or complement the EXISTING business domain you see in the components and data models\n' +
      '- Use the detected tech stack and actual file paths when describing implementation\n' +
      'Output ONLY valid Trippie roadmap markdown — no extra text, no markdown code fences. Use this exact format:\n\n' +
      'Month N: [Theme]\n\n' +
      'N.M [Feature Title]\n' +
      'What: [one sentence describing user value]\n' +
      'AI Approach: [implementation strategy using the detected stack]\n' +
      'How it works:\n  - [step 1]\n  - [step 2]\n  - [step 3]\n' +
      'Files: [comma-separated: prefix new files with "New", edits with "update"]\n' +
      'Cost: $0\n' +
      'Impact: HIGH/MEDIUM/LOW - [reason]\n\n' +
      'Suggest 6–10 features grouped into 2–3 months. Mark the first 2 per month as HIGH impact.';

    // Build user prompt: tech stack context + codebase structure (components, services, tables)
    const userPromptParts: string[] = [];
    if (techSummary) userPromptParts.push(`Tech Stack & Architecture:\n${techSummary}`);
    if (codebaseSummary)
      userPromptParts.push(`Existing Components, Services & Data Models:\n${codebaseSummary}`);
    const userPrompt =
      userPromptParts.join('\n\n---\n\n') +
      '\n\nBased on the above, suggest new business features that extend what this app already does.';

    let roadmap: string;
    let usedLLM = true;
    try {
      console.log('[API] Suggesting brownfield roadmap via LLM...');
      roadmap = await callLLMForText(systemPrompt, userPrompt, config);
      if (!roadmap.trim()) throw new Error('empty response');
    } catch (llmErr) {
      const llmMsg = llmErr instanceof Error ? llmErr.message : String(llmErr);
      console.warn('[API] LLM unavailable, falling back to pattern-based suggestion:', llmMsg);
      roadmap = buildBrownfieldFallbackRoadmap(knowledge);
      usedLLM = false;
    }

    console.log(`[API] Brownfield roadmap suggestion complete (LLM: ${usedLLM})`);
    res.json({ success: true, roadmap, usedLLM });
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    console.error('[API] Error suggesting brownfield roadmap:', msg);
    res.status(500).json({ error: 'Failed to suggest roadmap', details: msg });
  }
});

// ============ Agent Control Endpoints ============

/** POST /api/trippie/run — Start the orchestrator as a background process */
app.post('/api/trippie/run', (_req, res) => {
  try {
    const orchestratorPath = path.join(__dirname, 'orchestrator.ts');

    // Create logs directory if it doesn't exist
    const logsDir = path.join(__dirname, 'logs');
    if (!fs.existsSync(logsDir)) {
      fs.mkdirSync(logsDir, { recursive: true });
    }

    // Create timestamped log file
    const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
    const logFile = path.join(logsDir, `run_${timestamp}.log`);

    // Open file descriptor for logging
    const logFd = fs.openSync(logFile, 'a');

    // Write startup header
    const startupMsg = `[${new Date().toISOString()}] Trippie started\n${'='.repeat(60)}\n`;
    fs.writeSync(logFd, startupMsg);

    // Find tsx executable (Windows-compatible)
    let command: string;
    let args: string[];

    const localTsx = path.join(__dirname, 'node_modules', '.bin', 'tsx.cmd');
    const localTsxUnix = path.join(__dirname, 'node_modules', '.bin', 'tsx');

    if (fs.existsSync(localTsx)) {
      command = localTsx;
      args = [orchestratorPath];
    } else if (fs.existsSync(localTsxUnix)) {
      command = localTsxUnix;
      args = [orchestratorPath];
    } else {
      command = process.platform === 'win32' ? 'npx.cmd' : 'npx';
      args = ['tsx', orchestratorPath];
    }

    console.log(`[API] Spawning: ${command} ${args.join(' ')}`);

    const child = spawn(command, args, {
      cwd: __dirname,
      detached: true,
      stdio: ['ignore', logFd, logFd],
      shell: process.platform === 'win32',
    });

    child.on('error', (err) => {
      const errorMsg = `[${new Date().toISOString()}] ERROR: ${err.message}\n`;
      fs.writeSync(logFd, errorMsg);
    });

    child.on('exit', (code, signal) => {
      const exitMsg = `\n${'='.repeat(60)}\n[${new Date().toISOString()}] Trippie exited with code ${code} (signal: ${signal})\n`;
      fs.writeSync(logFd, exitMsg);
      fs.closeSync(logFd);
      pushStatus('idle', hubSyncCfg(), { exitCode: code, signal });
    });

    child.unref();

    pushStatus('running', hubSyncCfg(), { pid: child.pid });
    res.json({
      success: true,
      message: 'Trippie started in background',
      pid: child.pid,
      logFile: path.basename(logFile),
    });
  } catch (error) {
    console.error('[API] Failed to start Trippie:', error);
    res.status(500).json({
      error: 'Failed to start Trippie',
      details: error instanceof Error ? error.message : String(error),
    });
  }
});

/** POST /api/trippie/pause — Pause the current feature */
app.post('/api/trippie/pause', (_req, res) => {
  try {
    const state = stateManager.getState();
    if (state.currentFeatureId) {
      taskQueue.pauseTask(state.currentFeatureId, 'Paused via UI');
      res.json({ success: true, pausedFeature: state.currentFeatureId });
    } else {
      res.json({ success: true, message: 'No active feature to pause' });
    }
  } catch (error) {
    console.error('[API] Error pausing agent:', error);
    res.status(500).json({ error: 'Failed to pause agent' });
  }
});

/** POST /api/trippie/schedule — Toggle scheduling */
app.post('/api/trippie/schedule', (req, res) => {
  try {
    const { enabled } = req.body;
    res.json({
      success: true,
      enabled,
      message: enabled
        ? 'Schedule enabled. Use Windows Task Scheduler to manage.'
        : 'Schedule disabled',
    });
  } catch (error) {
    console.error('[API] Error toggling schedule:', error);
    res.status(500).json({ error: 'Failed to toggle schedule' });
  }
});

// ============ Logs Endpoints ============

/** GET /api/trippie/logs — List all log files */
app.get('/api/trippie/logs', (_req, res) => {
  try {
    const logsDir = path.join(__dirname, 'logs');

    if (!fs.existsSync(logsDir)) {
      return res.json([]);
    }

    const files = fs
      .readdirSync(logsDir)
      .filter((f) => f.endsWith('.log'))
      .map((f) => {
        const filePath = path.join(logsDir, f);
        const stats = fs.statSync(filePath);
        return {
          filename: f,
          size: stats.size,
          created: stats.birthtime.toISOString(),
          modified: stats.mtime.toISOString(),
        };
      })
      .sort((a, b) => b.modified.localeCompare(a.modified));

    res.json(files);
  } catch (error) {
    console.error('[API] Error listing logs:', error);
    res.status(500).json({ error: 'Failed to list log files' });
  }
});

/** GET /api/trippie/logs/latest — Get the latest log file content */
app.get('/api/trippie/logs/latest', (_req, res) => {
  try {
    const logsDir = path.join(__dirname, 'logs');

    if (!fs.existsSync(logsDir)) {
      return res.json({ content: '', filename: null });
    }

    const files = fs
      .readdirSync(logsDir)
      .filter((f) => f.endsWith('.log'))
      .map((f) => ({
        name: f,
        path: path.join(logsDir, f),
        mtime: fs.statSync(path.join(logsDir, f)).mtime,
      }))
      .sort((a, b) => b.mtime.getTime() - a.mtime.getTime());

    if (files.length === 0) {
      return res.json({ content: '', filename: null });
    }

    const latestFile = files[0];
    const content = fs.readFileSync(latestFile.path, 'utf-8');

    res.json({
      filename: latestFile.name,
      content,
      size: content.length,
      modified: latestFile.mtime.toISOString(),
    });
  } catch (error) {
    console.error('[API] Error reading latest log:', error);
    res.status(500).json({ error: 'Failed to read latest log' });
  }
});

/** GET /api/trippie/logs/:filename — Get a specific log file content */
app.get('/api/trippie/logs/:filename', (req, res) => {
  try {
    const { filename } = req.params;

    // Sanitize filename to prevent path traversal
    if (filename.includes('..') || filename.includes('/') || filename.includes('\\')) {
      return res.status(400).json({ error: 'Invalid filename' });
    }

    if (!filename.endsWith('.log')) {
      return res.status(400).json({ error: 'Only .log files are allowed' });
    }

    const logsDir = path.join(__dirname, 'logs');
    const filePath = path.join(logsDir, filename);

    if (!fs.existsSync(filePath)) {
      return res.status(404).json({ error: 'Log file not found' });
    }

    const content = fs.readFileSync(filePath, 'utf-8');
    const stats = fs.statSync(filePath);

    res.json({
      filename,
      content,
      size: stats.size,
      modified: stats.mtime.toISOString(),
    });
  } catch (error) {
    console.error('[API] Error reading log file:', error);
    res.status(500).json({ error: 'Failed to read log file' });
  }
});

// ============ Serve Dashboard & Start Server ============

app.get('/', (_req, res) => {
  const indexPath = path.join(dashboardPath, 'index.html');
  if (fs.existsSync(indexPath)) {
    res.sendFile(indexPath);
  } else {
    res.status(404).send('Dashboard not found');
  }
});

app.listen(PORT, () => {
  console.log('\n' + '='.repeat(60));
  if (IS_HUB) {
    console.log('  🚗  TRIPPIE HUB');
    console.log('='.repeat(60));
    console.log(`  Dashboard: http://localhost:${PORT}`);
    console.log(`  API:       http://localhost:${PORT}/api/trippie`);
    console.log('='.repeat(60));
    const registry = loadRegistry(__dirname);
    registry.projects.forEach((p) => {
      const active = p.id === registry.activeProjectId ? '★ ' : '  ';
      const status = p.paused ? 'paused' : 'active';
      console.log(`  ${active}${p.name}  [${status}]  agent → :${p.agentPort ?? '?'}`);
    });
  } else {
    console.log(`  🔧  TRIPPIE PROJECT AGENT — ${activeProject?.name ?? 'Unknown'}`);
    console.log('='.repeat(60));
    console.log(`  API:  http://localhost:${PORT}/api/trippie`);
    console.log('='.repeat(60));
    console.log(`  Features loaded: ${roadmapFeatures.length}`);
    console.log(`  Task queue:      ${taskQueue.listTasks().length} tasks`);
    console.log(`  Feedback:        ${feedbackManager.getAllEntries().length} entries`);
  }
  console.log('='.repeat(60) + '\n');
});

export default app;
