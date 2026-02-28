import fs from 'fs';
import path from 'path';
import type { ArchitectureInfo, ProjectType, TechStack } from './types.js';

/**
 * Analyzes project structure to infer architecture type, patterns, conventions,
 * and tooling. Works for any language/framework by inspecting directory layout
 * and config files.
 */
export function analyzeArchitecture(projectRoot: string, techStack: TechStack): ArchitectureInfo {
  const srcDir = detectSrcDir(projectRoot);
  const testDir = detectTestDir(projectRoot, srcDir);
  const patterns = detectPatterns(projectRoot, srcDir, techStack);
  const projectType = detectProjectType(projectRoot, srcDir, techStack, patterns);
  const ciPlatform = detectCIPlatform(projectRoot);

  return {
    projectType,
    patterns,
    srcDir,
    testDir,
    hasDocker:
      fs.existsSync(path.join(projectRoot, 'Dockerfile')) ||
      fs.existsSync(path.join(projectRoot, 'docker-compose.yml')) ||
      fs.existsSync(path.join(projectRoot, 'docker-compose.yaml')),
    ciPlatform,
    linting: detectLinting(projectRoot, techStack),
    formatting: detectFormatting(projectRoot, techStack),
    conventions: buildConventions(projectRoot, srcDir, techStack),
  };
}

// ─── Source directory ─────────────────────────────────────────────────────────

function detectSrcDir(projectRoot: string): string {
  for (const candidate of ['src', 'app', 'lib', 'source', 'pkg']) {
    if (fs.existsSync(path.join(projectRoot, candidate))) return candidate;
  }
  return '.';
}

// ─── Test directory ───────────────────────────────────────────────────────────

function detectTestDir(projectRoot: string, srcDir: string): string {
  const candidates = [
    path.join(srcDir, '__tests__'),
    'tests',
    'test',
    'spec',
    path.join(srcDir, 'test'),
    path.join(srcDir, 'spec'),
    '__tests__',
  ];
  for (const c of candidates) {
    if (fs.existsSync(path.join(projectRoot, c))) return c;
  }
  // Vitest/Jest co-located pattern: *.test.ts next to source
  return `${srcDir} (co-located *.test.*)`;
}

// ─── Project type ─────────────────────────────────────────────────────────────

function detectProjectType(
  projectRoot: string,
  srcDir: string,
  techStack: TechStack,
  patterns: string[]
): ProjectType {
  // Monorepo signals
  if (
    fs.existsSync(path.join(projectRoot, 'packages')) ||
    fs.existsSync(path.join(projectRoot, 'apps')) ||
    fs.existsSync(path.join(projectRoot, 'pnpm-workspace.yaml')) ||
    fs.existsSync(path.join(projectRoot, 'lerna.json'))
  )
    return 'monorepo';

  // Library/package signals
  const pkgPath = path.join(projectRoot, 'package.json');
  if (fs.existsSync(pkgPath)) {
    try {
      const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf-8'));
      if (pkg.main || pkg.exports || pkg.module) {
        if (!pkg.scripts?.dev && !pkg.scripts?.start) return 'library';
      }
    } catch {
      /* ignore */
    }
  }

  // CLI signal
  const cliSignals = [
    path.join(projectRoot, 'bin'),
    path.join(srcDir, 'cli.ts'),
    path.join(srcDir, 'cli.js'),
    path.join(srcDir, 'cli.py'),
    path.join(srcDir, 'main.py'),
    path.join(projectRoot, 'cmd'),
  ];
  if (cliSignals.some((p) => fs.existsSync(path.join(projectRoot, p)))) return 'cli';

  // SPA: frontend-only (React/Vue/Angular with no server routes)
  const isFrontendOnly = ['react', 'react-vite', 'vue', 'angular', 'svelte', 'solidjs'].includes(
    techStack.framework || ''
  );
  const hasServerDir = ['server', 'api', 'backend'].some((d) =>
    fs.existsSync(path.join(projectRoot, d))
  );
  const hasServerRoutes = patterns.includes('api-routes');
  if (isFrontendOnly && !hasServerDir && !hasServerRoutes) return 'spa';

  // Fullstack: frontend framework + server routes or API dir
  if (isFrontendOnly && (hasServerDir || hasServerRoutes)) return 'fullstack';
  if (['nextjs', 'nuxt', 'remix', 'sveltekit'].includes(techStack.framework || ''))
    return 'fullstack';

  // API only: server frameworks without frontend
  const isServerOnly = [
    'express',
    'fastify',
    'nestjs',
    'hono',
    'koa',
    'fastapi',
    'django',
    'flask',
    'rails',
    'gin',
    'fiber',
    'echo',
    'spring-boot',
    'actix-web',
    'axum',
  ].includes(techStack.framework || '');
  if (isServerOnly && !isFrontendOnly) return 'api-only';

  return 'unknown';
}

