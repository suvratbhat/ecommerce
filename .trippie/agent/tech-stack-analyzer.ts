import fs from 'fs';
import path from 'path';
import type { TechStack, SupportedLanguage } from './types.js';

/**
 * Detects the tech stack of any project by reading package manager manifests,
 * lock files, and config files. Language-agnostic: supports Node/TS, Python,
 * Go, Java/Kotlin, Rust, Ruby, and C#.
 */
export function analyzeTechStack(projectRoot: string): TechStack {
  const pkgPath = path.join(projectRoot, 'package.json');
  if (fs.existsSync(pkgPath)) return analyzeNodeProject(projectRoot, pkgPath);

  if (
    fs.existsSync(path.join(projectRoot, 'requirements.txt')) ||
    fs.existsSync(path.join(projectRoot, 'pyproject.toml')) ||
    fs.existsSync(path.join(projectRoot, 'setup.py'))
  )
    return analyzePythonProject(projectRoot);

  if (fs.existsSync(path.join(projectRoot, 'go.mod'))) return analyzeGoProject(projectRoot);

  if (
    fs.existsSync(path.join(projectRoot, 'pom.xml')) ||
    fs.existsSync(path.join(projectRoot, 'build.gradle')) ||
    fs.existsSync(path.join(projectRoot, 'build.gradle.kts'))
  )
    return analyzeJvmProject(projectRoot);

  if (fs.existsSync(path.join(projectRoot, 'Cargo.toml'))) return analyzeRustProject(projectRoot);

  if (fs.existsSync(path.join(projectRoot, 'Gemfile'))) return analyzeRubyProject(projectRoot);

  return { language: 'unknown', databases: [], dependencies: [], devDependencies: [] };
}

// ─── Node / JavaScript / TypeScript ──────────────────────────────────────────

function analyzeNodeProject(projectRoot: string, pkgPath: string): TechStack {
  let pkg: Record<string, unknown> = {};
  try {
    pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf-8'));
  } catch {
    /* ignore */
  }

  const deps = Object.keys((pkg.dependencies as Record<string, string>) || {});
  const devDeps = Object.keys((pkg.devDependencies as Record<string, string>) || {});
  const all = [...deps, ...devDeps];

  const isTypeScript =
    devDeps.includes('typescript') || fs.existsSync(path.join(projectRoot, 'tsconfig.json'));
  const language: SupportedLanguage = isTypeScript ? 'typescript' : 'javascript';

  let packageManager: TechStack['packageManager'] = 'npm';
  if (fs.existsSync(path.join(projectRoot, 'bun.lockb'))) packageManager = 'bun';
  else if (fs.existsSync(path.join(projectRoot, 'pnpm-lock.yaml'))) packageManager = 'pnpm';
  else if (fs.existsSync(path.join(projectRoot, 'yarn.lock'))) packageManager = 'yarn';

  return {
    language,
    runtime: 'node',
    packageManager,
    framework: detectNodeFramework(deps, devDeps, projectRoot),
    uiLibrary: detectUILibrary(all, projectRoot),
    databases: detectNodeDatabases(all),
    testingFramework: all.includes('vitest')
      ? 'vitest'
      : all.includes('jest')
        ? 'jest'
        : all.includes('mocha')
          ? 'mocha'
          : undefined,
    buildTool: detectNodeBuildTool(all, projectRoot),
    dependencies: deps.slice(0, 20),
    devDependencies: devDeps.slice(0, 10),
  };
}

function detectNodeFramework(
  deps: string[],
  devDeps: string[],
  projectRoot: string
): string | undefined {
  const all = [...deps, ...devDeps];
  if (all.includes('next')) return 'nextjs';
  if (all.includes('nuxt')) return 'nuxt';
  if (all.some((d) => d.startsWith('@remix-run/'))) return 'remix';
  if (all.includes('react')) {
    if (fs.existsSync(path.join(projectRoot, 'gatsby-config.js'))) return 'gatsby';
    if (
      fs.existsSync(path.join(projectRoot, 'vite.config.ts')) ||
      fs.existsSync(path.join(projectRoot, 'vite.config.js'))
    )
      return 'react-vite';
    return 'react';
  }
  if (all.includes('vue')) return 'vue';
  if (all.includes('@angular/core')) return 'angular';
  if (all.includes('svelte')) return 'svelte';
  if (all.includes('solid-js')) return 'solidjs';
  if (all.includes('@nestjs/core')) return 'nestjs';
  if (all.includes('fastify')) return 'fastify';
  if (all.includes('express')) return 'express';
  if (all.includes('hono')) return 'hono';
  if (all.includes('koa')) return 'koa';
  return undefined;
}

