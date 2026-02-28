import fs from 'fs';
import path from 'path';
import type { CodebaseKnowledge, DeploymentKnowledge, TechStack } from './types.js';

/**
 * Analyzes the project codebase and generates a concise architecture summary
 * for injection into Claude prompts. Helps the agent understand the project structure,
 * deployment pipelines, and infrastructure requirements.
 */
export function analyzeCodebase(projectRoot: string): CodebaseKnowledge {
  const sections: string[] = [];

  // Auto-discover source root
  const srcRoot = detectSrcRoot(projectRoot);

  sections.push(scanDirectoryTree(projectRoot, srcRoot));
  sections.push(extractContextExports(path.join(srcRoot, 'context')));
  sections.push(extractServiceInventory(path.join(srcRoot, 'services')));
  const componentImports = buildComponentImportMap(projectRoot, srcRoot);
  sections.push(extractComponentList(path.join(srcRoot, 'components')));
  sections.push(buildComponentTreeSection(componentImports));
  sections.push(extractSupabaseSchema(projectRoot));
  sections.push(extractValidationSchemas(path.join(srcRoot, 'validation')));

  const summary = sections.filter(Boolean).join('\n\n');

  return {
    generatedAt: new Date().toISOString(),
    summary: summary.substring(0, 3000),
    componentImports,
  };
}

/**
 * Analyzes the full deployment infrastructure: database type, migration directory,
 * service directories, serverless functions, and DB schema.
 * All fields are derived from what is ACTUALLY detected in the project —
 * no Supabase or any other technology is assumed.
 */
export function analyzeDeployment(projectRoot: string, techStack?: TechStack): DeploymentKnowledge {
  const pipelines = detectDeploymentPipelines(projectRoot);
  const database = detectPrimaryDatabase(projectRoot, techStack);
  const migrationDir = detectMigrationDir(projectRoot, database);
  const serverlessFunctionDir = detectServerlessFunctionDir(projectRoot, database);
  const serviceDirs = detectServiceDirs(projectRoot);
  const pendingMigrations = detectPendingMigrations(projectRoot, migrationDir);

  // RLS and SECURITY DEFINER only meaningful for Supabase/raw PostgreSQL
  const rlsPolicies =
    database === 'supabase' && migrationDir ? extractRlsPolicies(projectRoot, migrationDir) : {};
  const securityDefinerFunctions =
    database === 'supabase' && migrationDir
      ? extractSecurityDefinerFunctions(projectRoot, migrationDir)
      : [];

  const dbTables = extractTableColumns(projectRoot, migrationDir, database);
  const edgeFunctions = serverlessFunctionDir
    ? detectServerlessFunctions(projectRoot, serverlessFunctionDir)
    : [];

  return {
    generatedAt: new Date().toISOString(),
    database,
    pipelines,
    pendingMigrations,
    migrationDir,
    serviceDirs,
    serverlessFunctionDir,
    dbTables,
    rlsPolicies,
    securityDefinerFunctions,
    edgeFunctions,
    summary: buildDeploymentSummary(
      database,
      pipelines,
      pendingMigrations,
      rlsPolicies,
      securityDefinerFunctions,
      dbTables,
      edgeFunctions
    ),
  };
}

// ============ Database & Infrastructure Detection ============

/** Determine the primary database technology from the tech stack or filesystem. */
function detectPrimaryDatabase(projectRoot: string, techStack?: TechStack): string {
  if (techStack?.databases.length) {
    const dbs = techStack.databases.map((d) => d.toLowerCase());
    for (const db of [
      'supabase',
      'prisma',
      'drizzle',
      'mongodb',
      'firebase',
      'planetscale',
      'turso',
      'neon',
      'postgres',
      'postgresql',
      'mysql',
      'sqlite',
    ]) {
      if (dbs.some((d) => d.includes(db))) return db === 'postgresql' ? 'postgres' : db;
    }
    return techStack.databases[0].toLowerCase();
  }
  // Filesystem fallback
  if (fs.existsSync(path.join(projectRoot, 'supabase'))) return 'supabase';
  if (
    fs.existsSync(path.join(projectRoot, 'prisma', 'schema.prisma')) ||
    fs.existsSync(path.join(projectRoot, 'schema.prisma'))
  )
    return 'prisma';
  if (
    fs.existsSync(path.join(projectRoot, 'drizzle.config.ts')) ||
    fs.existsSync(path.join(projectRoot, 'drizzle.config.js'))
  )
    return 'drizzle';
  return 'none';
}

