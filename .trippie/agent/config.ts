import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { config as dotenvConfig } from 'dotenv';
import type { AgentConfig, LLMProvider } from './types.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

dotenvConfig({ path: path.join(__dirname, '.env') });

/** Default models per provider when LLM_MODEL is not explicitly set */
const DEFAULT_MODELS: Record<LLMProvider, string> = {
  'claude-code': 'claude-sonnet-4-6',
  'openai-codex': 'gpt-4o',
  'gemini-cli': 'gemini-2.0-flash-lite',
  aider: 'gpt-4o',
  custom: '',
};

/**
 * Resolve the API key for a provider.
 * Priority: LLM_API_KEY → provider-specific well-known env var → empty string.
 */
function resolveApiKey(provider: LLMProvider): string {
  if (process.env.LLM_API_KEY) return process.env.LLM_API_KEY;

  switch (provider) {
    case 'claude-code':
      return process.env.ANTHROPIC_API_KEY || '';
    case 'openai-codex':
      return process.env.OPENAI_API_KEY || '';
    case 'gemini-cli':
      return process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY || '';
    case 'aider':
      // Aider supports many backends; fall back to whichever key is present
      return (
        process.env.OPENAI_API_KEY ||
        process.env.ANTHROPIC_API_KEY ||
        process.env.GEMINI_API_KEY ||
        ''
      );
    case 'custom':
      return '';
    default:
      return '';
  }
}

/** Load persisted settings from settings.json (overrides .env values) */
function loadPersistedSettings(
  projectRoot: string
): Record<string, Record<string, string | number>> {
  const settingsPath = path.join(projectRoot, 'agent', 'settings.json');
  if (!fs.existsSync(settingsPath)) return {};
  try {
    return JSON.parse(fs.readFileSync(settingsPath, 'utf-8'));
  } catch {
    return {};
  }
}

export function loadConfig(): AgentConfig {
  const projectRoot = path.resolve(__dirname, '..');

  // Load persisted UI settings (highest priority overrides)
  const saved = loadPersistedSettings(projectRoot);
  const savedLlm = (saved.llm || {}) as Record<string, string | number>;
  const savedEmail = (saved.email || {}) as Record<string, string>;
  const savedRepo = (saved.repo || {}) as Record<string, string>;

  const provider =
    (savedLlm.provider as LLMProvider) ||
    (process.env.LLM_PROVIDER as LLMProvider) ||
    'claude-code';
  const model =
    (savedLlm.model as string) || process.env.LLM_MODEL || DEFAULT_MODELS[provider] || '';
  const apiKey = (savedLlm.apiKey as string) || resolveApiKey(provider);
  const maxTurns =
    savedLlm.maxTurns !== undefined
      ? Number(savedLlm.maxTurns)
      : parseInt(process.env.LLM_MAX_TURNS || '25', 10);

  // Resolve repo config (settings.json > .env)
  const repoUrl = savedRepo.url || process.env.REPO_URL;
  const repoBranch = savedRepo.branch || process.env.REPO_BRANCH || 'main';
  const repoLocalPath = savedRepo.localPath || undefined;

  // If a repo is configured, derive the project root from it
  const resolvedProjectRoot = repoLocalPath || projectRoot;

  return {
    projectRoot: resolvedProjectRoot,
    roadmapPath: path.join(resolvedProjectRoot, 'docs', '6-months-roadmap.md'),
    statePath: path.join(projectRoot, 'agent-state.json'), // agent state stays in agent dir
    ...(repoUrl
      ? {
          repo: {
            url: repoUrl,
            branch: repoBranch,
            localPath: repoLocalPath,
          },
        }
      : {}),
    email: {
      resendApiKey: process.env.RESEND_API_KEY || '',
      fromName: process.env.EMAIL_FROM_NAME || 'Trippie',
      fromAddress: process.env.EMAIL_FROM_ADDRESS || 'onboarding@resend.dev',
      recipientEmail: savedEmail.recipientEmail || process.env.EMAIL_RECIPIENT || '',
    },
    llm: {
      provider,
      model,
      apiKey,
      maxRetries: 3,
      rateLimitSleepMs: 60_000,
      maxTurns,
      customCommand: process.env.LLM_CUSTOM_COMMAND,
    },
    git: {
      autoCommit: true,
      autoPush: true,
      branch: 'main',
    },
    maxAttemptsPerFeature: 3,
  };
}
