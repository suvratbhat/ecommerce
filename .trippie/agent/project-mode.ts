import fs from 'fs';
import path from 'path';
import type {
  ProjectMode,
  TemplateType,
  ImportResult,
  GenerateRoadmapResult,
  GreenfieldOverview,
  AgentConfig,
} from './types.js';
import { parseRoadmap } from './roadmap-parser.js';
import type { TaskQueue } from './task-queue.js';
import type { StateManager } from './state-manager.js';
import { callLLMForText } from './llm-text.js';

// ─── File path resolution ─────────────────────────────────────────────────────

/** User-editable files live in agentDir (created when user first saves) */
const USER_FILE_NAMES: Record<TemplateType, string> = {
  'brownfield-roadmap': 'brownfield-roadmap.md',
  'greenfield-overview': 'greenfield-overview.md',
  'greenfield-generated': 'greenfield-generated-roadmap.md',
};

/** Default templates ship with Trippie; never overwritten by user actions */
const DEFAULT_TEMPLATE_NAMES: Record<TemplateType, string> = {
  'brownfield-roadmap': path.join('templates', 'brownfield-template.md'),
  'greenfield-overview': path.join('templates', 'greenfield-template.md'),
  'greenfield-generated': path.join('templates', 'greenfield-template.md'),
};

export function getUserFilePath(type: TemplateType, agentDir: string): string {
  return path.join(agentDir, USER_FILE_NAMES[type]);
}

/** Returns user file path if it exists, else the default template path */
export function getTemplatePath(type: TemplateType, agentDir: string): string {
  const userPath = getUserFilePath(type, agentDir);
  if (fs.existsSync(userPath)) return userPath;
  return path.join(agentDir, DEFAULT_TEMPLATE_NAMES[type]);
}

/** Read template content — user file if it exists, else default template */
export function readTemplate(type: TemplateType, agentDir: string): string {
  const filePath = getTemplatePath(type, agentDir);
  if (!fs.existsSync(filePath)) {
    return `<!-- Template not found at: ${filePath}\n     The templates/ directory may be missing. -->\n`;
  }
  return fs.readFileSync(filePath, 'utf-8');
}

/** Atomic write — tmp-rename pattern matching existing codebase conventions */
export function saveUserTemplate(type: TemplateType, content: string, agentDir: string): void {
  const filePath = getUserFilePath(type, agentDir);
  const tmpPath = filePath + '.tmp';
  fs.writeFileSync(tmpPath, content, 'utf-8');
  fs.renameSync(tmpPath, filePath);
}

// ─── Mode persistence ─────────────────────────────────────────────────────────

export function getProjectMode(settingsPath: string): ProjectMode {
  if (!fs.existsSync(settingsPath)) return 'brownfield';
  try {
    const settings = JSON.parse(fs.readFileSync(settingsPath, 'utf-8')) as Record<string, unknown>;
    const mode = settings.projectMode as string | undefined;
    return mode === 'greenfield' ? 'greenfield' : 'brownfield';
  } catch {
    return 'brownfield';
  }
}

export function setProjectMode(settingsPath: string, mode: ProjectMode): void {
  let existing: Record<string, unknown> = {};
  if (fs.existsSync(settingsPath)) {
    try {
      existing = JSON.parse(fs.readFileSync(settingsPath, 'utf-8')) as Record<string, unknown>;
    } catch {
      /* start fresh */
    }
  }
  const updated = { ...existing, projectMode: mode };
  const tmpPath = settingsPath + '.tmp';
  fs.writeFileSync(tmpPath, JSON.stringify(updated, null, 2), 'utf-8');
  fs.renameSync(tmpPath, settingsPath);
}

// ─── Brownfield import ────────────────────────────────────────────────────────

/**
 * Parse a roadmap file and sync its features into the task queue + state manager.
 * Works for both brownfield (user's roadmap) and greenfield (generated roadmap).
 */