/** Locate the migration directory relative to projectRoot. */
function detectMigrationDir(projectRoot: string, database: string): string | null {
  const candidates: string[] = [];
  if (database === 'supabase') candidates.push('supabase/migrations');
  if (database === 'prisma') candidates.push('prisma/migrations');
  if (database === 'drizzle') candidates.push('drizzle', 'db/migrations', 'migrations');
  if (database === 'rails') candidates.push('db/migrate');
  // Generic fallbacks
  candidates.push(
    'migrations',
    'db/migrations',
    'database/migrations',
    'schema/migrations',
    'sql/migrations'
  );
  for (const c of candidates) {
    if (fs.existsSync(path.join(projectRoot, c))) return c;
  }
  return null;
}

/** Locate the serverless/edge function directory relative to projectRoot. */
function detectServerlessFunctionDir(projectRoot: string, database: string): string | null {
  // Supabase edge functions have priority
  if (database === 'supabase') {
    if (fs.existsSync(path.join(projectRoot, 'supabase', 'functions'))) return 'supabase/functions';
  }
  // Vercel/Next.js API routes
  for (const p of ['pages/api', 'app/api']) {
    if (fs.existsSync(path.join(projectRoot, ...p.split('/')))) return p;
  }
  for (const c of ['netlify/functions', 'functions', 'lambdas', 'handlers', 'api']) {
    if (fs.existsSync(path.join(projectRoot, c))) return c;
  }
  return null;
}

/** Detect sub-service directories (microservices) that need independent deployment. */
function detectServiceDirs(
  projectRoot: string
): Array<{ name: string; path: string; deployCmd: string }> {
  const services: Array<{ name: string; path: string; deployCmd: string }> = [];
  const SKIP = new Set([
    'node_modules',
    '.git',
    'src',
    'dist',
    'build',
    '.next',
    'coverage',
    'public',
    'static',
    'assets',
    'supabase',
    'prisma',
    'migrations',
    '.github',
    '.vscode',
    'docs',
    'test',
    'tests',
    '__tests__',
    'scripts',
    'config',
  ]);
  try {
    const entries = fs.readdirSync(projectRoot, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isDirectory() || SKIP.has(entry.name) || entry.name.startsWith('.')) continue;
      const dirPath = path.join(projectRoot, entry.name);
      const hasDockerfile = fs.existsSync(path.join(dirPath, 'Dockerfile'));
      const hasPackageJson = fs.existsSync(path.join(dirPath, 'package.json'));
      const hasPyProject =
        fs.existsSync(path.join(dirPath, 'requirements.txt')) ||
        fs.existsSync(path.join(dirPath, 'pyproject.toml'));
      if (!hasDockerfile && !hasPackageJson && !hasPyProject) continue;

      let deployCmd = '';
      if (hasDockerfile) {
        if (fs.existsSync(path.join(dirPath, 'deploy.bat')))
          deployCmd = `${entry.name}\\deploy.bat`;
        else if (fs.existsSync(path.join(dirPath, 'deploy.sh')))
          deployCmd = `cd ${entry.name} && ./deploy.sh`;
        else if (fs.existsSync(path.join(dirPath, 'Makefile')))
          deployCmd = `cd ${entry.name} && make deploy`;
        else
          deployCmd = `docker build -t ${entry.name} ${entry.name}/ && docker push <registry>/${entry.name}`;
      } else if (hasPackageJson) {
        try {
          const pkg = JSON.parse(fs.readFileSync(path.join(dirPath, 'package.json'), 'utf-8'));
          deployCmd = pkg.scripts?.deploy
            ? `cd ${entry.name} && npm run deploy`
            : `cd ${entry.name} && npm run build`;
        } catch {
          deployCmd = `cd ${entry.name} && npm run deploy`;
        }
      } else if (hasPyProject) {
        deployCmd = `cd ${entry.name} && pip install -r requirements.txt && python main.py`;
      }
      services.push({ name: entry.name, path: entry.name, deployCmd });
    }
  } catch {
    /* ignore */
  }
  return services;
}

