import type {
  RoadmapFeature,
  AgentConfig,
  DeploymentKnowledge,
  TechStack,
  ProjectKnowledge,
} from './types.js';

/** Build a comprehensive prompt for Claude Code CLI to implement a feature */
export function buildImplementationPrompt(
  feature: RoadmapFeature,
  config: AgentConfig,
  isRetry: boolean,
  previousError?: string,
  projectKnowledge?: ProjectKnowledge,
  feedbackSection?: string
): string {
  const deploymentKnowledge = projectKnowledge?.deployment;
  const techStack = projectKnowledge?.techStack;

  const prompt = `
You are implementing feature ${feature.id} for the ${projectKnowledge?.architecture.projectType ?? 'application'} project at ${projectKnowledge?.projectRoot ?? config.projectRoot}.
You must create/modify files and write tests. Do NOT just describe what to do - actually write the code.
Use your tools (Read, Glob, Grep) to explore existing code before writing — follow existing patterns.

${projectKnowledge ? `${projectKnowledge.promptSummary}\n` : ''}
${deploymentKnowledge ? buildDeploymentSection(deploymentKnowledge) : ''}

## Feature: ${feature.id} - ${feature.title}

**Description:** ${feature.description}

**AI/Technical Approach:** ${feature.aiApproach}

### How it works:
${feature.howItWorks.map((line) => `- ${line}`).join('\n')}

### Files to CREATE:
${feature.files.create.length > 0 ? feature.files.create.map((f) => `- ${f}`).join('\n') : '(none specified - create what is needed)'}

### Files to MODIFY:
${feature.files.modify.length > 0 ? feature.files.modify.map((f) => `- ${f}`).join('\n') : '(none specified - modify what is needed)'}

${buildTestingSection(techStack, projectKnowledge?.architecture.srcDir)}

${buildInfrastructureSection(deploymentKnowledge, techStack)}

${feedbackSection ? `## Manager Feedback\n${feedbackSection}\n` : ''}
${
  isRetry
    ? `
## IMPORTANT: Previous Attempt Failed
\`\`\`
${previousError}
\`\`\`
Fix the root cause. Do not repeat the same mistakes.
`
    : ''
}

Now implement feature ${feature.id} completely. Read existing files first, then write all code, tests, and migrations.
`.trim();

  return prompt;
}

/** Build a repair prompt when tests fail */
export function buildRepairPrompt(
  feature: RoadmapFeature,
  failedTests: string[],
  testOutput: string,
  deploymentKnowledge?: DeploymentKnowledge
): string {
  return `
The following tests are failing for feature ${feature.id} (${feature.title}).

Failed tests:
${failedTests.map((t) => `- ${t}`).join('\n')}

Test output:
\`\`\`
${testOutput.substring(0, 4000)}
\`\`\`

${
  deploymentKnowledge
    ? `
## Infrastructure Context
${buildDeploymentSection(deploymentKnowledge)}
`
    : ''
}

Fix the implementation so all tests pass. Do NOT weaken or delete tests.
Only fix the source code (unless a test has an obvious bug like wrong import path).

${
  deploymentKnowledge?.database === 'supabase' && deploymentKnowledge.migrationDir
    ? `IMPORTANT: If the test failure is related to database operations:
- Check that all referenced columns have corresponding migrations in ${deploymentKnowledge.migrationDir}/
- Check that RLS policies allow the operation being performed
- If needed, create new migration files`
    : deploymentKnowledge?.database === 'prisma'
      ? `IMPORTANT: If the test failure is related to database operations:
- Check that all referenced fields exist in prisma/schema.prisma
- If schema was changed, run: npx prisma migrate dev`
      : ''
}
`.trim();
}

// ─── Testing section ──────────────────────────────────────────────────────────

/**
 * Build the testing requirements section using detected tech stack.
 * Falls back to generic guidance when no tech stack is known.
 */
