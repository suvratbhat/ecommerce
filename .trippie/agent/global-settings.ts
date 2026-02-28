import fs from 'fs';
import path from 'path';
import type { GlobalSettings, LLMProvider } from './types.js';

const GLOBAL_SETTINGS_FILE = 'global-settings.json';

const DEFAULTS: GlobalSettings = {
  llm: {
    provider: 'claude-code',
    model: 'claude-sonnet-4-6',
    apiKey: '',
    maxRetries: 3,
    rateLimitSleepMs: 60_000,
    maxTurns: 25,
  },
  email: {
    resendApiKey: '',
    fromName: 'Trippie',
    fromAddress: 'onboarding@resend.dev',
    recipientEmail: '',
  },
  git: {
    autoCommit: true,
    autoPush: true,
    branch: 'main',
  },
  hubSync: {
    enabled: true,
    hubUrl: '',
    apiKey: '',
  },
};

/**
 * Load global settings from agent/global-settings.json.
 * If the file doesn't exist, migrates LLM/email/git values from agent/settings.json.
 */
export function loadGlobalSettings(agentDir: string): GlobalSettings {
  const gPath = path.join(agentDir, GLOBAL_SETTINGS_FILE);

  if (fs.existsSync(gPath)) {
    try {
      const raw = JSON.parse(fs.readFileSync(gPath, 'utf-8'));
      return mergeWithDefaults(raw);
    } catch {
      console.error('[GlobalSettings] Corrupt global-settings.json, using defaults');
    }
  }

  // Auto-migrate from existing settings.json
  const migrated = migrateFromSettings(agentDir);
  saveGlobalSettings(migrated, agentDir);
  return migrated;
}

/** Atomically write global settings */
export function saveGlobalSettings(settings: GlobalSettings, agentDir: string): void {
  const gPath = path.join(agentDir, GLOBAL_SETTINGS_FILE);
  const tmp = gPath + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(settings, null, 2), 'utf-8');
  fs.renameSync(tmp, gPath);
}

/**
 * Resolve the effective LLM config for a project.
 * If the project's settings.json has `llmOverride.enabled = true`, that wins.
 * Otherwise the global LLM settings are used.
 */
export function resolveEffectiveLLM(
  globalSettings: GlobalSettings,
  projectSettingsPath: string
): GlobalSettings['llm'] {
  try {
    if (fs.existsSync(projectSettingsPath)) {
      const proj = JSON.parse(fs.readFileSync(projectSettingsPath, 'utf-8'));
      if (proj?.llmOverride?.enabled) {
        return {
          provider: (proj.llmOverride.provider as LLMProvider) || globalSettings.llm.provider,
          model: proj.llmOverride.model || globalSettings.llm.model,
          apiKey: proj.llmOverride.apiKey || globalSettings.llm.apiKey,
          maxRetries: proj.llmOverride.maxRetries ?? globalSettings.llm.maxRetries,
          rateLimitSleepMs:
            proj.llmOverride.rateLimitSleepMs ?? globalSettings.llm.rateLimitSleepMs,
          maxTurns: proj.llmOverride.maxTurns ?? globalSettings.llm.maxTurns,
          customCommand: proj.llmOverride.customCommand,
        };
      }
    }
  } catch {
    // fall through to global
  }
  return globalSettings.llm;
}

/** Read existing settings.json and extract global fields for migration */
function migrateFromSettings(agentDir: string): GlobalSettings {
  const result = mergeWithDefaults({});
  try {
    const settingsPath = path.join(agentDir, 'settings.json');
    if (fs.existsSync(settingsPath)) {
      const saved = JSON.parse(fs.readFileSync(settingsPath, 'utf-8'));
      if (saved?.llm) {
        result.llm = { ...result.llm, ...saved.llm };
      }
      if (saved?.email) {
        result.email = { ...result.email, ...saved.email };
      }
      if (saved?.git) {
        result.git = { ...result.git, ...saved.git };
      }
    }
  } catch {
    // use defaults
  }
  console.log('[GlobalSettings] Migrated from settings.json → global-settings.json');
  return result;
}

function mergeWithDefaults(raw: Partial<GlobalSettings>): GlobalSettings {
  return {
    llm: { ...DEFAULTS.llm, ...(raw.llm ?? {}) },
    email: { ...DEFAULTS.email, ...(raw.email ?? {}) },
    git: { ...DEFAULTS.git, ...(raw.git ?? {}) },
    hubSync: { ...DEFAULTS.hubSync, ...(raw.hubSync ?? {}) },
  };
}