/** Detect all serverless/edge functions in a directory (generic — handles Supabase, Netlify, Vercel, etc.). */
function detectServerlessFunctions(projectRoot: string, fnDir: string): string[] {
  const fullDir = path.join(projectRoot, fnDir);
  if (!fs.existsSync(fullDir)) return [];
  const functions: string[] = [];
  try {
    const entries = fs.readdirSync(fullDir, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.name.startsWith('.') || entry.name.startsWith('_')) continue;
      if (entry.isDirectory()) {
        // Supabase edge function: dir/index.ts; also count any sub-dirs
        const hasIndex =
          fs.existsSync(path.join(fullDir, entry.name, 'index.ts')) ||
          fs.existsSync(path.join(fullDir, entry.name, 'index.js'));
        if (hasIndex) functions.push(entry.name);
      } else if (/\.(ts|js|py|go|rb)$/.test(entry.name)) {
        // Flat file functions (Netlify, Vercel, Lambda)
        functions.push(entry.name.replace(/\.(ts|js|py|go|rb)$/, ''));
      }
    }
  } catch {
    /* ignore */
  }
  return functions;
}

// ============ Codebase Analysis Functions ============

/** Auto-detect source root directory (src, app, lib, or project root). */
function detectSrcRoot(projectRoot: string): string {
  for (const candidate of ['src', 'app', 'lib', 'source']) {
    const full = path.join(projectRoot, candidate);
    if (fs.existsSync(full)) return full;
  }
  return projectRoot;
}

function scanDirectoryTree(projectRoot: string, srcRoot: string): string {
  const lines: string[] = ['Project Structure:'];
  const srcLabel = path.relative(projectRoot, srcRoot) || '.';

  // Scan all subdirectories of the detected source root
  try {
    const entries = fs.readdirSync(srcRoot, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      if (entry.name.startsWith('.') || entry.name === 'node_modules' || entry.name === '__tests__')
        continue;
      const fullDir = path.join(srcRoot, entry.name);
      try {
        const files = fs
          .readdirSync(fullDir)
          .filter((f) => !f.startsWith('.') && f !== 'node_modules');
        lines.push(
          `  ${srcLabel}/${entry.name}/ (${files.length} files${files.length <= 6 ? ': ' + files.join(', ') : ''})`
        );
      } catch {
        continue;
      }
    }
  } catch {
    /* ignore */
  }

  // Supabase functions
  const fnDir = path.join(projectRoot, 'supabase/functions');
  if (fs.existsSync(fnDir)) {
    try {
      const fns = fs.readdirSync(fnDir).filter((f) => !f.startsWith('.') && !f.startsWith('_'));
      if (fns.length > 0) lines.push(`  supabase/functions/ (${fns.length}: ${fns.join(', ')})`);
    } catch {
      /* ignore */
    }
  }

  // Other notable top-level dirs
  for (const dir of ['video-service', 'packages', 'apps', 'services', 'functions', 'workers']) {
    if (fs.existsSync(path.join(projectRoot, dir))) {
      lines.push(`  ${dir}/ (detected)`);
    }
  }

  return lines.join('\n');
}

function extractContextExports(contextDir: string): string {
  if (!fs.existsSync(contextDir)) return '';
  const lines: string[] = ['React Contexts:'];

  try {
    const files = fs.readdirSync(contextDir).filter((f) => f.endsWith('.tsx') || f.endsWith('.ts'));
    for (const file of files) {
      const content = fs.readFileSync(path.join(contextDir, file), 'utf-8');
      const exports = content.match(/export (?:function|const|type|interface) (\w+)/g) || [];
      const names = exports.map((e) => e.replace(/export (?:function|const|type|interface) /, ''));
      const name = file.replace(/\.tsx?$/, '');
      lines.push(`  ${name}: exports ${names.join(', ')}`);
    }
  } catch {
    /* ignore */
  }

  return lines.join('\n');
}

function extractServiceInventory(servicesDir: string): string {
  if (!fs.existsSync(servicesDir)) return '';
  const lines: string[] = ['Services:'];

  try {
    const files = fs
      .readdirSync(servicesDir)
      .filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts'));
    for (const file of files) {
      const content = fs.readFileSync(path.join(servicesDir, file), 'utf-8');
      const exports = content.match(/export (?:async )?(?:function|const|class) (\w+)/g) || [];
      const names = exports.map((e) =>
        e.replace(/export (?:async )?(?:function|const|class) /, '')
      );
      const name = file.replace(/\.ts$/, '');
      if (names.length > 0) {
        lines.push(`  ${name}: ${names.slice(0, 6).join(', ')}${names.length > 6 ? '...' : ''}`);
      } else {
        lines.push(`  ${name}`);
      }
    }
  } catch {
    /* ignore */
  }

  return lines.join('\n');
}

function extractComponentList(componentsDir: string): string {
  if (!fs.existsSync(componentsDir)) return '';

  try {
    const files = fs.readdirSync(componentsDir).filter((f) => f.endsWith('.tsx'));
    return `Components (${files.length}): ${files.map((f) => f.replace('.tsx', '')).join(', ')}`;
  } catch {
    return '';
  }
}

