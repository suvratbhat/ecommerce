import fs from 'fs';
import path from 'path';
import type {
  ProjectKnowledge,
  TechStack,
  ArchitectureInfo,
  CodebaseKnowledge,
  DeploymentKnowledge,
} from './types.js';
import { analyzeTechStack } from './tech-stack-analyzer.js';
import { analyzeArchitecture } from './architecture-analyzer.js';
import { analyzeCodebase, analyzeDeployment } from './codebase-analyzer.js';

const KNOWLEDGE_VERSION = 2;

/**
 * Maximum age of cached project-knowledge.json before triggering a full re-analysis.
 * Re-analysis runs automatically on the first run of each day.
 */
const MAX_AGE_HOURS = 24;

/**
 * Load project knowledge from cache, or build it fresh if:
 *   - Cache file doesn't exist (first run)
 *   - Cache is older than MAX_AGE_HOURS
 *   - forceRefresh = true (triggered from dashboard)
 *   - Cache schema version doesn't match current version
 *
 * Persists result to project-knowledge.json using atomic write.
 */
export function loadOrBuildProjectKnowledge(
  projectRoot: string,
  knowledgePath: string,
  forceRefresh = false,
  repoUrl?: string
): { knowledge: ProjectKnowledge; isFirstRun: boolean } {
  if (!forceRefresh && fs.existsSync(knowledgePath)) {
    try {
      const raw = fs.readFileSync(knowledgePath, 'utf-8');
      const cached = JSON.parse(raw) as ProjectKnowledge;
      if (cached.version === KNOWLEDGE_VERSION && isFresh(cached.generatedAt)) {
        return { knowledge: cached, isFirstRun: false };
      }
    } catch {
      /* corrupt or incompatible — rebuild */
    }
  }

  console.log('[Knowledge] Building project knowledge from scratch...');
  const isFirstRun = !fs.existsSync(knowledgePath);

  const knowledge = buildKnowledge(projectRoot, repoUrl);
  persistKnowledge(knowledge, knowledgePath);

  return { knowledge, isFirstRun };
}

/**
 * Force a complete re-analysis and overwrite the cache.
 * Called from the dashboard "Re-analyze" button.
 */
export function rebuildProjectKnowledge(
  projectRoot: string,
  knowledgePath: string,
  repoUrl?: string
): ProjectKnowledge {
  console.log('[Knowledge] Re-analyzing project (forced)...');
  const knowledge = buildKnowledge(projectRoot, repoUrl);
  persistKnowledge(knowledge, knowledgePath);
  return knowledge;
}

// ─── Core build ───────────────────────────────────────────────────────────────

function buildKnowledge(projectRoot: string, repoUrl?: string): ProjectKnowledge {
  console.log('[Knowledge]   Step 1/4: Analyzing tech stack...');
  const techStack = analyzeTechStack(projectRoot);
  logTechStack(techStack);

  console.log('[Knowledge]   Step 2/4: Analyzing architecture...');
  const architecture = analyzeArchitecture(projectRoot, techStack);
  logArchitecture(architecture);

  console.log('[Knowledge]   Step 3/4: Analyzing codebase structure...');
  const codebase = analyzeCodebase(projectRoot);

  console.log('[Knowledge]   Step 4/4: Analyzing deployment infrastructure...');
  const deployment = analyzeDeployment(projectRoot, techStack);
  console.log(
    `[Knowledge]   Database: ${deployment.database}, Pipelines: ${deployment.pipelines.length}, Tables: ${Object.keys(deployment.dbTables).length}`
  );

  const promptSummary = buildPromptSummary(techStack, architecture, codebase, deployment);

  return {
    version: KNOWLEDGE_VERSION,
    generatedAt: new Date().toISOString(),
    projectRoot,
    repoUrl,
    techStack,
    architecture,
    codebase,
    deployment,
    promptSummary,
  };
}

// ─── Prompt summary ───────────────────────────────────────────────────────────

/**
 * Builds the compact summary injected into every implementation prompt.
 * Capped at ~1500 chars to keep initial prompt lean.
 */
