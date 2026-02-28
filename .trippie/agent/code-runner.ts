import { spawn } from 'child_process';
import type { AgentConfig, LLMProvider, CodeRunResult } from './types.js';

// ─── Error-pattern detection ──────────────────────────────────────────────────

const RATE_LIMIT_PATTERNS = [
  /rate.?limit/i,
  /too many requests/i,
  /429/,
  /quota exceeded/i,
  /retry.?after/i,
  /hit your limit/i,
  /usage cap/i,
];

const CONTEXT_LIMIT_PATTERNS = [
  /context.?length/i,
  /token.?limit/i,
  /maximum.?context/i,
  /too.?long/i,
  /context.?window/i,
  /ran out of context/i,
];

// ─── Provider profiles ────────────────────────────────────────────────────────

interface ProviderProfile {
  /** CLI binary to spawn */
  binary: string;
  /** Build the argument list for this provider */
  buildArgs: (model: string, maxTurns: number) => string[];
  /** Environment variable name that holds this provider's API key */
  apiKeyEnvVar: string;
}

const PROVIDER_PROFILES: Record<Exclude<LLMProvider, 'custom'>, ProviderProfile> = {
  'claude-code': {
    binary: 'claude',
    buildArgs: (model, maxTurns) => [
      '-p',
      '--dangerously-skip-permissions',
      '--max-turns',
      String(maxTurns),
      '--output-format',
      'text',
      ...(model ? ['--model', model] : []),
    ],
    apiKeyEnvVar: 'ANTHROPIC_API_KEY',
  },

  'openai-codex': {
    binary: 'codex',
    buildArgs: (model, maxTurns) => [
      '--quiet',
      ...(model ? ['--model', model] : []),
      ...(maxTurns ? ['--max-turns', String(maxTurns)] : []),
    ],
    apiKeyEnvVar: 'OPENAI_API_KEY',
  },

  'gemini-cli': {
    binary: 'gemini',
    buildArgs: (model, _maxTurns) => [
      '--yolo', // auto-accept tool calls (Gemini CLI flag)
      ...(model ? ['--model', model] : []),
    ],
    apiKeyEnvVar: 'GEMINI_API_KEY',
  },

  aider: {
    binary: 'aider',
    buildArgs: (model, _maxTurns) => [
      '--yes', // auto-accept all changes
      '--no-git', // Trippie handles git
      '--no-auto-commits',
      ...(model ? ['--model', model] : []),
    ],
    apiKeyEnvVar: 'OPENAI_API_KEY', // aider uses provider-specific keys; user sets LLM_API_KEY
  },
};

// ─── Build spawn params from config ──────────────────────────────────────────

function resolveSpawnParams(config: AgentConfig): {
  binary: string;
  args: string[];
  apiKeyEnvVar: string;
} {
  const { provider, model, maxTurns, customCommand } = config.llm;

  if (provider === 'custom') {
    if (!customCommand) {
      throw new Error('LLM_PROVIDER=custom requires LLM_CUSTOM_COMMAND to be set in agent/.env');
    }
    // Custom: user controls the full command; split on first space to get binary + rest
    const parts = customCommand.trim().split(/\s+/);
    return { binary: parts[0], args: parts.slice(1), apiKeyEnvVar: 'LLM_API_KEY' };
  }

  const profile = PROVIDER_PROFILES[provider];
  return {
    binary: profile.binary,
    args: profile.buildArgs(model, maxTurns),
    apiKeyEnvVar: profile.apiKeyEnvVar,
  };
}

// ─── Main runner ──────────────────────────────────────────────────────────────