function detectUILibrary(all: string[], projectRoot: string): string | undefined {
  if (
    all.includes('tailwindcss') ||
    fs.existsSync(path.join(projectRoot, 'tailwind.config.ts')) ||
    fs.existsSync(path.join(projectRoot, 'tailwind.config.js'))
  )
    return 'tailwind';
  if (all.includes('@mui/material') || all.includes('@material-ui/core')) return 'mui';
  if (all.includes('@chakra-ui/react')) return 'chakra-ui';
  if (all.includes('antd')) return 'ant-design';
  if (all.includes('@radix-ui/react-dialog')) return 'shadcn/radix';
  if (all.includes('mantine')) return 'mantine';
  if (all.includes('daisyui')) return 'daisyui';
  return undefined;
}

function detectNodeBuildTool(all: string[], projectRoot: string): string | undefined {
  if (all.includes('vite')) return 'vite';
  if (all.includes('turbo') || all.includes('turborepo')) return 'turbo';
  if (all.includes('esbuild')) return 'esbuild';
  if (all.includes('rollup')) return 'rollup';
  if (all.includes('parcel')) return 'parcel';
  if (fs.existsSync(path.join(projectRoot, 'webpack.config.js')) || all.includes('webpack'))
    return 'webpack';
  if (all.includes('typescript')) return 'tsc';
  return undefined;
}

function detectNodeDatabases(all: string[]): string[] {
  const db: string[] = [];
  if (all.includes('@supabase/supabase-js')) db.push('supabase');
  if (all.includes('prisma') || all.includes('@prisma/client')) db.push('prisma');
  if (all.includes('drizzle-orm')) db.push('drizzle');
  if (all.includes('typeorm')) db.push('typeorm');
  if (all.includes('sequelize')) db.push('sequelize');
  if (all.includes('mongoose') || all.includes('mongodb')) db.push('mongodb');
  if (all.includes('pg') || all.includes('postgres')) db.push('postgres');
  if (all.includes('mysql2') || all.includes('mysql')) db.push('mysql');
  if (all.includes('better-sqlite3') || all.includes('sqlite3')) db.push('sqlite');
  if (all.includes('ioredis') || all.includes('redis')) db.push('redis');
  if (all.includes('firebase') || all.includes('@firebase/app')) db.push('firebase');
  return db;
}

// ─── Python ──────────────────────────────────────────────────────────────────

