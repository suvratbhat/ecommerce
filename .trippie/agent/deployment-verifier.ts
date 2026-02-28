import fs from 'fs';
import path from 'path';
import { execSync } from 'child_process';
import type {
  RoadmapFeature,
  AgentConfig,
  ProjectKnowledge,
  VerificationCheck,
  VerificationResult,
} from './types.js';

/**
 * Post-implementation verification that catches "code works locally but fails in production".
 * All checks are driven by ProjectKnowledge — nothing is hardcoded.
 *
 * What it checks (only when the relevant infrastructure was detected):
 * 1. New migration files that need manual application (any database with migrationDir)
 * 2. Code referencing DB columns that don't exist in the schema (SQL-only)
 * 3. Direct inserts on RLS-protected tables without matching INSERT policies (Supabase only)
 * 4. Changes to detected service directories requiring redeployment
 * 5. Changes to serverless function directory requiring deployment
 * 6. Supabase .from().insert() that should use .rpc() for SECURITY DEFINER tables
 * 7. New component files that are never imported/rendered anywhere
 */
export function verifyDeploymentReadiness(
  feature: RoadmapFeature,
  config: AgentConfig,
  projectKnowledge: ProjectKnowledge
): VerificationResult {
  const { deployment, codebase: codebaseKnowledge, architecture } = projectKnowledge;
  const checks: VerificationCheck[] = [];

  const changedFiles = getChangedFiles(config.projectRoot);

  checks.push(...checkNewMigrations(changedFiles, config.projectRoot, deployment.migrationDir));
  checks.push(...checkColumnReferences(changedFiles, config.projectRoot, deployment));
  checks.push(...checkRlsCompliance(changedFiles, config.projectRoot, deployment));
  checks.push(...checkServiceDirChanges(changedFiles, deployment.serviceDirs));
  checks.push(...checkServerlessFunctionChanges(changedFiles, deployment));
  checks.push(...checkSecurityDefinerUsage(changedFiles, config.projectRoot, deployment));
  checks.push(
    ...checkOrphanedComponents(
      changedFiles,
      config.projectRoot,
      architecture.srcDir,
      codebaseKnowledge
    )
  );

  const allPassed = checks.every((c) => c.status === 'pass' || c.status === 'skipped');
  const manualActions = checks.filter((c) => c.requiredAction).map((c) => c.requiredAction!);

  return { allPassed, checks, manualActions };
}

/**
 * Get files changed since the last commit (unstaged + staged + untracked).
 */
function getChangedFiles(projectRoot: string): string[] {
  try {
    const status = execSync('git status --porcelain', {
      cwd: projectRoot,
      encoding: 'utf-8',
      timeout: 10_000,
    });
    return status
      .split('\n')
      .filter(Boolean)
      .map((line) => line.substring(3).trim())
      .map((f) => (f.includes(' -> ') ? f.split(' -> ')[1] : f));
  } catch {
    return [];
  }
}

/**
 * Check 1: New migration files were created and need manual application.
 * Works for any migrationDir (Supabase SQL, Prisma, Drizzle, Rails, etc.).
 */
function checkNewMigrations(
  changedFiles: string[],
  _projectRoot: string,
  migrationDir: string | null
): VerificationCheck[] {
  if (!migrationDir) {
    return [
      { name: 'New migrations', status: 'skipped', message: 'No migration directory detected.' },
    ];
  }

  const normalizedDir = migrationDir.replace(/\\/g, '/');
  const newMigrations = changedFiles.filter(
    (f) => f.startsWith(normalizedDir + '/') && !f.endsWith('/')
  );

  if (newMigrations.length === 0) {
    return [{ name: 'New migrations', status: 'pass', message: 'No new migration files created.' }];
  }

  return newMigrations.map((migration) => {
    const fullPath = path.join(_projectRoot, migration);
    let description = migration;
    if (fs.existsSync(fullPath)) {
      const content = fs.readFileSync(fullPath, 'utf-8');
      const ops: string[] = [];
      if (/CREATE TABLE/i.test(content)) ops.push('CREATE TABLE');
      if (/ALTER TABLE/i.test(content)) ops.push('ALTER TABLE');
      if (/CREATE POLICY/i.test(content)) ops.push('CREATE POLICY');
      if (/DROP POLICY/i.test(content)) ops.push('DROP POLICY');
      if (/CREATE (?:OR REPLACE )?FUNCTION/i.test(content)) ops.push('CREATE FUNCTION');
      if (ops.length > 0) description += ` [${ops.join(', ')}]`;
    }
    return {
      name: `Migration: ${path.basename(migration)}`,
      status: 'warning' as const,
      message: `New migration created: ${description}. Must be applied to the database.`,
      requiredAction: `Apply migration: ${migration}`,
    };
  });
}

