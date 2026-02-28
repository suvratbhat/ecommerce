/** Feature as parsed from the 6-months-roadmap.md */
export interface RoadmapFeature {
  id: string;
  month: number;
  title: string;
  description: string;
  aiApproach: string;
  howItWorks: string[];
  files: {
    create: string[];
    modify: string[];
  };
  cost: string;
  impact: string;
  dependencies: string[];
}

export type FeatureStatus = 'pending' | 'in_progress' | 'completed' | 'failed' | 'skipped';

export interface TestResults {
  total: number;
  passed: number;
  failed: number;
  skipped: number;
  duration: number;
  failedTests: string[];
  output: string;
}

export interface FeatureState {
  featureId: string;
  status: FeatureStatus;
  attempts: number;
  lastAttemptAt: string | null;
  completedAt: string | null;
  commitHash: string | null;
  errorLog: string[];
  testResults: TestResults | null;
}

export interface AgentState {
  version: number;
  lastRunAt: string | null;
  lastRunDate: string | null; // YYYY-MM-DD — used to detect new day vs same-day restart
  currentFeatureId: string | null;
  features: FeatureState[];
}

export type LLMProvider =
  | 'claude-code' // Claude Code CLI (default)
  | 'openai-codex' // OpenAI Codex CLI
  | 'gemini-cli' // Google Gemini CLI
  | 'aider' // Aider (open-source, supports many models)
  | 'custom'; // User-defined binary

// ============ Project Mode ============

export type ProjectMode = 'brownfield' | 'greenfield';
export type TemplateType = 'brownfield-roadmap' | 'greenfield-overview' | 'greenfield-generated';

export interface ImportResult {
  imported: number;
  features: string[]; // feature IDs imported
}

export interface GenerateRoadmapResult {
  roadmap: string;
  featureCount: number;
  monthCount: number;
  /** true if generated via LLM, false if pattern-based fallback was used */
  usedLLM: boolean;
}

export interface GreenfieldOverview {
  projectName: string;
  domain: string;
  goals: string[];
  techStack: {
    language: string;
    framework: string;
    database: string;
    hosting: string;
    extras: string[];
  };
  plannedFeatures: Array<{ title: string; rawLine: string }>;
}

export interface AgentConfig {
  projectRoot: string;
  roadmapPath: string;
  statePath: string;
  /** Optional source repo to clone/pull on startup */
  repo?: {
    url: string;
    branch: string;
    /** Absolute local path; auto-derived from URL if not set */
    localPath?: string;
  };
  email: {
    resendApiKey: string;
    fromName: string;
    fromAddress: string;
    recipientEmail: string;
  };
  llm: {
    provider: LLMProvider;
    /** Model ID passed to the CLI (e.g. 'claude-sonnet-4-6', 'gpt-4o', 'gemini-2.0-flash') */
    model: string;
    /** API key for the chosen provider */
    apiKey: string;
    maxRetries: number;
    rateLimitSleepMs: number;
    maxTurns: number;
    /** Only for provider='custom': the binary/command to spawn */
    customCommand?: string;
  };
  git: {
    autoCommit: boolean;
    autoPush: boolean;
    branch: string;
  };
  maxAttemptsPerFeature: number;
}

export interface EmailPayload {
  subject: string;
  featureId: string;
  featureTitle: string;
  status: 'completed' | 'failed' | 'in_progress' | 'daily_summary';
  codeSnippet: string;
  testResults: TestResults | null;
  errorDetails: string | null;
  overallProgress: {
    total: number;
    completed: number;
    failed: number;
    pending: number;
  };
}

export interface CodeRunResult {
  success: boolean;
  output: string;
  error: string | null;
  isRateLimit: boolean;
  isContextLimit: boolean;
  /** If rate limited, the parsed reset time string (e.g. "12:30pm") or null */
  rateLimitResetTime: string | null;
  durationMs: number;
}

// ============ Tech Stack ============

export type SupportedLanguage =
  | 'typescript'
  | 'javascript'
  | 'python'
  | 'go'
  | 'java'
  | 'kotlin'
  | 'ruby'
  | 'rust'
  | 'csharp'
  | 'unknown';

export interface TechStack {
  language: SupportedLanguage;
  /** Runtime environment: 'node', 'deno', 'bun', 'python3', 'jvm', etc. */
  runtime?: string;
  /** Package manager detected */
  packageManager?:
    | 'npm'
    | 'yarn'
    | 'pnpm'
    | 'bun'
    | 'pip'
    | 'poetry'
    | 'go'
    | 'cargo'
    | 'maven'
    | 'gradle'
    | 'bundler';
  /** Primary framework: 'react', 'nextjs', 'vue', 'angular', 'express', 'fastapi', 'django', 'rails', 'gin', etc. */
  framework?: string;
  /** UI library if any: 'tailwind', 'mui', 'chakra', 'antd', 'shadcn', etc. */
  uiLibrary?: string;
  /** Detected databases / ORMs: ['postgres', 'supabase', 'prisma', 'mongodb', 'sequelize', etc.] */
  databases: string[];
  /** Testing framework: 'jest', 'vitest', 'pytest', 'go test', 'rspec', etc. */
  testingFramework?: string;
  /** Build tool: 'vite', 'webpack', 'esbuild', 'tsc', 'rollup', 'turbo', etc. */
  buildTool?: string;
  /** Key production dependencies (top 20) */
  dependencies: string[];
  /** Key dev dependencies (top 10) */
  devDependencies: string[];
}

// ============ Architecture ============

export type ProjectType =
  | 'spa'
  | 'fullstack'
  | 'api-only'
  | 'monorepo'
  | 'microservice'
  | 'library'
  | 'cli'
  | 'unknown';