export function importRoadmapFromPath(
  roadmapFilePath: string,
  taskQueue: TaskQueue,
  stateManager: StateManager
): ImportResult {
  if (!fs.existsSync(roadmapFilePath)) {
    throw new Error(
      `Roadmap file not found: ${roadmapFilePath}\n` +
        'Save your roadmap in the editor first, then click Import.'
    );
  }

  const features = parseRoadmap(roadmapFilePath);
  if (features.length === 0) {
    throw new Error(
      'No features found in roadmap. Check the format:\n' +
        'Month N: Theme\n\nN.N Feature Title\nWhat: ...\n...'
    );
  }

  stateManager.reimportFromRoadmap(features);
  const imported = taskQueue.syncFromRoadmap(features);

  return {
    imported,
    features: features.map((f) => f.id),
  };
}

// ─── Greenfield roadmap generation ───────────────────────────────────────────

const ROADMAP_SYSTEM_PROMPT = `You are a software architect creating a development roadmap for a software project.
Output ONLY valid markdown in the exact Trippie roadmap format shown below — no introduction, no explanation, no commentary outside the feature blocks.

Required format:
Month 1: [Theme Name]

1.1 Feature Title
What: [one sentence — what this feature does for the user]
AI Approach: [how an AI coding agent will implement it, mentioning specific patterns/libraries]
How it works:
  - [concrete step or behavior]
  - [concrete step or behavior]
  - [concrete step or behavior]
Files: New src/path/file.ts, update src/path/other.ts
Cost: $0
Impact: HIGH - [why this matters]

1.2 Next Feature...

Month 2: [Theme Name]
...

Rules:
- Group exactly 4 features per month
- Use the tech stack from the project overview for realistic file paths
- Impact: HIGH for features 1-2 per month, MEDIUM for features 3-4
- Each feature needs all 7 fields: What, AI Approach, How it works (3+ bullets), Files, Cost, Impact
- File paths must use the correct extension for the tech stack (React → .tsx, Python → .py, etc.)
- Output nothing except the month/feature blocks`;

/**
 * Generate a Trippie roadmap from a greenfield project overview using the configured LLM.
 * Falls back to pattern-based generation if no API key is available.
 */
export async function generateGreenfieldRoadmap(
  overviewContent: string,
  config: AgentConfig
): Promise<GenerateRoadmapResult> {
  // Try LLM generation first (claude-code uses CLI subprocess — no apiKey needed)
  if (config.llm.apiKey || config.llm.provider === 'claude-code') {
    try {
      const roadmap = await callLLMForText(ROADMAP_SYSTEM_PROMPT, overviewContent, config);
      const trimmed = roadmap.trim();
      if (trimmed.length > 100) {
        const featureCount = (trimmed.match(/^\d+\.\d+\s+/gm) || []).length;
        const monthCount = (trimmed.match(/^Month\s+\d+/gim) || []).length;
        return { roadmap: trimmed, featureCount, monthCount, usedLLM: true };
      }
    } catch (err) {
      console.warn(
        '[ProjectMode] LLM generation failed, falling back to pattern-based:',
        err instanceof Error ? err.message : String(err)
      );
    }
  }

  // Pattern-based fallback
  return generatePatternRoadmap(overviewContent);
}

/**
 * Returns a ~200-char summary of a greenfield overview for prompt injection.
 * Synchronous — no LLM call.
 */
export function getGreenfieldProjectSummary(overviewContent: string): string {
  const overview = parseGreenfieldOverview(overviewContent);
  const techParts = [
    overview.techStack.framework || overview.techStack.language,
    overview.techStack.database,
    overview.techStack.hosting,
  ]
    .filter(Boolean)
    .join(', ');

  const parts = [
    `Project: ${overview.projectName}`,
    `Domain: ${overview.domain}`,
    techParts ? `Tech: ${techParts}` : '',
    overview.goals.length > 0 ? `Goals: ${overview.goals.slice(0, 2).join('; ')}` : '',
  ].filter(Boolean);

  return parts.join(' | ').slice(0, 200);
}

// ─── Pattern-based fallback generator ────────────────────────────────────────