function extractSupabaseSchema(projectRoot: string): string {
  const migrationsDir = path.join(projectRoot, 'supabase/migrations');
  if (!fs.existsSync(migrationsDir)) return '';

  const tables: string[] = [];

  try {
    const sqlFiles = fs
      .readdirSync(migrationsDir)
      .filter((f) => f.endsWith('.sql'))
      .sort();

    for (const file of sqlFiles) {
      const content = fs.readFileSync(path.join(migrationsDir, file), 'utf-8');
      const matches = content.matchAll(/CREATE TABLE (?:IF NOT EXISTS )?(?:public\.)?(\w+)/gi);
      for (const match of matches) {
        const tableName = match[1];
        if (!tables.includes(tableName)) {
          tables.push(tableName);
        }
      }
    }
  } catch {
    /* ignore */
  }

  if (tables.length === 0) return '';
  return `Supabase Tables (${tables.length}): ${tables.join(', ')}`;
}

function extractValidationSchemas(validationDir: string): string {
  if (!fs.existsSync(validationDir)) return '';

  try {
    const files = fs.readdirSync(validationDir).filter((f) => f.endsWith('.ts'));
    const schemas: string[] = [];
    for (const file of files) {
      const content = fs.readFileSync(path.join(validationDir, file), 'utf-8');
      const matches = content.match(/export const (\w+Schema)/g) || [];
      for (const m of matches) {
        schemas.push(m.replace('export const ', ''));
      }
    }
    if (schemas.length === 0) return '';
    return `Zod Schemas: ${schemas.join(', ')}`;
  } catch {
    return '';
  }
}

/**
 * Build a map of component name → files that import it.
 * Scanned once per run and cached in CodebaseKnowledge so the deployment
 * verifier can check for orphaned components without re-scanning.
 */
function buildComponentImportMap(projectRoot: string, srcRoot: string): Record<string, string[]> {
  const componentsDir = path.join(srcRoot, 'components');
  if (!fs.existsSync(componentsDir)) return {};

  const importMap: Record<string, string[]> = {};

  // Collect all component names (top-level .tsx files, excluding tests)
  let componentNames: string[];
  try {
    componentNames = fs
      .readdirSync(componentsDir)
      .filter((f) => f.endsWith('.tsx') && !f.includes('.test.'))
      .map((f) => f.replace('.tsx', ''));
  } catch {
    return {};
  }

  for (const name of componentNames) {
    importMap[name] = [];
  }

  // Collect all source files to search for imports
  const srcDir = path.join(projectRoot, 'src');
  const allFiles = collectTsFiles(srcDir);

  for (const filePath of allFiles) {
    // Skip test files
    if (filePath.includes('__tests__') || filePath.includes('.test.')) continue;

    let content: string;
    try {
      content = fs.readFileSync(filePath, 'utf-8');
    } catch {
      continue;
    }

    for (const name of componentNames) {
      const componentFilePath = path.join(componentsDir, `${name}.tsx`);
      if (filePath === componentFilePath) continue; // Skip self

      // Check for import of this component (static or dynamic)
      const importPattern = new RegExp(
        `(?:import\\s+.*from\\s+['"].*\\/?${name}['"])|(?:import\\s*\\(\\s*['"].*\\/?${name}['"]\\s*\\))`
      );
      if (importPattern.test(content)) {
        const relativePath = path.relative(projectRoot, filePath).replace(/\\/g, '/');
        importMap[name].push(relativePath);
      }
    }
  }

  return importMap;
}

/**
 * Recursively collect all .ts/.tsx files under a directory.
 */
function collectTsFiles(dir: string): string[] {
  const results: string[] = [];
  if (!fs.existsSync(dir)) return results;

  try {
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    for (const entry of entries) {
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name === 'node_modules' || entry.name === '.git') continue;
        results.push(...collectTsFiles(fullPath));
      } else if (entry.name.endsWith('.ts') || entry.name.endsWith('.tsx')) {
        results.push(fullPath);
      }
    }
  } catch {
    /* ignore */
  }

  return results;
}

/**
 * Build a prompt section showing which components are rendered where.
 * Highlights orphaned components so the agent knows to wire them in.
 */