export interface ArchitectureInfo {
  projectType: ProjectType;
  /** Detected structural patterns */
  patterns: string[];
  /** Detected source root directory relative to projectRoot */
  srcDir: string;
  /** Detected test directory or convention */
  testDir: string;
  /** Is Docker present? */
  hasDocker: boolean;
  /** CI/CD platform: 'github-actions', 'circleci', 'gitlab-ci', 'jenkins', etc. */
  ciPlatform?: string;
  /** Linting tool: 'eslint', 'biome', 'flake8', 'ruff', 'golangci-lint', etc. */
  linting?: string;
  /** Formatter: 'prettier', 'black', 'gofmt', 'rustfmt', etc. */
  formatting?: string;
  /** Inferred naming conventions and file structure rules */
  conventions: string;
}

// ============ Project Knowledge (full snapshot) ============

export interface ProjectKnowledge {
  /** Schema version — bump when shape changes to invalidate cache */
  version: number;
  generatedAt: string;
  projectRoot: string;
  repoUrl?: string;
  techStack: TechStack;
  architecture: ArchitectureInfo;
  codebase: CodebaseKnowledge;
  deployment: DeploymentKnowledge;
  /** Compact ~1500-char prompt-ready summary injected into every implementation prompt */
  promptSummary: string;
}

// ============ Codebase Knowledge ============

export interface CodebaseKnowledge {
  generatedAt: string;
  summary: string;
  /** Map of component name (e.g. "BudgetTracker") → list of files that import it (empty = orphaned) */
  componentImports: Record<string, string[]>;
}

// ============ Deployment Knowledge ============

export interface DeploymentKnowledge {
  generatedAt: string;
  /** Primary database technology detected ('supabase', 'prisma', 'drizzle', 'mongodb', 'postgres', 'none', etc.) */
  database: string;
  pipelines: Array<{
    name: string;
    type: 'auto' | 'manual';
    trigger: string;
    target: string;
    details: string;
  }>;
  /** All migration files with their operations */
  pendingMigrations: string[];
  /** Migration files directory relative to projectRoot, or null */
  migrationDir: string | null;
  /** Microservice/sub-service directories detected in project root with their deploy commands */
  serviceDirs: Array<{ name: string; path: string; deployCmd: string }>;
  /** Serverless/edge function directory relative to projectRoot, or null */
  serverlessFunctionDir: string | null;
  /** DB tables/collections with their columns/fields (generic — replaces supabaseTables) */
  dbTables: Record<string, string[]>;
  /** RLS policies per table (PostgreSQL/Supabase only — empty for other databases) */
  rlsPolicies: Record<string, string[]>;
  /** SECURITY DEFINER functions that bypass RLS (PostgreSQL/Supabase only) */
  securityDefinerFunctions: string[];
  /** Serverless/edge function names detected in serverlessFunctionDir */
  edgeFunctions: string[];
  /** Compact summary for prompt injection */
  summary: string;
}

/** Checklist item produced by the deployment verifier */
export interface VerificationCheck {
  name: string;
  status: 'pass' | 'fail' | 'warning' | 'skipped';
  message: string;
  /** If actionable, what the user needs to do */
  requiredAction?: string;
}

/** Result of running all deployment verification checks */
export interface VerificationResult {
  allPassed: boolean;
  checks: VerificationCheck[];
  /** Summary of required manual actions */
  manualActions: string[];
}

// ============ Task Queue System ============

export type TaskType = 'feature' | 'bug' | 'improvement';
export type TaskPriority = 1 | 2 | 3 | 4 | 5; // 1=Critical, 2=High, 3=Normal, 4=Low, 5=Backlog

export interface TaskItem {
  id: string;
  type: TaskType;
  title: string;
  description: string;
  priority: TaskPriority;
  status: FeatureStatus | 'paused';
  source: 'roadmap' | 'manual';
  pauseReason?: string;
  createdAt: string;
  updatedAt: string;
}

export interface TaskQueueData {
  version: number;
  queue: TaskItem[];
  nextBugId: number;
}

// ============ Feedback System ============

export interface FeedbackEntry {
  id: string;
  timestamp: string;
  category: 'general' | 'feature-specific' | 'code-quality' | 'approach';
  featureId: string | null;
  text: string;
}

export interface FeedbackData {
  version: number;
  entries: FeedbackEntry[];
  lastSessionAt: string | null;
}

// ============ Project Registry ============

export interface ProjectEntry {
  id: string;
  name: string;
  description: string;
  projectRoot: string; // where the source code lives
  dataDir: string; // where agent files live (settings.json, task-queue.json, etc.)
  statePath: string; // explicit path to agent-state.json (may differ from dataDir for legacy)
  agentPort: number; // port the per-project agent listens on (deployed at dataDir/agent/)
  createdAt: string;
  lastAccessedAt: string;
  paused?: boolean; // user-toggled pause; absent/false = active
}

export interface ProjectsRegistry {
  version: number;
  activeProjectId: string | null;
  projects: ProjectEntry[];
}

// ============ Global Settings ============

export interface GlobalSettings {
  llm: {
    provider: LLMProvider;
    model: string;
    apiKey: string;
    maxRetries: number;
    rateLimitSleepMs: number;
    maxTurns: number;
    customCommand?: string;
  };
  email: {
    resendApiKey: string;
    fromName: string;
    fromAddress: string;
    recipientEmail: string;
  };
  git: {
    autoCommit: boolean;
    autoPush: boolean;
    branch: string;
  };
  /** SaaS hub publish config — agents push status/analysis here when configured */
  hubSync: {
    enabled: boolean;
    /** Base URL of the hosted Trippie hub, e.g. https://app.trippie.dev */
    hubUrl: string;
    /** Agent API key issued by the hub */
    apiKey: string;
  };
}