function buildTestingSection(tech?: TechStack, srcDir?: string): string {
  const lines = ['## Testing Requirements (MANDATORY)'];
  const src = srcDir || 'src';

  if (!tech) {
    lines.push('- Write unit tests for all new functionality');
    lines.push('- Cover: happy path, edge cases, error handling');
    lines.push('- At least 3 test cases per new file');
    return lines.join('\n');
  }

  const fw = tech.testingFramework?.toLowerCase() ?? '';
  const framework = tech.framework?.toLowerCase() ?? '';

  // Test file locations
  if (['react', 'nextjs', 'remix', 'vite'].includes(framework)) {
    lines.push(`- Service tests: ${src}/services/__tests__/{serviceName}.test.ts`);
    lines.push(`- Component tests: ${src}/components/__tests__/{componentName}.test.tsx`);
  } else if (['vue', 'nuxt'].includes(framework)) {
    lines.push(`- Component tests: ${src}/components/__tests__/{componentName}.test.ts`);
  } else if (tech.language === 'python') {
    lines.push(`- Test files: tests/test_{module}.py`);
  } else if (tech.language === 'go') {
    lines.push(`- Test files: co-located {file}_test.go`);
  } else if (tech.language === 'ruby') {
    lines.push(`- Test files: spec/{module}_spec.rb`);
  } else {
    lines.push(`- Test files: alongside source or in __tests__/`);
  }

  // Framework imports
  if (fw.includes('vitest')) {
    lines.push(`- Import: import { describe, it, expect, vi } from 'vitest'`);
    lines.push(`- Mock dependencies: vi.mock('./path/to/dep')`);
  } else if (fw.includes('jest')) {
    lines.push(`- Import: import { describe, it, expect, jest } from '@jest/globals'`);
    lines.push(`- Mock: jest.mock('./path/to/dep')`);
  } else if (fw.includes('pytest')) {
    lines.push(`- Use pytest fixtures and parametrize decorators`);
    lines.push(`- Mock with pytest-mock: mocker.patch('module.Class.method')`);
  } else if (fw.includes('rspec')) {
    lines.push(`- Use RSpec describe/context/it blocks with expect(...).to matchers`);
  } else if (fw.includes('go test')) {
    lines.push(`- Use testing.T; assertions via testify/assert`);
  }

  // UI component testing
  if (['react', 'nextjs', 'remix'].includes(framework)) {
    lines.push(`- React components: import { render, screen } from '@testing-library/react'`);
  } else if (['vue', 'nuxt'].includes(framework)) {
    lines.push(`- Vue components: import { mount } from '@vue/test-utils'`);
  } else if (framework === 'angular') {
    lines.push(`- Angular: use TestBed.configureTestingModule for component tests`);
  }

  lines.push('- At least 3 test cases per file: happy path, edge case, error handling');
  return lines.join('\n');
}

// ─── Infrastructure section ───────────────────────────────────────────────────

/**
 * Build the infrastructure rules section using detected deployment knowledge.
 * Only emits rules that are relevant to what was actually found in the project.
 */