function buildComponentTreeSection(componentImports: Record<string, string[]>): string {
  const entries = Object.entries(componentImports);
  if (entries.length === 0) return '';

  const orphaned = entries.filter(([, importers]) => importers.length === 0).map(([name]) => name);
  const rendered = entries
    .filter(([, importers]) => importers.length > 0)
    .map(([name, importers]) => `  ${name} ← ${importers.join(', ')}`);

  const lines: string[] = ['Component Render Tree:'];
  lines.push(...rendered);

  if (orphaned.length > 0) {
    lines.push(`  ORPHANED (not imported anywhere): ${orphaned.join(', ')}`);
  }

  return lines.join('\n');
}

// ============ Deployment Analysis Functions ============

interface PipelineInfo {
  name: string;
  type: 'auto' | 'manual';
  trigger: string;
  target: string;
  details: string;
}

function detectDeploymentPipelines(projectRoot: string): PipelineInfo[] {
  const pipelines: PipelineInfo[] = [];

  // ── Vercel ──
  if (fs.existsSync(path.join(projectRoot, 'vercel.json'))) {
    pipelines.push({
      name: 'Vercel',
      type: 'auto',
      trigger: 'git push to main branch',
      target: 'Vercel',
      details: 'Auto-deploys on push/merge to main. PR previews generated automatically.',
    });
  }

  // ── Netlify ──
  if (
    fs.existsSync(path.join(projectRoot, 'netlify.toml')) ||
    fs.existsSync(path.join(projectRoot, '_redirects'))
  ) {
    pipelines.push({
      name: 'Netlify',
      type: 'auto',
      trigger: 'git push to main branch',
      target: 'Netlify',
      details: 'Auto-deploys on push/merge to main. Deploy previews on PRs.',
    });
  }

  // ── Render ──
  if (fs.existsSync(path.join(projectRoot, 'render.yaml'))) {
    pipelines.push({
      name: 'Render',
      type: 'auto',
      trigger: 'git push to main branch',
      target: 'Render',
      details: 'Auto-deploys services defined in render.yaml on push to main.',
    });
  }

  // ── Railway ──
  if (fs.existsSync(path.join(projectRoot, 'railway.toml'))) {
    pipelines.push({
      name: 'Railway',
      type: 'auto',
      trigger: 'git push to main branch',
      target: 'Railway',
      details: 'Auto-deploys on push. Manages environment variables and databases.',
    });
  }

  // ── Fly.io ──
  if (fs.existsSync(path.join(projectRoot, 'fly.toml'))) {
    pipelines.push({
      name: 'Fly.io',
      type: 'manual',
      trigger: 'Manual: fly deploy',
      target: 'Fly.io',
      details: 'Deploy via `fly deploy`. Dockerfile required.',
    });
  }

  // ── Google Cloud Run (detect cloudbuild.yaml or deploy scripts) ──
  if (
    fs.existsSync(path.join(projectRoot, 'cloudbuild.yaml')) ||
    fs.existsSync(path.join(projectRoot, 'deploy-to-cloud-run.sh')) ||
    findFileRecursive(projectRoot, 'cloudbuild.yaml', 2)
  ) {
    pipelines.push({
      name: 'Google Cloud Run',
      type: 'manual',
      trigger: 'Manual: gcloud builds submit or Cloud Build trigger',
      target: 'Google Cloud Run',
      details: 'Container-based deployment. Manual build+deploy or Cloud Build trigger.',
    });
  }

  // ── AWS (Amplify / Elastic Beanstalk / CDK) ──
  if (fs.existsSync(path.join(projectRoot, 'amplify'))) {
    pipelines.push({
      name: 'AWS Amplify',
      type: 'auto',
      trigger: 'git push to configured branch',
      target: 'AWS Amplify',
      details: 'Auto-deploys via Amplify CI. Backend resources deployed via CloudFormation.',
    });
  }
  if (fs.existsSync(path.join(projectRoot, 'cdk.json'))) {
    pipelines.push({
      name: 'AWS CDK',
      type: 'manual',
      trigger: 'Manual: cdk deploy',
      target: 'AWS',
      details: 'Infrastructure as code. Run `cdk deploy` to apply changes.',
    });
  }

  // ── Heroku ──
  if (fs.existsSync(path.join(projectRoot, 'Procfile'))) {
    pipelines.push({
      name: 'Heroku',
      type: 'auto',
      trigger: 'git push heroku main',
      target: 'Heroku',
      details: 'Deploy via `git push heroku main` or GitHub auto-deploy.',
    });
  }

  // ── GitHub Actions (generic CI/CD) ──
  const ghWorkflows = path.join(projectRoot, '.github', 'workflows');
  if (fs.existsSync(ghWorkflows)) {
    try {
      const workflows = fs
        .readdirSync(ghWorkflows)
        .filter((f) => f.endsWith('.yml') || f.endsWith('.yaml'));
      if (workflows.length > 0) {
        pipelines.push({
          name: 'GitHub Actions',
          type: 'auto',
          trigger: 'git push / PR merge (per workflow triggers)',
          target: 'Defined in workflow files',
          details: `Workflows: ${workflows.join(', ')}`,
        });
      }
    } catch {
      /* ignore */
    }
  }

  // ── Supabase Migrations ──
  const migrationsDir = path.join(projectRoot, 'supabase/migrations');
  if (fs.existsSync(migrationsDir)) {
    pipelines.push({
      name: 'Supabase Database',
      type: 'manual',
      trigger: 'Manual: supabase db push or Dashboard SQL Editor',
      target: 'Supabase PostgreSQL',
      details: 'Migration files in supabase/migrations/ are NOT auto-applied. Run manually.',
    });
  }

  // ── Supabase Edge Functions ──
  const fnDir = path.join(projectRoot, 'supabase/functions');
  if (fs.existsSync(fnDir)) {
    try {
      const fns = fs.readdirSync(fnDir).filter((f) => !f.startsWith('.') && !f.startsWith('_'));
      if (fns.length > 0) {
        pipelines.push({
          name: 'Supabase Edge Functions',
          type: 'manual',
          trigger: 'Manual: supabase functions deploy <name>',
          target: 'Supabase Edge Runtime',
          details: `Functions: ${fns.join(', ')}. Deploy individually after changes.`,
        });
      }
    } catch {
      /* ignore */
    }
  }

  // ── Docker Compose ──
  if (
    fs.existsSync(path.join(projectRoot, 'docker-compose.yml')) ||
    fs.existsSync(path.join(projectRoot, 'docker-compose.yaml'))
  ) {
    pipelines.push({
      name: 'Docker Compose',
      type: 'manual',
      trigger: 'Manual: docker compose up -d',
      target: 'Local or self-hosted',
      details: 'Multi-container setup via Docker Compose. Deploy with `docker compose up -d`.',
    });
  }

  return pipelines;
}