// ─── Patterns ─────────────────────────────────────────────────────────────────

function detectPatterns(projectRoot: string, srcDir: string, techStack: TechStack): string[] {
  const patterns: string[] = [];
  const src = (d: string) => path.join(projectRoot, srcDir, d);
  const root = (d: string) => path.join(projectRoot, d);

  // Frontend patterns
  if (fs.existsSync(src('components'))) patterns.push('component-based');
  if (fs.existsSync(src('hooks'))) patterns.push('custom-hooks');
  if (fs.existsSync(src('context'))) patterns.push('context-api');
  if (fs.existsSync(src('store')) || fs.existsSync(src('redux')) || fs.existsSync(src('zustand')))
    patterns.push('global-state');
  if (fs.existsSync(src('pages')) || fs.existsSync(root('pages')))
    patterns.push('page-based-routing');

  // Service / backend patterns
  if (fs.existsSync(src('services'))) patterns.push('service-layer');
  if (fs.existsSync(src('repositories')) || fs.existsSync(src('repos')))
    patterns.push('repository-pattern');
  if (fs.existsSync(src('controllers'))) patterns.push('mvc');
  if (fs.existsSync(src('middleware'))) patterns.push('middleware');
  if (fs.existsSync(src('routes')) || fs.existsSync(root('routes'))) patterns.push('api-routes');
  if (fs.existsSync(src('models'))) patterns.push('data-models');
  if (fs.existsSync(src('schemas'))) patterns.push('schema-validation');
  if (fs.existsSync(src('validation'))) patterns.push('schema-validation');
  if (fs.existsSync(src('utils')) || fs.existsSync(src('helpers'))) patterns.push('utility-layer');

  // Infrastructure patterns
  if (fs.existsSync(root('supabase'))) patterns.push('supabase-backend');
  if (fs.existsSync(root('prisma'))) patterns.push('prisma-orm');
  if (fs.existsSync(root('migrations'))) patterns.push('sql-migrations');
  if (fs.existsSync(root('functions')) || fs.existsSync(root('supabase/functions')))
    patterns.push('serverless-functions');

  return patterns;
}

// ─── CI/CD ────────────────────────────────────────────────────────────────────

function detectCIPlatform(projectRoot: string): string | undefined {
  if (fs.existsSync(path.join(projectRoot, '.github', 'workflows'))) return 'github-actions';
  if (fs.existsSync(path.join(projectRoot, '.circleci'))) return 'circleci';
  if (fs.existsSync(path.join(projectRoot, '.gitlab-ci.yml'))) return 'gitlab-ci';
  if (fs.existsSync(path.join(projectRoot, 'Jenkinsfile'))) return 'jenkins';
  if (fs.existsSync(path.join(projectRoot, '.travis.yml'))) return 'travis-ci';
  if (fs.existsSync(path.join(projectRoot, 'bitbucket-pipelines.yml')))
    return 'bitbucket-pipelines';
  if (fs.existsSync(path.join(projectRoot, 'azure-pipelines.yml'))) return 'azure-devops';
  if (fs.existsSync(path.join(projectRoot, '.buildkite'))) return 'buildkite';
  return undefined;
}

// ─── Linting & Formatting ─────────────────────────────────────────────────────

