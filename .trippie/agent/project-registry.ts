import fs from 'fs';
import path from 'path';
import type { ProjectEntry, ProjectsRegistry } from './types.js';

const REGISTRY_FILE = 'projects.json';

function registryPath(agentDir: string): string {
  return path.join(agentDir, REGISTRY_FILE);
}

/**
 * Load the projects registry from disk.
 * Auto-migrates on first run: if projects.json doesn't exist, reads the current
 * settings.json to build an initial entry for the existing project.
 */
export function loadRegistry(agentDir: string): ProjectsRegistry {
  const rPath = registryPath(agentDir);

  if (fs.existsSync(rPath)) {
    try {
      return JSON.parse(fs.readFileSync(rPath, 'utf-8')) as ProjectsRegistry;
    } catch {
      console.error('[ProjectRegistry] Corrupt projects.json, rebuilding');
    }
  }

  // Auto-migrate: build registry from current single-project config
  const registry = buildMigrationRegistry(agentDir);
  saveRegistry(registry, agentDir);
  return registry;
}

/** Build a registry from the existing single-project setup (migration path) */
function buildMigrationRegistry(agentDir: string): ProjectsRegistry {
  const now = new Date().toISOString();

  // Read current settings.json to get repo.localPath as projectRoot
  let projectRoot = path.resolve(agentDir, '..'); // fallback: parent of agent dir
  try {
    const settingsPath = path.join(agentDir, 'settings.json');
    if (fs.existsSync(settingsPath)) {
      const saved = JSON.parse(fs.readFileSync(settingsPath, 'utf-8'));
      if (saved?.repo?.localPath) projectRoot = saved.repo.localPath;
    }
  } catch {
    // use fallback projectRoot
  }

  const entry: ProjectEntry = {
    id: 'proj-001',
    name: 'My Project',
    description: '',
    projectRoot,
    dataDir: agentDir,
    // Legacy: agent-state.json lives in parent of agent dir (see config.ts line 95)
    statePath: path.join(path.resolve(agentDir, '..'), 'agent-state.json'),
    agentPort: 3002,
    createdAt: now,
    lastAccessedAt: now,
  };

  console.log(`[ProjectRegistry] Auto-migrated existing project → proj-001 (dataDir: ${agentDir})`);

  return {
    version: 1,
    activeProjectId: 'proj-001',
    projects: [entry],
  };
}

/** Atomically write the registry to disk */
export function saveRegistry(registry: ProjectsRegistry, agentDir: string): void {
  const rPath = registryPath(agentDir);
  const tmp = rPath + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(registry, null, 2), 'utf-8');
  fs.renameSync(tmp, rPath);
}

/** Create a new project, add it to the registry, and return the entry */
export function createProject(
  params: {
    name: string;
    description?: string;
    projectRoot: string;
    dataDir?: string;
    repoUrl?: string;
    repoBranch?: string;
  },
  agentDir: string
): ProjectEntry {
  const registry = loadRegistry(agentDir);
  const now = new Date().toISOString();
  const id = `proj-${Date.now()}`;

  const dataDir = params.dataDir || path.join(params.projectRoot, '.trippie');
  const statePath = path.join(dataDir, 'agent-state.json');

  // Create the data directory
  fs.mkdirSync(dataDir, { recursive: true });

  // If a repo is configured, seed a minimal settings.json in the new dataDir
  if (params.repoUrl) {
    const newSettings: Record<string, unknown> = {
      projectMode: 'greenfield',
      repo: {
        url: params.repoUrl,
        branch: params.repoBranch || 'main',
        localPath: params.projectRoot,
      },
    };
    const settingsPath = path.join(dataDir, 'settings.json');
    if (!fs.existsSync(settingsPath)) {
      fs.writeFileSync(settingsPath, JSON.stringify(newSettings, null, 2), 'utf-8');
    }
  }

  // Auto-assign port: 3002 for first project, 3003 for second, etc.
  const usedPorts = new Set(registry.projects.map((p) => p.agentPort ?? 3002));
  let agentPort = 3002;
  while (usedPorts.has(agentPort)) agentPort++;

  const entry: ProjectEntry = {
    id,
    name: params.name,
    description: params.description || '',
    projectRoot: params.projectRoot,
    dataDir,
    statePath,
    agentPort,
    createdAt: now,
    lastAccessedAt: now,
  };

  registry.projects.push(entry);
  registry.activeProjectId = id;
  saveRegistry(registry, agentDir);

  return entry;
}

/** Set the active project and update lastAccessedAt */
export function activateProject(id: string, agentDir: string): ProjectEntry {
  const registry = loadRegistry(agentDir);
  const entry = registry.projects.find((p) => p.id === id);
  if (!entry) throw new Error(`Project not found: ${id}`);

  entry.lastAccessedAt = new Date().toISOString();
  registry.activeProjectId = id;
  saveRegistry(registry, agentDir);

  return entry;
}

/**
 * Remove a project from the registry (files are NOT deleted).
 * Returns false if the project is currently active (refuse to remove).
 */
export function removeProject(id: string, agentDir: string): boolean {
  const registry = loadRegistry(agentDir);
  if (registry.activeProjectId === id) return false;

  const idx = registry.projects.findIndex((p) => p.id === id);
  if (idx === -1) return false;

  registry.projects.splice(idx, 1);
  saveRegistry(registry, agentDir);
  return true;
}

/** Return the currently active ProjectEntry, or null if none */
export function getActiveProject(agentDir: string): ProjectEntry | null {
  const registry = loadRegistry(agentDir);
  if (!registry.activeProjectId) return null;
  return registry.projects.find((p) => p.id === registry.activeProjectId) ?? null;
}

/** Update mutable fields on an existing project entry */
export function updateProject(
  id: string,
  updates: Partial<Pick<ProjectEntry, 'name' | 'description' | 'projectRoot' | 'paused'>>,
  agentDir: string
): ProjectEntry | null {
  const registry = loadRegistry(agentDir);
  const entry = registry.projects.find((p) => p.id === id);
  if (!entry) return null;

  if (updates.name !== undefined) entry.name = updates.name;
  if (updates.description !== undefined) entry.description = updates.description;
  if (updates.projectRoot !== undefined) entry.projectRoot = updates.projectRoot;
  if (updates.paused !== undefined) entry.paused = updates.paused;

  saveRegistry(registry, agentDir);
  return entry;
}