/** Look for a file within maxDepth levels below projectRoot. */
function findFileRecursive(dir: string, filename: string, maxDepth: number): boolean {
  if (maxDepth <= 0) return false;
  try {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === filename) return true;
      if (entry.isDirectory() && entry.name !== 'node_modules' && entry.name !== '.git') {
        if (findFileRecursive(path.join(dir, entry.name), filename, maxDepth - 1)) return true;
      }
    }
  } catch {
    /* ignore */
  }
  return false;
}

/**
 * Detect migration files that exist on disk but may not have been applied.
 * Uses the detected migrationDir — works for any migration format.
 */
function detectPendingMigrations(projectRoot: string, migrationDir: string | null): string[] {
  if (!migrationDir) return [];
  const migrationsDir = path.join(projectRoot, migrationDir);
  if (!fs.existsSync(migrationsDir)) return [];

  const pending: string[] = [];

  try {
    const files = fs
      .readdirSync(migrationsDir)
      .filter((f) => f.endsWith('.sql'))
      .sort();

    for (const file of files) {
      const content = fs.readFileSync(path.join(migrationsDir, file), 'utf-8');
      // Flag migrations that contain schema-altering statements
      const hasAlterTable = /ALTER TABLE/i.test(content);
      const hasCreateTable = /CREATE TABLE/i.test(content);
      const hasCreatePolicy = /CREATE POLICY/i.test(content);
      const hasDropPolicy = /DROP POLICY/i.test(content);
      const hasCreateFunction = /CREATE (?:OR REPLACE )?FUNCTION/i.test(content);

      const operations: string[] = [];
      if (hasCreateTable) operations.push('CREATE TABLE');
      if (hasAlterTable) operations.push('ALTER TABLE');
      if (hasCreatePolicy) operations.push('CREATE POLICY');
      if (hasDropPolicy) operations.push('DROP POLICY');
      if (hasCreateFunction) operations.push('CREATE FUNCTION');

      if (operations.length > 0) {
        pending.push(`${file} [${operations.join(', ')}]`);
      }
    }
  } catch {
    /* ignore */
  }

  return pending;
}

/**
 * Extract RLS policies from SQL migrations (Supabase/PostgreSQL only).
 */