function analyzePythonProject(projectRoot: string): TechStack {
  const deps: string[] = [];
  const reqPath = path.join(projectRoot, 'requirements.txt');
  if (fs.existsSync(reqPath)) {
    try {
      fs.readFileSync(reqPath, 'utf-8')
        .split('\n')
        .map((l) =>
          l
            .trim()
            .split(/[>=<!=[\s]/)[0]
            .toLowerCase()
        )
        .filter((l) => l && !l.startsWith('#'))
        .forEach((l) => deps.push(l));
    } catch {
      /* ignore */
    }
  }

  const framework = deps.includes('fastapi')
    ? 'fastapi'
    : deps.includes('django')
      ? 'django'
      : deps.includes('flask')
        ? 'flask'
        : deps.includes('starlette')
          ? 'starlette'
          : undefined;

  const databases: string[] = [];
  if (deps.includes('psycopg2') || deps.includes('asyncpg')) databases.push('postgres');
  if (deps.includes('pymongo')) databases.push('mongodb');
  if (deps.includes('redis')) databases.push('redis');
  if (deps.includes('supabase')) databases.push('supabase');
  if (deps.includes('sqlalchemy')) databases.push('sqlalchemy');

  return {
    language: 'python',
    runtime: 'python3',
    packageManager: fs.existsSync(path.join(projectRoot, 'poetry.lock')) ? 'poetry' : 'pip',
    framework,
    databases,
    testingFramework: deps.includes('pytest') ? 'pytest' : 'unittest',
    dependencies: deps.slice(0, 20),
    devDependencies: [],
  };
}

// ─── Go ──────────────────────────────────────────────────────────────────────

function analyzeGoProject(projectRoot: string): TechStack {
  const content = safeRead(path.join(projectRoot, 'go.mod'));
  const deps = content
    .split('\n')
    .filter((l) => l.trim().startsWith('github.com') || l.trim().startsWith('golang.org'))
    .map((l) => l.trim().split(/\s+/)[0]);

  const framework = deps.some((d) => d.includes('gin-gonic/gin'))
    ? 'gin'
    : deps.some((d) => d.includes('gofiber/fiber'))
      ? 'fiber'
      : deps.some((d) => d.includes('labstack/echo'))
        ? 'echo'
        : deps.some((d) => d.includes('go-chi/chi'))
          ? 'chi'
          : undefined;

  const databases: string[] = [];
  if (deps.some((d) => d.includes('lib/pq') || d.includes('jackc/pgx'))) databases.push('postgres');
  if (deps.some((d) => d.includes('go-redis'))) databases.push('redis');
  if (deps.some((d) => d.includes('mongo-go'))) databases.push('mongodb');
  if (deps.some((d) => d.includes('gorm.io'))) databases.push('gorm');

  return {
    language: 'go',
    runtime: 'go',
    packageManager: 'go',
    framework,
    databases,
    testingFramework: 'go test',
    buildTool: 'go build',
    dependencies: deps.slice(0, 20),
    devDependencies: [],
  };
}

// ─── JVM (Java / Kotlin) ─────────────────────────────────────────────────────

function analyzeJvmProject(projectRoot: string): TechStack {
  const isKotlin = fs.existsSync(path.join(projectRoot, 'build.gradle.kts'));
  const isGradle = fs.existsSync(path.join(projectRoot, 'build.gradle')) || isKotlin;
  const content = safeRead(path.join(projectRoot, isGradle ? 'build.gradle' : 'pom.xml'));

  const framework = content.includes('spring-boot')
    ? 'spring-boot'
    : content.includes('quarkus')
      ? 'quarkus'
      : content.includes('micronaut')
        ? 'micronaut'
        : undefined;

  const databases: string[] = [];
  if (content.includes('postgresql') || content.includes('postgres')) databases.push('postgres');
  if (content.includes('mongodb')) databases.push('mongodb');
  if (content.includes('redis')) databases.push('redis');
  if (content.includes('hibernate') || content.includes('jpa')) databases.push('jpa/hibernate');

  return {
    language: isKotlin ? 'kotlin' : 'java',
    runtime: 'jvm',
    packageManager: isGradle ? 'gradle' : 'maven',
    framework,
    databases,
    testingFramework: content.includes('junit') ? 'junit' : undefined,
    dependencies: [],
    devDependencies: [],
  };
}

// ─── Rust ─────────────────────────────────────────────────────────────────────

function analyzeRustProject(projectRoot: string): TechStack {
  const content = safeRead(path.join(projectRoot, 'Cargo.toml'));
  const framework = content.includes('actix')
    ? 'actix-web'
    : content.includes('axum')
      ? 'axum'
      : content.includes('rocket')
        ? 'rocket'
        : content.includes('warp')
          ? 'warp'
          : undefined;

  const databases: string[] = [];
  if (content.includes('sqlx')) databases.push('sqlx');
  if (content.includes('diesel')) databases.push('diesel');
  if (content.includes('redis')) databases.push('redis');

  return {
    language: 'rust',
    runtime: 'rust',
    packageManager: 'cargo',
    framework,
    databases,
    testingFramework: 'cargo test',
    buildTool: 'cargo',
    dependencies: [],
    devDependencies: [],
  };
}

// ─── Ruby ─────────────────────────────────────────────────────────────────────

function analyzeRubyProject(projectRoot: string): TechStack {
  const content = safeRead(path.join(projectRoot, 'Gemfile'));
  const framework = content.includes('rails')
    ? 'rails'
    : content.includes('sinatra')
      ? 'sinatra'
      : content.includes('hanami')
        ? 'hanami'
        : undefined;

  const databases: string[] = [];
  if (content.includes("'pg'") || content.includes('"pg"')) databases.push('postgres');
  if (content.includes('mysql')) databases.push('mysql');
  if (content.includes('mongoid') || content.includes('mongo')) databases.push('mongodb');
  if (content.includes('redis')) databases.push('redis');

  return {
    language: 'ruby',
    runtime: 'ruby',
    packageManager: 'bundler',
    framework,
    databases,
    testingFramework: content.includes('rspec') ? 'rspec' : 'minitest',
    dependencies: [],
    devDependencies: [],
  };
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

function safeRead(filePath: string): string {
  try {
    return fs.readFileSync(filePath, 'utf-8');
  } catch {
    return '';
  }
}