function detectLinting(projectRoot: string, techStack: TechStack): string | undefined {
  if (
    fs.existsSync(path.join(projectRoot, '.eslintrc.js')) ||
    fs.existsSync(path.join(projectRoot, '.eslintrc.json')) ||
    fs.existsSync(path.join(projectRoot, 'eslint.config.js')) ||
    fs.existsSync(path.join(projectRoot, 'eslint.config.mjs'))
  )
    return 'eslint';
  if (fs.existsSync(path.join(projectRoot, 'biome.json'))) return 'biome';
  if (techStack.language === 'python') {
    if (fs.existsSync(path.join(projectRoot, '.flake8'))) return 'flake8';
    if (fs.existsSync(path.join(projectRoot, 'ruff.toml'))) return 'ruff';
    return 'ruff/flake8';
  }
  if (techStack.language === 'go') return 'golangci-lint';
  if (techStack.language === 'rust') return 'clippy';
  return undefined;
}

function detectFormatting(projectRoot: string, techStack: TechStack): string | undefined {
  if (
    fs.existsSync(path.join(projectRoot, '.prettierrc')) ||
    fs.existsSync(path.join(projectRoot, '.prettierrc.js')) ||
    fs.existsSync(path.join(projectRoot, '.prettierrc.json')) ||
    fs.existsSync(path.join(projectRoot, 'prettier.config.js'))
  )
    return 'prettier';
  if (fs.existsSync(path.join(projectRoot, 'biome.json'))) return 'biome';
  if (techStack.language === 'python') return 'black';
  if (techStack.language === 'go') return 'gofmt';
  if (techStack.language === 'rust') return 'rustfmt';
  return undefined;
}

// ─── Conventions ─────────────────────────────────────────────────────────────

function buildConventions(projectRoot: string, srcDir: string, techStack: TechStack): string {
  const lines: string[] = [];

  switch (techStack.language) {
    case 'typescript':
    case 'javascript': {
      const isReact =
        techStack.framework?.startsWith('react') ||
        techStack.framework === 'nextjs' ||
        techStack.framework === 'remix';
      if (isReact) {
        lines.push('Components: PascalCase.tsx');
        lines.push(`Location: ${srcDir}/components/`);
        lines.push(`Services: camelCaseService.ts in ${srcDir}/services/`);
        lines.push('Tests: co-located *.test.ts / *.test.tsx or __tests__/ folder');
      } else {
        lines.push('Files: camelCase.ts');
        lines.push('Classes/Interfaces: PascalCase');
        lines.push('Functions: camelCase');
        lines.push('Tests: *.test.ts or *.spec.ts');
      }
      // Detect if they use barrel exports
      if (
        fs.existsSync(path.join(projectRoot, srcDir, 'index.ts')) ||
        fs.existsSync(path.join(projectRoot, srcDir, 'index.tsx'))
      ) {
        lines.push('Barrel exports: index.ts at src root');
      }
      break;
    }
    case 'python':
      lines.push('Files: snake_case.py');
      lines.push('Classes: PascalCase');
      lines.push('Functions: snake_case');
      lines.push('Tests: test_*.py or *_test.py in tests/');
      break;
    case 'go':
      lines.push('Files: snake_case.go');
      lines.push('Functions/Types: PascalCase (exported), camelCase (unexported)');
      lines.push('Packages: lowercase single-word');
      lines.push('Tests: *_test.go alongside source');
      break;
    case 'java':
    case 'kotlin':
      lines.push('Files: PascalCase.java / PascalCase.kt');
      lines.push('Packages: com.company.module.layer');
      lines.push('Tests: *Test.java or *Spec.kt in src/test/');
      break;
    case 'rust':
      lines.push('Files: snake_case.rs');
      lines.push('Types/Traits: PascalCase');
      lines.push('Functions: snake_case');
      lines.push('Tests: #[cfg(test)] modules or tests/ directory');
      break;
    case 'ruby':
      lines.push('Files: snake_case.rb');
      lines.push('Classes/Modules: PascalCase');
      lines.push('Methods: snake_case');
      lines.push('Tests: spec/**/*_spec.rb');
      break;
    default:
      lines.push('Conventions: not detected — follow existing patterns in the codebase');
  }

  return lines.join(', ');
}