function generatePatternRoadmap(overviewContent: string): GenerateRoadmapResult {
  const overview = parseGreenfieldOverview(overviewContent);
  const features =
    overview.plannedFeatures.length > 0
      ? overview.plannedFeatures
      : // Default feature set when the user submitted an unfilled template
        [
          {
            title: 'User Authentication & Registration',
            rawLine: '1. User Authentication & Registration',
          },
          { title: 'Core Feature Implementation', rawLine: '2. Core Feature Implementation' },
          { title: 'User Dashboard & Settings', rawLine: '3. User Dashboard & Settings' },
          { title: 'Data Export & Reporting', rawLine: '4. Data Export & Reporting' },
        ];

  const FEATURES_PER_MONTH = 4;
  const months: (typeof features)[] = [];
  for (let i = 0; i < features.length; i += FEATURES_PER_MONTH) {
    months.push(features.slice(i, i + FEATURES_PER_MONTH));
  }

  const lines: string[] = [
    `<!-- Generated by Trippie via pattern matching (configure an API key in Settings for LLM generation) -->`,
    '',
  ];

  months.forEach((monthFeatures, monthIdx) => {
    const monthNum = monthIdx + 1;
    const theme = deriveMonthTheme(monthFeatures.map((f) => f.title));
    lines.push(`Month ${monthNum}: ${theme}`, '');

    monthFeatures.forEach((feat, featIdx) => {
      const id = `${monthNum}.${featIdx + 1}`;
      lines.push(buildPatternFeature(id, feat.title, overview), '');
    });
  });

  const roadmap = lines.join('\n');
  return {
    roadmap,
    featureCount: features.length,
    monthCount: months.length,
    usedLLM: false,
  };
}

// ─── Overview parser ──────────────────────────────────────────────────────────

function parseGreenfieldOverview(content: string): GreenfieldOverview {
  const lines = content.split('\n');
  let currentSection = '';
  let projectName = 'My Project';
  let domain = 'web application';
  const goals: string[] = [];
  const techStack = {
    language: 'typescript',
    framework: '',
    database: '',
    hosting: '',
    extras: [] as string[],
  };
  const plannedFeatures: GreenfieldOverview['plannedFeatures'] = [];

  for (const rawLine of lines) {
    const line = rawLine.trim();

    if (/^##\s+Project Name/i.test(line)) {
      currentSection = 'name';
      continue;
    }
    if (/^##\s+Domain/i.test(line)) {
      currentSection = 'domain';
      continue;
    }
    if (/^##\s+Goals/i.test(line)) {
      currentSection = 'goals';
      continue;
    }
    if (/^##\s+Tech Stack/i.test(line)) {
      currentSection = 'tech';
      continue;
    }
    if (/^##\s+Planned Features/i.test(line)) {
      currentSection = 'features';
      continue;
    }
    if (/^##\s+/.test(line)) {
      currentSection = '';
      continue;
    }
    if (!line || line.startsWith('#') || line.startsWith('<!--')) continue;

    switch (currentSection) {
      case 'name':
        if (!line.startsWith('-'))
          projectName = line.replace(/^[*_]+|[*_]+$/g, '').trim() || projectName;
        break;
      case 'domain':
        if (!line.startsWith('-')) domain = line.trim() || domain;
        break;
      case 'goals': {
        const cleaned = line
          .replace(/^[-*•]\s*/, '')
          .replace(/^\d+\.\s*/, '')
          .trim();
        if (cleaned) goals.push(cleaned);
        break;
      }
      case 'tech': {
        const techLine = line.replace(/^[-*•]\s*/, '');
        const colonIdx = techLine.indexOf(':');
        if (colonIdx > -1) {
          const key = techLine.slice(0, colonIdx).trim().toLowerCase();
          const val = techLine.slice(colonIdx + 1).trim();
          if (!val || val.startsWith('[')) break;
          if (key === 'language') techStack.language = val.toLowerCase();
          else if (key === 'framework') techStack.framework = val.toLowerCase();
          else if (key === 'database' || key === 'db') techStack.database = val.toLowerCase();
          else if (key === 'hosting' || key === 'deploy' || key === 'deployment')
            techStack.hosting = val.toLowerCase();
          else if (val) techStack.extras.push(val);
        }
        break;
      }
      case 'features': {
        const numbered = line.match(/^\d+\.\s+(.+)/);
        const bullet = line.match(/^[-*•]\s+(.+)/);
        const title = (numbered?.[1] || bullet?.[1] || '').replace(/^\[|\]$/g, '').trim();
        if (title && !title.toLowerCase().startsWith('feature') && !title.startsWith('[')) {
          plannedFeatures.push({ title, rawLine: line });
        }
        break;
      }
    }
  }

  return { projectName, domain, goals, techStack, plannedFeatures };
}

