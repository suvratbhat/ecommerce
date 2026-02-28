/**
 * Provider-agnostic text-only LLM caller.
 * Uses the user's configured LLM provider, model, and API key from AgentConfig.
 * Built on Node 18+ built-in fetch — no extra dependencies.
 *
 * Supports: claude-code (Claude CLI subprocess — uses subscription credits),
 *           openai-codex (OpenAI REST API), gemini-cli (Google REST API)
 * Throws for aider/custom (no standard interface).
 */

import { spawn } from 'child_process';
import type { AgentConfig } from './types.js';

/**
 * Call the configured LLM provider with a plain text prompt.
 * Uses exactly the provider + model the user configured in Settings.
 * Throws on HTTP errors or unsupported providers.
 */
export async function callLLMForText(
  systemPrompt: string,
  userPrompt: string,
  config: AgentConfig
): Promise<string> {
  const { provider, apiKey, model } = config.llm;

  // claude-code routes through the Claude CLI subprocess (uses subscription credits, no API key needed)
  if (provider === 'claude-code') {
    return callClaudeCodeCLI(systemPrompt, userPrompt, model);
  }

  if (!apiKey) {
    throw new Error(`No API key configured for provider "${provider}". Set it in Settings.`);
  }
  if (!model) {
    throw new Error(`No model configured for provider "${provider}". Set it in Settings.`);
  }

  switch (provider) {
    case 'openai-codex':
      return callOpenAI(systemPrompt, userPrompt, apiKey, model);

    case 'gemini-cli':
      return callGemini(systemPrompt, userPrompt, apiKey, model);

    case 'aider':
    case 'custom':
    default:
      throw new Error(
        `Provider "${provider}" does not support direct text generation. ` +
          'Switch to claude-code, openai-codex, or gemini-cli in Settings to use LLM-based features.'
      );
  }
}

// ─── Claude Code CLI (subprocess — uses claude.ai subscription credits) ───────

async function callClaudeCodeCLI(
  systemPrompt: string,
  userPrompt: string,
  model: string
): Promise<string> {
  // Build as a single command string (not args array) to avoid Node shell+array deprecation warning
  const parts = ['-p', '--output-format', 'text'];
  if (model) parts.push('--model', model);
  const command = `claude ${parts.join(' ')}`;

  return new Promise((resolve, reject) => {
    // Clear ANTHROPIC_API_KEY so the CLI authenticates via subscription (not direct API key).
    // If ANTHROPIC_API_KEY is set in the environment and has no credits, the CLI would use
    // API key auth and fail. Clearing it forces subscription/OAuth auth instead.
    const env: NodeJS.ProcessEnv = { ...process.env };
    delete env['CLAUDECODE'];
    delete env['ANTHROPIC_API_KEY'];

    const child = spawn(command, { shell: true, stdio: ['pipe', 'pipe', 'pipe'], env });

    // Combine system prompt and user prompt into the stdin message
    const fullPrompt = systemPrompt ? `${systemPrompt}\n\n---\n\n${userPrompt}` : userPrompt;
    child.stdin.write(fullPrompt);
    child.stdin.end();

    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d: Buffer) => {
      stdout += d.toString();
    });
    child.stderr.on('data', (d: Buffer) => {
      stderr += d.toString();
    });

    child.on('close', (code) => {
      if (code !== 0) {
        reject(new Error(`Claude CLI exited with code ${code}: ${stderr.trim() || stdout.trim()}`));
      } else {
        resolve(stdout.trim());
      }
    });

    child.on('error', (err) => reject(new Error(`Failed to spawn claude CLI: ${err.message}`)));
  });
}

// ─── Anthropic REST API ────────────────────────────────────────────────────────

const FETCH_TIMEOUT_MS = 120_000; // 2 min — Gemini can be slow on large prompts

function fetchWithTimeout(url: string, init: RequestInit): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  return fetch(url, { ...init, signal: controller.signal }).finally(() => clearTimeout(timer));
}

async function callAnthropic(
  systemPrompt: string,
  userPrompt: string,
  apiKey: string,
  model: string
): Promise<string> {
  const res = await fetchWithTimeout('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'x-api-key': apiKey,
      'anthropic-version': '2023-06-01',
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      model,
      max_tokens: 4096,
      system: systemPrompt,
      messages: [{ role: 'user', content: userPrompt }],
    }),
  });

  if (!res.ok) {
    const body = await res.text();
    throw new Error(`Anthropic API error ${res.status}: ${body}`);
  }

  const data = (await res.json()) as {
    content: Array<{ type: string; text: string }>;
  };
  return data.content.find((b) => b.type === 'text')?.text ?? '';
}

// ─── OpenAI ───────────────────────────────────────────────────────────────────

async function callOpenAI(
  systemPrompt: string,
  userPrompt: string,
  apiKey: string,
  model: string
): Promise<string> {
  const res = await fetchWithTimeout('https://api.openai.com/v1/chat/completions', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      model,
      max_tokens: 8192,
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: userPrompt },
      ],
    }),
  });

  if (!res.ok) {
    const body = await res.text();
    throw new Error(`OpenAI API error ${res.status}: ${body}`);
  }

  const data = (await res.json()) as {
    choices: Array<{ message: { content: string } }>;
  };
  return data.choices[0]?.message?.content ?? '';
}

// ─── Google Gemini ────────────────────────────────────────────────────────────

async function callGemini(
  systemPrompt: string,
  userPrompt: string,
  apiKey: string,
  model: string
): Promise<string> {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`;

  const res = await fetchWithTimeout(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-goog-api-key': apiKey },
    body: JSON.stringify({
      system_instruction: { parts: [{ text: systemPrompt }] },
      contents: [{ role: 'user', parts: [{ text: userPrompt }] }],
      generationConfig: { maxOutputTokens: 8192 },
    }),
  });

  if (!res.ok) {
    const body = await res.text();
    throw new Error(`Gemini API error ${res.status}: ${body}`);
  }

  const data = (await res.json()) as {
    candidates: Array<{ content: { parts: Array<{ text: string }> } }>;
  };
  return data.candidates[0]?.content?.parts?.map((p) => p.text).join('') ?? '';
}