function buildPromptSummary(
  tech: TechStack,
  arch: ArchitectureInfo,
  codebase: CodebaseKnowledge,
  deployment: DeploymentKnowledge
): string {
  const lines: string[] = ['## Project Awareness (auto-generated)'];

  lines.push(`Language: ${tech.language}${tech.runtime ? ` (${tech.runtime})` : ''}`);
  if (tech.framework) lines.push(`Framework: ${tech.framework}`);
  if (tech.uiLibrary) lines.push(`UI library: ${tech.uiLibrary}`);
  if (tech.packageManager) lines.push(`Package manager: ${tech.packageManager}`);
  if (tech.testingFramework) lines.push(`Testing: ${tech.testingFramework}`);
  if (tech.buildTool) lines.push(`Build: ${tech.buildTool}`);
  if (tech.databases.length) lines.push(`Databases: ${tech.databases.join(', ')}`);

  lines.push(`Project type: ${arch.projectType}`);
  lines.push(`Source dir: ${arch.srcDir}/`);
  if (arch.patterns.length) lines.push(`Patterns: ${arch.patterns.join(', ')}`);
  if (arch.hasDocker) lines.push('Docker: yes');
  if (arch.ciPlatform) lines.push(`CI/CD: ${arch.ciPlatform}`);
  if (arch.linting) lines.push(`Lint: ${arch.linting}`);
  if (arch.formatting) lines.push(`Format: ${arch.formatting}`);
  lines.push(`Conventions: ${arch.conventions}`);

  // Deployment pipelines (compact)
  if (deployment.pipelines.length > 0) {
    lines.push('\nDeployment:');
    for (const p of deployment.pipelines) {
      lines.push(`  ${p.name} [${p.type.toUpperCase()}]: ${p.trigger}`);
    }
  }

  // DB tables (compact)
  const tableNames = Object.keys(deployment.dbTables);
  if (tableNames.length > 0) {
    lines.push(`DB tables (${deployment.database}): ${tableNames.join(', ')}`);
  }

  // RLS tables (critical)
  const rlsTables = Object.keys(deployment.rlsPolicies);
  if (rlsTables.length > 0) {
    lines.push(`RLS-protected: ${rlsTables.join(', ')}`);
  }

  // SECURITY DEFINER (critical)
  if (deployment.securityDefinerFunctions.length > 0) {
    lines.push('SECURITY DEFINER functions (use .rpc()):');
    for (const fn of deployment.securityDefinerFunctions.slice(0, 5)) {
      lines.push(`  ${fn}`);
    }
  }

  const summary = lines.join('\n');
  return summary.length > 1500 ? summary.substring(0, 1500) + '\n...' : summary;
}

// ─── Persistence ──────────────────────────────────────────────────────────────

function persistKnowledge(knowledge: ProjectKnowledge, knowledgePath: string): void {
  const tmpPath = knowledgePath + '.tmp';
  fs.writeFileSync(tmpPath, JSON.stringify(knowledge, null, 2), 'utf-8');
  fs.renameSync(tmpPath, knowledgePath);
  console.log(`[Knowledge] Saved to ${path.basename(knowledgePath)}`);
}

function isFresh(generatedAt: string): boolean {
  const ageMs = Date.now() - new Date(generatedAt).getTime();
  return ageMs < MAX_AGE_HOURS * 60 * 60 * 1000;
}

// ─── Logging helpers ──────────────────────────────────────────────────────────

function logTechStack(t: TechStack): void {
  console.log(`[Knowledge]     Language: ${t.language}${t.runtime ? ` / ${t.runtime}` : ''}`);
  if (t.framework) console.log(`[Knowledge]     Framework: ${t.framework}`);
  if (t.packageManager) console.log(`[Knowledge]     Package manager: ${t.packageManager}`);
  if (t.testingFramework) console.log(`[Knowledge]     Testing: ${t.testingFramework}`);
  if (t.databases.length) console.log(`[Knowledge]     Databases: ${t.databases.join(', ')}`);
}

function logArchitecture(a: ArchitectureInfo): void {
  console.log(`[Knowledge]     Type: ${a.projectType}`);
  console.log(`[Knowledge]     Source: ${a.srcDir}/ | Tests: ${a.testDir}`);
  if (a.patterns.length) console.log(`[Knowledge]     Patterns: ${a.patterns.join(', ')}`);
  if (a.ciPlatform) console.log(`[Knowledge]     CI: ${a.ciPlatform}`);
  if (a.hasDocker) console.log(`[Knowledge]     Docker: yes`);
}