function extractRlsPolicies(projectRoot: string, migrationDir: string): Record<string, string[]> {
  const migrationsDir = path.join(projectRoot, migrationDir);
  if (!fs.existsSync(migrationsDir)) return {};

  const policies: Record<string, string[]> = {};

  try {
    const files = fs
      .readdirSync(migrationsDir)
      .filter((f) => f.endsWith('.sql'))
      .sort();

    for (const file of files) {
      const content = fs.readFileSync(path.join(migrationsDir, file), 'utf-8');

      // Extract CREATE POLICY statements
      const createMatches = content.matchAll(
        /CREATE POLICY\s+"([^"]+)"\s+ON\s+(?:public\.)?(\w+)\s+FOR\s+(\w+)/gi
      );
      for (const match of createMatches) {
        const [, policyName, tableName, operation] = match;
        if (!policies[tableName]) policies[tableName] = [];
        policies[tableName].push(`${operation}: "${policyName}"`);
      }

      // Track DROP POLICY to remove stale entries
      const dropMatches = content.matchAll(
        /DROP POLICY\s+(?:IF EXISTS\s+)?"([^"]+)"\s+ON\s+(?:public\.)?(\w+)/gi
      );
      for (const match of dropMatches) {
        const [, policyName, tableName] = match;
        if (policies[tableName]) {
          policies[tableName] = policies[tableName].filter((p) => !p.includes(`"${policyName}"`));
        }
      }
    }
  } catch {
    /* ignore */
  }

  return policies;
}

/**
 * Extract SECURITY DEFINER functions from SQL migrations (Supabase/PostgreSQL only).
 */
function extractSecurityDefinerFunctions(projectRoot: string, migrationDir: string): string[] {
  const migrationsDir = path.join(projectRoot, migrationDir);
  if (!fs.existsSync(migrationsDir)) return [];

  const functions: string[] = [];

  try {
    const files = fs
      .readdirSync(migrationsDir)
      .filter((f) => f.endsWith('.sql'))
      .sort();

    for (const file of files) {
      const content = fs.readFileSync(path.join(migrationsDir, file), 'utf-8');

      // Find SECURITY DEFINER functions
      const matches = content.matchAll(
        /CREATE\s+(?:OR\s+REPLACE\s+)?FUNCTION\s+(\w+)\s*\(([^)]*)\)[\s\S]*?SECURITY\s+DEFINER/gi
      );
      for (const match of matches) {
        const funcName = match[1];
        const params = match[2].trim();
        const paramTypes = params
          ? params
              .split(',')
              .map((p) => p.trim().split(/\s+/).pop())
              .join(', ')
          : '';
        functions.push(`${funcName}(${paramTypes}) — use via .rpc('${funcName}')`);
      }
    }
  } catch {
    /* ignore */
  }

  return functions;
}

/**
 * Extract table/model columns from the database schema.
 * - SQL migrations (Supabase, Postgres, raw SQL): parse CREATE TABLE / ALTER TABLE
 * - Prisma: parse prisma/schema.prisma model blocks
 * - Other databases: return empty (no schema to extract)
 */
function extractTableColumns(
  projectRoot: string,
  migrationDir: string | null,
  database: string
): Record<string, string[]> {
  // Prisma: parse the schema file instead of migrations
  if (database === 'prisma') {
    return extractPrismaModels(projectRoot);
  }

  if (!migrationDir) return {};
  const migrationsDir = path.join(projectRoot, migrationDir);
  if (!fs.existsSync(migrationsDir)) return {};

  const tables: Record<string, string[]> = {};

  try {
    const files = fs
      .readdirSync(migrationsDir)
      .filter((f) => f.endsWith('.sql'))
      .sort();

    for (const file of files) {
      const content = fs.readFileSync(path.join(migrationsDir, file), 'utf-8');

      // Extract columns from CREATE TABLE
      const createMatches = content.matchAll(
        /CREATE TABLE\s+(?:IF NOT EXISTS\s+)?(?:public\.)?(\w+)\s*\(([\s\S]*?)\);/gi
      );
      for (const match of createMatches) {
        const tableName = match[1];
        const body = match[2];
        const columns = body
          .split('\n')
          .map((line) => line.trim())
          .filter(
            (line) =>
              line &&
              !line.startsWith('--') &&
              !line.startsWith('CONSTRAINT') &&
              !line.startsWith('PRIMARY') &&
              !line.startsWith('FOREIGN') &&
              !line.startsWith('UNIQUE') &&
              !line.startsWith('CHECK')
          )
          .map((line) => {
            const colMatch = line.match(
              /^(\w+)\s+(\w+[\w\s[\]]*?)(?:\s+(?:NOT NULL|NULL|DEFAULT|PRIMARY|REFERENCES|UNIQUE|CHECK)|\s*,?\s*$)/i
            );
            return colMatch ? `${colMatch[1]} (${colMatch[2].trim()})` : null;
          })
          .filter(Boolean) as string[];

        if (columns.length > 0) {
          tables[tableName] = columns;
        }
      }

      // Extract columns from ALTER TABLE ADD COLUMN
      const alterMatches = content.matchAll(
        /ALTER TABLE\s+(?:public\.)?(\w+)\s+ADD COLUMN\s+(?:IF NOT EXISTS\s+)?(\w+)\s+(\w+)/gi
      );
      for (const match of alterMatches) {
        const [, tableName, colName, colType] = match;
        if (!tables[tableName]) tables[tableName] = [];
        tables[tableName].push(`${colName} (${colType}) [added later]`);
      }
    }
  } catch {
    /* ignore */
  }

  return tables;
}