/**
 * Check 2: Code references DB columns/fields that don't exist in the detected schema.
 * Only runs for SQL databases (Supabase, Postgres) where schema is extracted from migrations.
 * Skipped for Prisma (schema is in schema.prisma), MongoDB (schemaless), and others.
 */
function checkColumnReferences(
  changedFiles: string[],
  projectRoot: string,
  deployment: ProjectKnowledge['deployment']
): VerificationCheck[] {
  // Only meaningful for Supabase/raw SQL where we have .from('table').insert() patterns
  if (deployment.database !== 'supabase' && deployment.database !== 'postgres') {
    return [
      {
        name: 'Column references',
        status: 'skipped',
        message: `Column check not applicable for ${deployment.database || 'unknown'} database.`,
      },
    ];
  }

  const checks: VerificationCheck[] = [];
  const knownColumns = new Set<string>();
  for (const [table, columns] of Object.entries(deployment.dbTables)) {
    for (const col of columns) {
      knownColumns.add(`${table}.${col.split(' ')[0]}`);
    }
  }

  const sourceFiles = changedFiles.filter(
    (f) =>
      (f.endsWith('.ts') || f.endsWith('.tsx')) &&
      !f.includes('__tests__') &&
      !f.includes('node_modules') &&
      !f.startsWith('agent/')
  );

  const NON_COLUMN_NAMES = new Set([
    'const',
    'let',
    'var',
    'return',
    'if',
    'else',
    'true',
    'false',
    'context',
    'message',
    'error',
    'details',
    'stack',
    'code',
    'name',
    'type',
    'data',
    'key',
    'value',
    'index',
    'length',
    'status',
    'columns',
    'ascending',
    'descending',
    'then',
    'catch',
    'finally',
    'headers',
    'body',
    'method',
    'url',
    'path',
    'params',
    'query',
    'options',
    'config',
    'props',
    'state',
    'ref',
    'current',
  ]);

  for (const file of sourceFiles) {
    const fullPath = path.join(projectRoot, file);
    if (!fs.existsSync(fullPath)) continue;
    const content = fs.readFileSync(fullPath, 'utf-8');

    const fromMatches = content.matchAll(
      /\.from\s*\(\s*['"](\w+)['"]\s*\)\s*\.\s*(?:insert|upsert|update)\s*\(/g
    );
    for (const match of fromMatches) {
      const tableName = match[1];
      const tableColumns = deployment.dbTables[tableName];
      if (!tableColumns) continue;

      const afterCall = content.substring(match.index! + match[0].length);
      const insertObj = extractBalancedBraces(afterCall);
      if (!insertObj) continue;

      const propRegex = /(\w+)\s*:/g;
      const knownColNames = tableColumns.map((c) => c.split(' ')[0]);
      let propMatch: RegExpExecArray | null;

      while ((propMatch = propRegex.exec(insertObj)) !== null) {
        const propName = propMatch[1];
        if (NON_COLUMN_NAMES.has(propName)) continue;
        if (!knownColNames.includes(propName) && knownColumns.size > 0) {
          checks.push({
            name: `Column check: ${tableName}.${propName}`,
            status: 'warning',
            message: `File ${file} inserts column "${propName}" into table "${tableName}", but this column was not found in any migration.`,
            requiredAction: `Create migration: ALTER TABLE ${tableName} ADD COLUMN IF NOT EXISTS ${propName} <type>; and apply it`,
          });
        }
      }
    }
  }

  if (checks.length === 0) {
    checks.push({
      name: 'Column references',
      status: 'pass',
      message: 'All referenced columns match known schema.',
    });
  }
  return checks;
}

function extractBalancedBraces(text: string): string | null {
  const start = text.indexOf('{');
  if (start === -1) return null;
  let depth = 0;
  for (let i = start; i < text.length && i < start + 1000; i++) {
    if (text[i] === '{') depth++;
    else if (text[i] === '}') {
      depth--;
      if (depth === 0) return text.substring(start + 1, i);
    }
  }
  return null;
}

/**
 * Check 3: Direct inserts to RLS-protected tables without matching INSERT policies.
 * Only runs when Supabase is detected and RLS policies were found.
 */
function checkRlsCompliance(
  changedFiles: string[],
  projectRoot: string,
  deployment: ProjectKnowledge['deployment']
): VerificationCheck[] {
  // Only applicable for Supabase
  if (deployment.database !== 'supabase' || Object.keys(deployment.rlsPolicies).length === 0) {
    return [
      {
        name: 'RLS compliance',
        status: 'skipped',
        message: 'RLS check not applicable (no Supabase RLS policies detected).',
      },
    ];
  }

  const checks: VerificationCheck[] = [];
  const migrationDir = deployment.migrationDir;

  // Build set of tables that have SECURITY DEFINER functions
  const securityDefinerTables = new Set<string>();
  if (migrationDir) {
    const migrationsDir = path.join(projectRoot, migrationDir);
    if (fs.existsSync(migrationsDir)) {
      try {
        for (const file of fs
          .readdirSync(migrationsDir)
          .filter((f) => f.endsWith('.sql'))
          .sort()) {
          const content = fs.readFileSync(path.join(migrationsDir, file), 'utf-8');
          if (/SECURITY\s+DEFINER/i.test(content)) {
            for (const tm of content.matchAll(/INSERT\s+INTO\s+(?:public\.)?(\w+)/gi)) {
              securityDefinerTables.add(tm[1]);
            }
          }
        }
      } catch {
        /* ignore */
      }
    }
  }

  const sourceFiles = changedFiles.filter(
    (f) =>
      (f.endsWith('.ts') || f.endsWith('.tsx')) &&
      !f.includes('__tests__') &&
      !f.startsWith('agent/')
  );

  for (const file of sourceFiles) {
    const fullPath = path.join(projectRoot, file);
    if (!fs.existsSync(fullPath)) continue;
    const content = fs.readFileSync(fullPath, 'utf-8');

    for (const match of content.matchAll(/\.from\s*\(\s*['"](\w+)['"]\s*\)\s*\.\s*insert\s*\(/g)) {
      const tableName = match[1];
      if (securityDefinerTables.has(tableName)) continue;
      if (/\.rpc\s*\(/.test(content)) continue;

      const policies = deployment.rlsPolicies[tableName];
      if (policies) {
        const hasInsertPolicy = policies.some((p) => p.toUpperCase().startsWith('INSERT:'));
        if (!hasInsertPolicy) {
          checks.push({
            name: `RLS: ${tableName} INSERT`,
            status: 'warning',
            message: `File ${file} does direct .insert() on "${tableName}" which has RLS enabled but no INSERT policy found.`,
            requiredAction: `Add an INSERT RLS policy for "${tableName}" or use a SECURITY DEFINER function via .rpc()`,
          });
        }
      }
    }
  }

  if (checks.length === 0) {
    checks.push({
      name: 'RLS compliance',
      status: 'pass',
      message: 'All table inserts have matching RLS policies.',
    });
  }
  return checks;
}

/**
 * Check 4: Changes to detected service directories — each needs its own deploy.
 * Replaces the hardcoded video-service check.
 */
function checkServiceDirChanges(
  changedFiles: string[],
  serviceDirs: Array<{ name: string; path: string; deployCmd: string }>
): VerificationCheck[] {
  if (serviceDirs.length === 0) {
    return [
      {
        name: 'Service deployments',
        status: 'skipped',
        message: 'No sub-service directories detected.',
      },
    ];
  }

  const checks: VerificationCheck[] = [];
  for (const svc of serviceDirs) {
    const svcPath = svc.path.replace(/\\/g, '/');
    const changed = changedFiles.filter(
      (f) =>
        f.startsWith(svcPath + '/') &&
        !f.includes('node_modules') &&
        (f.endsWith('.ts') ||
          f.endsWith('.tsx') ||
          f.endsWith('.js') ||
          f.endsWith('.py') ||
          f.endsWith('.go') ||
          f.endsWith('.json') ||
          path.basename(f) === 'Dockerfile')
    );
    if (changed.length === 0) {
      checks.push({
        name: `Service: ${svc.name}`,
        status: 'pass',
        message: `No changes in ${svc.path}/`,
      });
    } else {
      checks.push({
        name: `Service: ${svc.name}`,
        status: 'warning',
        message: `${changed.length} file(s) changed in ${svc.path}/: ${changed.slice(0, 5).join(', ')}. Redeployment required.`,
        requiredAction: `Redeploy ${svc.name}: ${svc.deployCmd}`,
      });
    }
  }
  return checks;
}

/**
 * Check 5: Changes to serverless/edge function directory — needs deployment.
 * Works for Supabase edge functions, Netlify functions, Vercel API routes, etc.
 */
function checkServerlessFunctionChanges(
  changedFiles: string[],
  deployment: ProjectKnowledge['deployment']
): VerificationCheck[] {
  const fnDir = deployment.serverlessFunctionDir;
  if (!fnDir) {
    return [
      {
        name: 'Serverless function deploy',
        status: 'skipped',
        message: 'No serverless function directory detected.',
      },
    ];
  }

  const normalizedDir = fnDir.replace(/\\/g, '/');
  const fnChanges = changedFiles.filter(
    (f) => f.startsWith(normalizedDir + '/') && !f.includes('node_modules')
  );

  if (fnChanges.length === 0) {
    return [
      { name: 'Serverless function deploy', status: 'pass', message: `No changes in ${fnDir}/` },
    ];
  }

  // Extract affected function names
  const affected = new Set<string>();
  for (const f of fnChanges) {
    const parts = f.replace(/\\/g, '/').split('/');
    const fnDirParts = normalizedDir.split('/');
    const nameIdx = fnDirParts.length; // index right after the fn dir
    if (parts.length > nameIdx) affected.add(parts[nameIdx]);
  }

  const isSupabase = deployment.database === 'supabase';
  const deployInstructions = isSupabase
    ? Array.from(affected)
        .map((fn) => `supabase functions deploy ${fn}`)
        .join('; ')
    : `Deploy via your platform (${fnDir}/)`;

  return [
    {
      name: 'Serverless function deploy',
      status: 'warning',
      message: `Serverless function(s) changed in ${fnDir}/: ${Array.from(affected).join(', ')}. Must be deployed.`,
      requiredAction: deployInstructions,
    },
  ];
}

/**
 * Check 6: Code using .from().insert() on tables that have SECURITY DEFINER functions.
 * Only runs when Supabase is detected and SECURITY DEFINER functions exist.
 */
function checkSecurityDefinerUsage(
  changedFiles: string[],
  projectRoot: string,
  deployment: ProjectKnowledge['deployment']
): VerificationCheck[] {
  if (deployment.database !== 'supabase' || deployment.securityDefinerFunctions.length === 0) {
    return [];
  }

  const checks: VerificationCheck[] = [];
  const rpcTables = new Set<string>();
  const migrationDir = deployment.migrationDir;

  if (migrationDir) {
    const migrationsDir = path.join(projectRoot, migrationDir);
    if (fs.existsSync(migrationsDir)) {
      try {
        for (const file of fs
          .readdirSync(migrationsDir)
          .filter((f) => f.endsWith('.sql'))
          .sort()) {
          const content = fs.readFileSync(path.join(migrationsDir, file), 'utf-8');
          if (/SECURITY\s+DEFINER/i.test(content)) {
            for (const tm of content.matchAll(/INSERT\s+INTO\s+(?:public\.)?(\w+)/gi)) {
              rpcTables.add(tm[1]);
            }
          }
        }
      } catch {
        /* ignore */
      }
    }
  }

  const sourceFiles = changedFiles.filter(
    (f) =>
      (f.endsWith('.ts') || f.endsWith('.tsx')) &&
      !f.includes('__tests__') &&
      !f.startsWith('agent/')
  );

  for (const file of sourceFiles) {
    const fullPath = path.join(projectRoot, file);
    if (!fs.existsSync(fullPath)) continue;
    const content = fs.readFileSync(fullPath, 'utf-8');

    for (const rpcTable of rpcTables) {
      const directInsertPattern = new RegExp(
        `\\.from\\s*\\(\\s*['"]${rpcTable}['"]\\s*\\)\\s*\\.\\s*insert\\s*\\(`,
        'g'
      );
      if (directInsertPattern.test(content) && !/\.rpc\s*\(/.test(content)) {
        checks.push({
          name: `SECURITY DEFINER: ${rpcTable}`,
          status: 'warning',
          message: `File ${file} uses direct .from('${rpcTable}').insert() but a SECURITY DEFINER function exists. Should use .rpc() to bypass RLS.`,
        });
      }
    }
  }

  return checks;
}

/**
 * Check 7: New component files that are never imported anywhere.
 * Uses architecture.srcDir to find the components directory generically.
 */
function checkOrphanedComponents(
  changedFiles: string[],
  projectRoot: string,
  srcDir: string,
  codebase?: ProjectKnowledge['codebase']
): VerificationCheck[] {
  const componentsDirRel = `${srcDir}/components`.replace(/\\/g, '/');

  const componentFiles = changedFiles.filter(
    (f) =>
      f.replace(/\\/g, '/').startsWith(componentsDirRel + '/') &&
      (f.endsWith('.tsx') || f.endsWith('.jsx') || f.endsWith('.vue')) &&
      !f.includes('__tests__') &&
      !f.includes('.test.')
  );

  if (componentFiles.length === 0) {
    return [
      { name: 'Orphaned components', status: 'pass', message: 'No new component files to check.' },
    ];
  }

  const checks: VerificationCheck[] = [];
  const importMap = codebase?.componentImports ?? {};

  for (const componentFile of componentFiles) {
    const fullPath = path.join(projectRoot, componentFile);
    if (!fs.existsSync(fullPath)) continue;
    const content = fs.readFileSync(fullPath, 'utf-8');
    if (!/export\s+/.test(content)) continue;

    const ext = path.extname(componentFile);
    const basename = path.basename(componentFile, ext);
    let isImported: boolean;

    if (basename in importMap) {
      isImported = importMap[basename].length > 0;
    } else {
      isImported = isComponentImportedTargeted(
        basename,
        projectRoot,
        changedFiles,
        fullPath,
        srcDir
      );
    }

    if (!isImported) {
      checks.push({
        name: `Orphaned component: ${basename}`,
        status: 'warning',
        message: `Component "${basename}" (${componentFile}) is not imported anywhere — created but never wired into the UI.`,
        requiredAction: `Import and render "${basename}" in the appropriate parent component so it is accessible in the UI`,
      });
    }
  }

  if (checks.length === 0) {
    checks.push({
      name: 'Orphaned components',
      status: 'pass',
      message: 'All new components are imported and rendered.',
    });
  }
  return checks;
}

function isComponentImportedTargeted(
  componentName: string,
  projectRoot: string,
  changedFiles: string[],
  selfPath: string,
  srcDir: string
): boolean {
  const importPattern = new RegExp(`import\\s+.*from\\s+['"].*\\/?${componentName}['"]`);
  const entryPoints = [
    `${srcDir}/App.tsx`,
    `${srcDir}/App.jsx`,
    `${srcDir}/app.tsx`,
    `${srcDir}/components/Dashboard.tsx`,
    `${srcDir}/pages/index.tsx`,
    `${srcDir}/pages/index.jsx`,
    `app/page.tsx`,
    `app/layout.tsx`,
  ];
  const filesToCheck = new Set([
    ...entryPoints,
    ...changedFiles.filter(
      (f) =>
        (f.endsWith('.ts') || f.endsWith('.tsx') || f.endsWith('.jsx')) && !f.includes('__tests__')
    ),
  ]);

  for (const file of filesToCheck) {
    const fullPath = path.join(projectRoot, file);
    if (fullPath === selfPath || !fs.existsSync(fullPath)) continue;
    try {
      if (importPattern.test(fs.readFileSync(fullPath, 'utf-8'))) return true;
    } catch {
      continue;
    }
  }
  return false;
}

/**
 * Format verification results for logging / email.
 */
export function formatVerificationResults(result: VerificationResult): string {
  const lines: string[] = ['Deployment Verification:', '-'.repeat(50)];

  for (const check of result.checks) {
    const icon =
      check.status === 'pass'
        ? '[OK]'
        : check.status === 'warning'
          ? '[!!]'
          : check.status === 'fail'
            ? '[FAIL]'
            : '[--]';
    lines.push(`  ${icon} ${check.name}: ${check.message}`);
  }

  if (result.manualActions.length > 0) {
    lines.push('', 'REQUIRED MANUAL ACTIONS:');
    result.manualActions.forEach((a, i) => lines.push(`  ${i + 1}. ${a}`));
  }

  return lines.join('\n');
}
