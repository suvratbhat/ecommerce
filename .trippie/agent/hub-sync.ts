/**
 * hub-sync.ts
 *
 * Fire-and-forget push layer for local project agents → hosted SaaS hub.
 *
 * Design principles:
 *  - Push is always non-blocking; errors are logged but never crash the agent.
 *  - The agent is the source of truth and always saves locally first.
 *  - If the hub is unreachable, local operation continues unaffected.
 *
 * Future:
 *  - Add an outbox queue (SQLite / JSON) for offline buffering + retry.
 *  - Support webhook signatures so the hub can verify push authenticity.
 */

import type { GlobalSettings } from './types.js';

export type HubSyncConfig = GlobalSettings['hubSync'] & {
  /** Stable project identifier issued by the hub when the project is registered */
  projectId?: string;
};

export type PushTopic =
  | 'status'      // agent heartbeat / online-offline
  | 'state'       // full agent-state.json snapshot
  | 'tasks'       // task-queue snapshot
  | 'analysis'    // project-knowledge.json rebuild result
  | 'settings'    // project settings changed
  | 'logs';       // log tail (last N lines after a run)

/**
 * Push a payload to the hub for a given topic.
 * Safe to call from anywhere — never throws.
 */
export async function pushToHub(
  topic: PushTopic,
  payload: unknown,
  cfg: HubSyncConfig
): Promise<void> {
  if (!cfg.enabled || !cfg.hubUrl || !cfg.apiKey) return;

  const projectId = cfg.projectId ?? 'unknown';
  const url = `${cfg.hubUrl.replace(/\/$/, '')}/api/hub/agents/${projectId}/${topic}`;

  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${cfg.apiKey}`,
        'X-Trippie-Version': '1',
      },
      body: JSON.stringify({ topic, projectId, ts: new Date().toISOString(), payload }),
      // Hard timeout so a slow hub never blocks the agent
      signal: AbortSignal.timeout(5_000),
    });

    if (!res.ok) {
      console.warn(`[HubSync] Push "${topic}" rejected by hub: ${res.status}`);
    }
  } catch (err) {
    // Network error, timeout, or hub down — swallow silently
    console.warn(`[HubSync] Push "${topic}" failed (hub unreachable): ${(err as Error).message}`);
  }
}

/**
 * Convenience: push agent online/offline heartbeat.
 */
export function pushStatus(
  status: 'online' | 'running' | 'idle' | 'offline',
  cfg: HubSyncConfig,
  extra?: Record<string, unknown>
): void {
  void pushToHub('status', { status, ...extra }, cfg);
}