/**
 * Extract Prisma model fields from prisma/schema.prisma.
 * Returns model names (lowercased to match table naming convention) → field list.
 */
function extractPrismaModels(projectRoot: string): Record<string, string[]> {
  const candidates = [
    path.join(projectRoot, 'prisma', 'schema.prisma'),
    path.join(projectRoot, 'schema.prisma'),
  ];
  let schemaContent = '';
  for (const c of candidates) {
    if (fs.existsSync(c)) {
      try {
        schemaContent = fs.readFileSync(c, 'utf-8');
        break;
      } catch {
        /* ignore */
      }
    }
  }
  if (!schemaContent) return {};

  const models: Record<string, string[]> = {};
  const modelMatches = schemaContent.matchAll(/model\s+(\w+)\s*\{([^}]+)\}/g);
  for (const match of modelMatches) {
    const modelName = match[1];
    const body = match[2];
    const fields = body
      .split('\n')
      .map((l) => l.trim())
      .filter((l) => l && !l.startsWith('//') && !l.startsWith('@@') && !l.startsWith('@'))
      .map((l) => {
        const parts = l.split(/\s+/);
        return parts.length >= 2 ? `${parts[0]} (${parts[1]})` : null;
      })
      .filter(Boolean) as string[];
    if (fields.length > 0) models[modelName] = fields;
  }
  return models;
}

/**
 * @deprecated Replaced by detectServerlessFunctions(). Kept so any direct callers don't break.
 */
function detectEdgeFunctions(projectRoot: string): string[] {
  const fnDir = path.join(projectRoot, 'supabase/functions');
  if (!fs.existsSync(fnDir)) return [];

  const functions: string[] = [];

  try {
    const dirs = fs
      .readdirSync(fnDir, { withFileTypes: true })
      .filter((d) => d.isDirectory() && !d.name.startsWith('.') && !d.name.startsWith('_'));

    for (const dir of dirs) {
      const indexPath = path.join(fnDir, dir.name, 'index.ts');
      if (fs.existsSync(indexPath)) {
        functions.push(dir.name);
      }
    }
  } catch {
    /* ignore */
  }

  return functions;
}

// ============ Summary Builder ============

function buildDeploymentSummary(
  database: string,
  pipelines: PipelineInfo[],
  _pendingMigrations: string[],
  rlsPolicies: Record<string, string[]>,
  securityDefinerFunctions: string[],
  dbTables: Record<string, string[]>,
  edgeFunctions: string[]
): string {
  const lines: string[] = [];

  // Deployment pipelines
  lines.push('Deployment Pipelines:');
  for (const p of pipelines) {
    lines.push(`  ${p.name} [${p.type.toUpperCase()}]: ${p.trigger}`);
  }

  // Tables / models
  const tableNames = Object.keys(dbTables);
  if (tableNames.length > 0) {
    lines.push(`\nDB Tables (${database}, ${tableNames.length}): ${tableNames.join(', ')}`);
  }

  // RLS-protected tables (Supabase/PostgreSQL only)
  const rlsTables = Object.keys(rlsPolicies);
  if (rlsTables.length > 0) {
    lines.push(`\nRLS-protected tables: ${rlsTables.join(', ')}`);
  }

  // SECURITY DEFINER functions (Supabase/PostgreSQL only)
  if (securityDefinerFunctions.length > 0) {
    lines.push('\nSECURITY DEFINER functions (use .rpc() instead of direct table access):');
    for (const fn of securityDefinerFunctions) {
      lines.push(`  ${fn}`);
    }
  }

  // Serverless/edge functions
  if (edgeFunctions.length > 0) {
    lines.push(`\nServerless Functions: ${edgeFunctions.join(', ')}`);
  }

  return lines.join('\n');
}