// ─── Pattern feature builder ──────────────────────────────────────────────────

const FEATURE_TYPES: Record<string, string[]> = {
  auth: ['auth', 'login', 'signup', 'register', 'password', 'oauth', 'session', 'jwt'],
  dashboard: ['dashboard', 'overview', 'analytics', 'stats', 'metrics', 'chart', 'report'],
  payment: ['payment', 'billing', 'stripe', 'checkout', 'subscription', 'invoice', 'pricing'],
  search: ['search', 'filter', 'query', 'find', 'browse', 'discover'],
  notification: ['notification', 'alert', 'email', 'push', 'webhook', 'reminder'],
  api: ['api', 'endpoint', 'integration', 'webhook', 'rest', 'graphql', 'sync'],
  export: ['export', 'download', 'pdf', 'csv', 'print'],
  settings: ['settings', 'preferences', 'profile', 'account', 'configuration'],
};

function detectType(title: string): string {
  const lower = title.toLowerCase();
  for (const [type, kws] of Object.entries(FEATURE_TYPES)) {
    if (kws.some((kw) => lower.includes(kw))) return type;
  }
  return 'crud';
}

function buildPatternFeature(id: string, title: string, ov: GreenfieldOverview): string {
  const type = detectType(title);
  const isReact =
    ov.techStack.framework.includes('react') || ov.techStack.framework.includes('next');
  const isSupa = ov.techStack.database.includes('supabase');
  const ext = isReact ? 'tsx' : 'ts';
  const name = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .slice(0, 35);
  const Pascal = title
    .replace(/[^a-zA-Z0-9 ]/g, '')
    .split(' ')
    .map((w) => w[0]?.toUpperCase() + w.slice(1).toLowerCase())
    .join('');
  const impact = parseInt(id.split('.')[1] || '1') <= 2 ? 'HIGH' : 'MEDIUM';

  const descriptions: Record<string, string> = {
    auth: `Allow users to securely authenticate and access ${ov.projectName}.`,
    dashboard: `Provide a visual overview of key ${ov.projectName} metrics and activity.`,
    payment: `Process ${title.toLowerCase()} with error handling and receipt generation.`,
    search: `Enable users to ${title.toLowerCase()} with real-time results and filters.`,
    notification: `Send timely ${title.toLowerCase()} to keep users informed of key events.`,
    api: `Implement ${title.toLowerCase()} with authentication and structured responses.`,
    export: `Generate ${title.toLowerCase()} from current data with download support.`,
    settings: `Allow users to configure ${title.toLowerCase()} that persist across sessions.`,
    crud: `Enable users to manage ${title.toLowerCase()} with full CRUD operations.`,
  };

  const approaches: Record<string, string> = {
    auth: isSupa
      ? 'Supabase Auth with RLS policies; protected route middleware'
      : 'JWT auth with bcrypt; httpOnly cookie sessions',
    dashboard: 'Aggregate data server-side; render with recharts; 60s auto-refresh',
    payment: 'Stripe Elements for card capture; webhook handler for async events',
    search: 'Debounced input → full-text index query → URL-synced filters',
    notification: isSupa
      ? 'Supabase Edge Function sends email via Resend; realtime subscription for in-app'
      : 'Queue-based email delivery; in-app notification store',
    api: isSupa
      ? 'Supabase Edge Function with JWT verification; zod schema validation'
      : 'REST handler with auth middleware; structured JSON responses',
    export: 'Server-side data aggregation; client-side PDF/CSV generation; streaming download',
    settings: isSupa
      ? 'Supabase profiles table with RLS; optimistic saves'
      : 'DB-persisted preferences; debounced auto-save',
    crud: isSupa
      ? 'Supabase client queries with RLS; optimistic UI updates'
      : 'REST API calls with React Query caching and background refresh',
  };

  const bullets: Record<string, string[]> = {
    auth: [
      'User submits form with client-side validation',
      isSupa
        ? 'Supabase Auth creates session and returns JWT'
        : 'Server validates credentials and sets secure session cookie',
      'Protected routes redirect unauthenticated users to login',
      'Session refresh runs silently before expiry',
    ],
    dashboard: [
      'On mount, fetch aggregated metrics with loading skeleton',
      'Data rendered in responsive grid of stat cards and charts',
      'Auto-refreshes every 60 seconds; manual refresh button available',
      'Empty and error states handled with clear user messages',
    ],
    payment: [
      'User fills payment form with Stripe Elements',
      'PaymentIntent created server-side; confirmed client-side',
      'Webhook handler processes async events (success, failure)',
      'Receipt email sent on success; retry prompt shown on failure',
    ],
    search: [
      'Input debounced 300ms to avoid excessive requests',
      'Query hits search index; results show highlighted matches',
      'URL params updated for shareable and back-button-friendly state',
      'Empty state shows suggestions and clear-filters affordance',
    ],
    notification: [
      'Event triggers notification creation',
      isSupa
        ? 'Edge Function sends email with branded HTML template'
        : 'Worker processes queue job and sends via email provider',
      'Notification record updated with delivery status',
      'In-app bell shows unread count; click marks as read',
    ],
    api: [
      'Request arrives with Authorization header',
      isSupa
        ? 'Edge Function verifies JWT with Supabase admin client'
        : 'Middleware validates token and attaches user to context',
      'Handler executes business logic with validated inputs',
      'Response follows consistent envelope: { data, error, meta }',
    ],
    export: [
      'User clicks export button; loading indicator shown',
      'Data fetched and structured from current filtered view',
      'File created with correct MIME type and Content-Disposition',
      'Browser triggers download; success toast shown',
    ],
    settings: [
      'Page loads current preferences from API with skeleton',
      'Form fields pre-populated; changes trigger debounced auto-save',
      'Saved indicator shown on success; error toast on failure',
      'Changes applied immediately without page reload',
    ],
    crud: [
      `List view shows paginated ${title.toLowerCase()} with sortable columns`,
      'Create/Edit form validates inputs with inline error messages',
      'Optimistic update applied immediately; rolled back on error',
      'Delete requires confirmation; soft-delete used for safety',
    ],
  };

  const filesList: string[] = [];
  if (isReact) filesList.push(`New src/components/${Pascal}.${ext}`);
  if (type !== 'ui') filesList.push(`New src/services/${name}Service.ts`);
  if (isSupa && ['auth', 'crud', 'payment', 'settings'].includes(type)) {
    filesList.push(
      `New supabase/migrations/${new Date()
        .toISOString()
        .replace(/[-T:Z.]/g, '')
        .slice(0, 14)}_${name}.sql`
    );
  }
  if (!isReact && type !== 'api') filesList.push(`update src/index.ts`);

  return [
    `${id} ${title}`,
    `What: ${descriptions[type]}`,
    `AI Approach: ${approaches[type]}`,
    `How it works:`,
    ...(bullets[type] || bullets.crud).map((b) => `  - ${b}`),
    `Files: ${filesList.join(', ') || `New src/${name}.ts`}`,
    `Cost: $0`,
    `Impact: ${impact} - Core feature for ${ov.projectName}`,
  ].join('\n');
}

function deriveMonthTheme(titles: string[]): string {
  const combined = titles.join(' ').toLowerCase();
  if (combined.match(/auth|login|user|account|register/)) return 'Foundation & Authentication';
  if (combined.match(/dashboard|analytic|chart|metric|report/)) return 'Analytics & Insights';
  if (combined.match(/payment|billing|subscription|invoice/)) return 'Monetization';
  if (combined.match(/api|integration|webhook/)) return 'Integrations & API';
  if (combined.match(/notification|alert|email/)) return 'Engagement & Notifications';
  if (combined.match(/search|filter|discover/)) return 'Discovery & Search';
  if (combined.match(/export|download|pdf|csv/)) return 'Reporting & Export';
  if (combined.match(/setting|profile|preference/)) return 'Personalization & Settings';
  return 'Core Features';
}
