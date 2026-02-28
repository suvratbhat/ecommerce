import nodeFs from 'fs';
import type { AgentState, FeatureState, RoadmapFeature, TestResults } from './types.js';

export class StateManager {
  private statePath: string;
  private state: AgentState;

  constructor(statePath: string) {
    this.statePath = statePath;
    this.state = this.load();
  }

  private load(): AgentState {
    if (nodeFs.existsSync(this.statePath)) {
      try {
        return JSON.parse(nodeFs.readFileSync(this.statePath, 'utf-8'));
      } catch {
        console.error('[StateManager] Corrupt state file, starting fresh');
      }
    }
    return {
      version: 1,
      lastRunAt: null,
      lastRunDate: null,
      currentFeatureId: null,
      features: [],
    };
  }

  /** Add any features from the roadmap that aren't yet tracked (startup init — never overwrites) */
  initializeFromRoadmap(features: RoadmapFeature[]): void {
    for (const f of features) {
      if (!this.state.features.find((s) => s.featureId === f.id)) {
        this.state.features.push({
          featureId: f.id,
          status: 'pending',
          attempts: 0,
          lastAttemptAt: null,
          completedAt: null,
          commitHash: null,
          errorLog: [],
          testResults: null,
        });
      }
    }
    this.save();
  }

  /**
   * Re-import: add new features and reset completed/failed ones back to pending.
   * Features that are currently in_progress are left untouched.
   * Called by the explicit "Import to Queue" action (not startup).
   */
  reimportFromRoadmap(features: RoadmapFeature[]): void {
    for (const f of features) {
      const existing = this.state.features.find((s) => s.featureId === f.id);
      if (!existing) {
        this.state.features.push({
          featureId: f.id,
          status: 'pending',
          attempts: 0,
          lastAttemptAt: null,
          completedAt: null,
          commitHash: null,
          errorLog: [],
          testResults: null,
        });
      } else if (existing.status !== 'in_progress') {
        // Reset completed/failed/pending back to pending so the dashboard
        // merge doesn't override the freshly-imported task status.
        existing.status = 'pending';
        existing.completedAt = null;
        existing.errorLog = [];
      }
    }
    this.save();
  }

  /**
   * Smart reset at the start of each run. Behaviour depends on whether
   * this is a brand-new day or a same-day restart (e.g. after interruption).
   *
   * NEW DAY (date changed since last run):
   *   - Reset `failed` → `pending` (retry yesterday's failures, attempts preserved)
   *   - Reset `in_progress` → `pending` (interrupted feature gets retried)
   *
   * SAME DAY restart (interrupted / re-launched):
   *   - Reset `in_progress` → `pending` (interrupted feature gets retried)
   *   - Leave `failed` as `failed` (already tried today, skip to next)
   *
   * In both cases:
   *   - `completed` and `skipped` are never touched
   */
  resetForNewRun(): void {
    const today = new Date().toISOString().split('T')[0]; // YYYY-MM-DD
    const isNewDay = this.state.lastRunDate !== today;

    let resetCount = 0;

    for (const fState of this.state.features) {
      if (fState.status === 'in_progress') {
        // Always reset interrupted features
        fState.status = 'pending';
        resetCount++;
      } else if (fState.status === 'failed' && isNewDay) {
        // Only retry failures on a new day
        fState.status = 'pending';
        resetCount++;
      }
    }

    this.state.currentFeatureId = null;
    this.state.lastRunDate = today;

    if (isNewDay) {
      console.log(
        `[StateManager] New day detected (${today}). Reset ${resetCount} feature(s) for retry.`
      );
    } else if (resetCount > 0) {
      console.log(
        `[StateManager] Same-day restart. Reset ${resetCount} interrupted feature(s). Failed features stay failed.`
      );
    } else {
      console.log(`[StateManager] Same-day restart. Resuming where we left off.`);
    }

    this.save();
  }

  /** Get the next feature to work on */
  getNextFeature(features: RoadmapFeature[]): RoadmapFeature | null {
    // Resume in-progress feature first
    if (this.state.currentFeatureId) {
      const inProgress = this.state.features.find(
        (s) => s.featureId === this.state.currentFeatureId && s.status === 'in_progress'
      );
      if (inProgress) {
        return features.find((f) => f.id === inProgress.featureId) || null;
      }
    }

    // Find next pending feature, respecting dependencies
    for (const feature of features) {
      const fState = this.state.features.find((s) => s.featureId === feature.id);
      if (!fState || fState.status !== 'pending') continue;

      // Check dependencies are completed
      const depsCompleted = feature.dependencies.every((depId) => {
        const depState = this.state.features.find((s) => s.featureId === depId);
        return depState?.status === 'completed';
      });
      if (!depsCompleted) continue;

      // Skip after max attempts
      if (fState.attempts >= 3) {
        fState.status = 'skipped';
        this.save();
        continue;
      }

      return feature;
    }
    return null;
  }

  markInProgress(featureId: string): void {
    const fState = this.getOrCreate(featureId);
    fState.status = 'in_progress';
    fState.attempts++;
    fState.lastAttemptAt = new Date().toISOString();
    this.state.currentFeatureId = featureId;
    this.save();
  }

  markCompleted(featureId: string, commitHash: string, testResults: TestResults): void {
    const fState = this.getOrCreate(featureId);
    fState.status = 'completed';
    fState.completedAt = new Date().toISOString();
    fState.commitHash = commitHash;
    fState.testResults = testResults;
    this.state.currentFeatureId = null;
    this.save();
  }

  markFailed(featureId: string, error: string): void {
    const fState = this.getOrCreate(featureId);
    fState.status = 'failed';
    fState.errorLog.push(error.substring(0, 2000));
    if (fState.errorLog.length > 5) {
      fState.errorLog = fState.errorLog.slice(-5);
    }
    this.state.currentFeatureId = null;
    this.save();
  }

  getState(): AgentState {
    return this.state;
  }

  getFeatureState(featureId: string): FeatureState | undefined {
    return this.state.features.find((s) => s.featureId === featureId);
  }

  getProgressSummary() {
    const total = this.state.features.length;
    const completed = this.state.features.filter((f) => f.status === 'completed').length;
    const failed = this.state.features.filter(
      (f) => f.status === 'failed' || f.status === 'skipped'
    ).length;
    const inProgress = this.state.features.filter((f) => f.status === 'in_progress').length;
    return {
      total,
      completed,
      failed,
      pending: total - completed - failed - inProgress,
    };
  }

  private getOrCreate(featureId: string): FeatureState {
    let fState = this.state.features.find((s) => s.featureId === featureId);
    if (!fState) {
      fState = {
        featureId,
        status: 'pending',
        attempts: 0,
        lastAttemptAt: null,
        completedAt: null,
        commitHash: null,
        errorLog: [],
        testResults: null,
      };
      this.state.features.push(fState);
    }
    return fState;
  }

  private save(): void {
    const now = new Date();
    this.state.lastRunAt = now.toISOString();
    this.state.lastRunDate = now.toISOString().split('T')[0];
    const tmp = this.statePath + '.tmp';
    nodeFs.writeFileSync(tmp, JSON.stringify(this.state, null, 2), 'utf-8');
    nodeFs.renameSync(tmp, this.statePath);
  }
}