/** Invoke the configured LLM coding agent in autonomous mode */
export function runLLM(prompt: string, config: AgentConfig): Promise<CodeRunResult> {
  return new Promise((resolve) => {
    const startTime = Date.now();
    let stdout = '';
    let stderr = '';

    const { binary, args, apiKeyEnvVar } = resolveSpawnParams(config);

    // Build the child process environment
    // • Remove CLAUDECODE to avoid "nested session" errors with Claude Code
    // • Inject the API key under the name the CLI expects
    // • Set CI=true + TERM=dumb for gemini-cli to disable node-pty PTY allocation
    //   (AttachConsole fails when spawned headlessly without a Windows console)
    const env: NodeJS.ProcessEnv = { ...process.env };
    delete env.CLAUDECODE;
    if (config.llm.apiKey) {
      env[apiKeyEnvVar] = config.llm.apiKey;
    }
    if (config.llm.provider === 'gemini-cli') {
      env.CI = 'true';
      env.TERM = 'dumb';
      env.NO_COLOR = '1';
      // Disables @lydell/node-pty ConPTY for shell tool execution.
      // Without this, node-pty spawns conpty_console_list_agent.js which calls
      // AttachConsole() — fails when running headlessly with no Windows console.
      env.GEMINI_PTY_INFO = 'child_process';
    }

    const cmdDisplay = [binary, ...args].join(' ');
    console.log(
      `[CodeRunner] Provider: ${config.llm.provider} | Model: ${config.llm.model || '(default)'}`
    );
    console.log(`[CodeRunner] Spawning: ${cmdDisplay}`);
    console.log(`[CodeRunner] Prompt: ${prompt.length} chars (piped via stdin)`);
    console.log(`[CodeRunner] CWD: ${config.projectRoot}`);
    console.log(`[CodeRunner] Timeout: 15 minutes`);
    console.log(`[CodeRunner] Waiting for output...\n`);

    const child = spawn(binary, args, {
      cwd: config.projectRoot,
      shell: true,
      env,
      timeout: 15 * 60 * 1000, // 15-minute hard timeout
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    // Deliver the prompt via stdin
    child.stdin.write(prompt);
    child.stdin.end();

    child.stdout.on('data', (data: Buffer) => {
      const chunk = data.toString();
      stdout += chunk;
      process.stdout.write(chunk); // stream to terminal for visibility
    });

    child.stderr.on('data', (data: Buffer) => {
      const chunk = data.toString();
      stderr += chunk;
      process.stderr.write(chunk);
    });

    child.on('close', (code) => {
      const combined = stdout + stderr;
      const isRateLimit = detectPattern(combined, RATE_LIMIT_PATTERNS);
      const isContextLimit = detectPattern(combined, CONTEXT_LIMIT_PATTERNS);
      const durationMs = Date.now() - startTime;
      const durationSec = (durationMs / 1000).toFixed(1);

      console.log(`\n[CodeRunner] Process exited (code=${code}, duration=${durationSec}s)`);
      if (isRateLimit) {
        const resetTime = parseResetTime(combined);
        console.log(
          `[CodeRunner] Rate limit detected${resetTime ? ` — resets at ${resetTime}` : ''}`
        );
      }
      if (isContextLimit) {
        console.log(`[CodeRunner] Context limit detected`);
      }

      resolve({
        success: code === 0,
        output: stdout,
        error: code !== 0 ? stderr || `Exit code ${code}` : null,
        isRateLimit,
        isContextLimit,
        rateLimitResetTime: isRateLimit ? parseResetTime(combined) : null,
        durationMs,
      });
    });

    child.on('error', (err) => {
      const hint = getInstallHint(config.llm.provider);
      console.log(`\n[CodeRunner] Failed to spawn '${binary}': ${err.message}`);
      if (hint) console.log(`[CodeRunner] ${hint}`);
      resolve({
        success: false,
        output: stdout,
        error: `${err.message}${hint ? ` — ${hint}` : ''}`,
        isRateLimit: false,
        isContextLimit: false,
        rateLimitResetTime: null,
        durationMs: Date.now() - startTime,
      });
    });
  });
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

function detectPattern(text: string, patterns: RegExp[]): boolean {
  return patterns.some((p) => p.test(text));
}

function parseResetTime(text: string): string | null {
  const match = text.match(/resets\s+(?:at\s+)?(\d{1,2}:\d{2}\s*(?:am|pm|AM|PM)?)/i);
  return match ? match[1].trim() : null;
}

function getInstallHint(provider: LLMProvider): string {
  switch (provider) {
    case 'claude-code':
      return 'Install Claude Code: npm install -g @anthropic-ai/claude-code';
    case 'openai-codex':
      return 'Install OpenAI Codex CLI: npm install -g @openai/codex';
    case 'gemini-cli':
      return 'Install Gemini CLI: npm install -g @google/gemini-cli';
    case 'aider':
      return 'Install Aider: pip install aider-chat  (https://aider.chat)';
    default:
      return '';
  }
}