function buildInfrastructureSection(deployment?: DeploymentKnowledge, _tech?: TechStack): string {
  if (!deployment) return '';

  const sections: string[] = [];

  // ── Database rules ──
  if (deployment.database === 'supabase' && deployment.migrationDir) {
    sections.push(`## Database Rules (Supabase/PostgreSQL)
- New column or table → create ${deployment.migrationDir}/YYYYMMDDHHMMSS_description.sql FIRST
- New table → must include RLS: ALTER TABLE x ENABLE ROW LEVEL SECURITY + policies
- Check existing migrations in ${deployment.migrationDir}/ before assuming a column exists

### RLS & SECURITY DEFINER
- INSERT for OTHER users (alerts, invites) → use a SECURITY DEFINER function via supabase.rpc()
- SECURITY DEFINER pattern: validate auth.uid(), validate authorization, insert, return JSONB,
  GRANT EXECUTE to authenticated; create in a migration file`);
  } else if (deployment.database === 'prisma') {
    sections.push(`## Database Rules (Prisma)
- New field or model → update prisma/schema.prisma FIRST, then run: npx prisma migrate dev --name description
- Access DB via: import { prisma } from '@/lib/prisma' (or equivalent singleton)
- Check schema.prisma for existing models and relations before adding new fields
- Use prisma.$transaction([]) for operations that must be atomic`);
  } else if (deployment.database === 'drizzle' && deployment.migrationDir) {
    sections.push(`## Database Rules (Drizzle ORM)
- New column or table → update schema file, then run: npx drizzle-kit generate && npx drizzle-kit push
- Migration files in ${deployment.migrationDir}/`);
  } else if (deployment.database === 'mongodb') {
    sections.push(`## Database Rules (MongoDB)
- Schemaless — no migrations needed for new fields
- Add indexes for new query patterns: db.collection.createIndex({ field: 1 })
- Use transactions for multi-document operations that must be atomic`);
  } else if (deployment.migrationDir) {
    sections.push(`## Database Rules
- Migration files in ${deployment.migrationDir}/ — create a new migration file for schema changes`);
  }

  // ── Serverless functions ──
  if (deployment.serverlessFunctionDir) {
    if (deployment.database === 'supabase') {
      sections.push(`## Edge Functions
- Changes to ${deployment.serverlessFunctionDir}/ need deployment: supabase functions deploy <name>
- Edge functions run on Deno — use Deno-compatible imports`);
    } else {
      const platformPipeline = deployment.pipelines.find((p) =>
        ['netlify', 'vercel', 'aws', 'lambda'].some((n) => p.name.toLowerCase().includes(n))
      );
      sections.push(`## Serverless Functions (${deployment.serverlessFunctionDir}/)
- Changes require deployment via: ${platformPipeline ? platformPipeline.trigger : 'platform deploy command'}
- Function files are in ${deployment.serverlessFunctionDir}/`);
    }
  }

  // ── Microservices / sub-services ──
  for (const svc of deployment.serviceDirs) {
    sections.push(`## Service: ${svc.name}
- Changes to ${svc.path}/ require redeployment
- Deploy command: ${svc.deployCmd}`);
  }

  return sections.join('\n\n');
}

// ─── Deployment awareness section ────────────────────────────────────────────

/**
 * Build the deployment awareness section injected into every prompt.
 * This gives the agent knowledge of the full infra landscape.
 */
function buildDeploymentSection(deployment: DeploymentKnowledge): string {
  const lines: string[] = ['## Deployment & Infrastructure Awareness\n'];

  // Pipelines
  lines.push('### Deployment Pipelines');
  for (const p of deployment.pipelines) {
    const tag = p.type === 'manual' ? '⚠️  MANUAL' : '✅ AUTO';
    lines.push(`- **${p.name}** [${tag}]: ${p.details}`);
  }

  // SECURITY DEFINER functions (Supabase only)
  if (deployment.securityDefinerFunctions.length > 0) {
    lines.push('\n### SECURITY DEFINER Functions (use .rpc() not .from().insert())');
    for (const fn of deployment.securityDefinerFunctions) {
      lines.push(`- ${fn}`);
    }
  }

  // Table/column awareness (compact)
  const tableNames = Object.keys(deployment.dbTables);
  if (tableNames.length > 0) {
    lines.push(`\n### Database Tables (${deployment.database}, ${tableNames.length})`);
    for (const [table, columns] of Object.entries(deployment.dbTables)) {
      const colNames = columns.map((c) => c.split(' ')[0]).join(', ');
      lines.push(`- **${table}**: ${colNames}`);
    }
  }

  // RLS summary (Supabase only)
  const rlsTables = Object.keys(deployment.rlsPolicies);
  if (rlsTables.length > 0) {
    lines.push(`\n### RLS-Protected Tables`);
    lines.push(`Tables with RLS: ${rlsTables.join(', ')}`);
    lines.push(
      'Before doing .from(table).insert(), check that an INSERT policy exists for your use case.'
    );
  }

  return lines.join('\n');
}
