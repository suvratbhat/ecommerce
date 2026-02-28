import fs from 'fs';
import type { TaskItem, TaskQueueData, TaskType, TaskPriority, RoadmapFeature } from './types.js';
import type { StateManager } from './state-manager.js';

/**
 * TaskQueue manages priority-based task selection for Trippie.
 * It merges tasks from task-queue.json with roadmap features,
 * applies priority sorting (P1=Critical down to P5=Backlog),
 * and checks dependencies before returning tasks.
 */
export class TaskQueue {
  private queuePath: string;
  private data: TaskQueueData;

  constructor(queuePath: string) {
    this.queuePath = queuePath;
    this.data = this.load();
  }

  private load(): TaskQueueData {
    if (fs.existsSync(this.queuePath)) {
      try {
        return JSON.parse(fs.readFileSync(this.queuePath, 'utf-8'));
      } catch {
        console.error('[TaskQueue] Corrupt queue file, starting fresh');
      }
    }
    return { version: 1, queue: [], nextBugId: 1 };
  }

  private save(): void {
    const tmp = this.queuePath + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2), 'utf-8');
    fs.renameSync(tmp, this.queuePath);
  }

  /**
   * Get the next task to work on.
   * Merges the queue with roadmap features: queued tasks use their priority,
   * roadmap features not in queue default to priority 3.
   */
  getNextTask(
    roadmapFeatures: RoadmapFeature[],
    stateManager: StateManager
  ): RoadmapFeature | null {
    const queuedIds = new Set(this.data.queue.map((t) => t.id));

    type Candidate = { feature: RoadmapFeature; priority: number };
    const candidates: Candidate[] = [];

    // Add queued items (that are pending and not paused)
    for (const task of this.data.queue) {
      if (task.status === 'paused' || task.status === 'completed' || task.status === 'skipped') {
        continue;
      }

      const fState = stateManager.getFeatureState(task.id);
      if (fState && (fState.status === 'completed' || fState.status === 'skipped')) {
        continue;
      }
      if (fState && fState.status !== 'pending') continue;
      if (fState && fState.attempts >= 3) continue;

      // Find matching roadmap feature or create synthetic one
      const roadmapFeature = roadmapFeatures.find((f) => f.id === task.id);
      const feature = roadmapFeature || this.taskToFeature(task);

      // Check dependencies
      const depsOk = feature.dependencies.every((depId) => {
        const depState = stateManager.getFeatureState(depId);
        return depState?.status === 'completed';
      });
      if (!depsOk) continue;

      candidates.push({ feature, priority: task.priority });
    }

    // Add roadmap features not in the queue (default priority 3)
    for (const feature of roadmapFeatures) {
      if (queuedIds.has(feature.id)) continue;

      const fState = stateManager.getFeatureState(feature.id);
      if (!fState || fState.status !== 'pending') continue;
      if (fState.attempts >= 3) continue;

      const depsOk = feature.dependencies.every((depId) => {
        const depState = stateManager.getFeatureState(depId);
        return depState?.status === 'completed';
      });
      if (!depsOk) continue;

      candidates.push({ feature, priority: 3 });
    }

    // Sort by priority (1 highest), then by natural roadmap order
    candidates.sort((a, b) => {
      if (a.priority !== b.priority) return a.priority - b.priority;
      return a.feature.id.localeCompare(b.feature.id, undefined, { numeric: true });
    });

    return candidates.length > 0 ? candidates[0].feature : null;
  }

  /** Convert a non-roadmap task into a synthetic RoadmapFeature */
  taskToFeature(task: TaskItem): RoadmapFeature {
    return {
      id: task.id,
      month: 0,
      title: task.title,
      description: task.description,
      aiApproach: task.type === 'bug' ? 'Debug and fix the issue' : 'Implement the improvement',
      howItWorks: [],
      files: { create: [], modify: [] },
      cost: 'N/A',
      impact: task.priority <= 2 ? 'High' : 'Medium',
      dependencies: [],
    };
  }

  addTask(
    title: string,
    type: TaskType,
    priority: TaskPriority,
    description: string,
    source: 'roadmap' | 'manual' = 'manual'
  ): TaskItem {
    const now = new Date().toISOString();
    let id: string;

    if (type === 'bug') {
      id = `bug-${String(this.data.nextBugId).padStart(3, '0')}`;
      this.data.nextBugId++;
    } else if (source === 'roadmap') {
      id = title; // Use feature ID as-is for roadmap items
    } else {
      id = `task-${Date.now()}`;
    }

    const task: TaskItem = {
      id,
      type,
      title,
      description,
      priority,
      status: 'pending',
      source,
      createdAt: now,
      updatedAt: now,
    };

    this.data.queue.push(task);
    this.save();
    return task;
  }

  pauseTask(id: string, reason: string): boolean {
    const task = this.data.queue.find((t) => t.id === id);
    if (!task) return false;
    task.status = 'paused';
    task.pauseReason = reason;
    task.updatedAt = new Date().toISOString();
    this.save();
    return true;
  }

  resumeTask(id: string): boolean {
    const task = this.data.queue.find((t) => t.id === id);
    if (!task || task.status !== 'paused') return false;
    task.status = 'pending';
    task.pauseReason = undefined;
    task.updatedAt = new Date().toISOString();
    this.save();
    return true;
  }

  reprioritize(id: string, newPriority: TaskPriority): boolean {
    const task = this.data.queue.find((t) => t.id === id);
    if (!task) return false;
    task.priority = newPriority;
    task.updatedAt = new Date().toISOString();
    this.save();
    return true;
  }

  moveBefore(id: string, beforeId: string): boolean {
    const idx = this.data.queue.findIndex((t) => t.id === id);
    const beforeIdx = this.data.queue.findIndex((t) => t.id === beforeId);
    if (idx === -1 || beforeIdx === -1) return false;

    const [task] = this.data.queue.splice(idx, 1);
    const newBeforeIdx = this.data.queue.findIndex((t) => t.id === beforeId);
    this.data.queue.splice(newBeforeIdx, 0, task);
    this.save();
    return true;
  }

  removeTask(id: string): boolean {
    const idx = this.data.queue.findIndex((t) => t.id === id);
    if (idx === -1) return false;
    this.data.queue.splice(idx, 1);
    this.save();
    return true;
  }

  /** Mirror the state-manager's markInProgress into task-queue.json */
  markInProgress(id: string): void {
    const task = this.data.queue.find((t) => t.id === id);
    if (!task) return;
    task.status = 'in_progress';
    task.updatedAt = new Date().toISOString();
    this.save();
  }

  /** Mirror the state-manager's markCompleted into task-queue.json */
  markCompleted(id: string): void {
    const task = this.data.queue.find((t) => t.id === id);
    if (!task) return;
    task.status = 'completed';
    task.updatedAt = new Date().toISOString();
    this.save();
  }

  /** Mirror the state-manager's markFailed into task-queue.json */
  markFailed(id: string): void {
    const task = this.data.queue.find((t) => t.id === id);
    if (!task) return;
    task.status = 'failed';
    task.updatedAt = new Date().toISOString();
    this.save();
  }

  /**
   * Append roadmap features into the queue (additive / upsert).
   * - Features not yet in the queue are added as pending.
   * - Features already in the queue as pending have their title/description updated.
   * - Features that are in_progress or completed are left untouched.
   * Existing non-roadmap tasks are never removed.
   */
  syncFromRoadmap(features: RoadmapFeature[]): number {
    let changed = 0;

    for (const f of features) {
      const existingIdx = this.data.queue.findIndex((t) => t.id === f.id);
      if (existingIdx !== -1) {
        const existing = this.data.queue[existingIdx];
        if (existing.status === 'pending') {
          // Upsert: update title/description with refreshed roadmap data
          existing.title = f.title;
          existing.description = f.description;
          existing.updatedAt = new Date().toISOString();
          changed++;
        }
        // in_progress / completed tasks are preserved as-is
      } else {
        this.data.queue.push({
          id: f.id,
          type: 'feature',
          title: f.title,
          description: f.description,
          priority: 3 as TaskPriority,
          status: 'pending',
          source: 'roadmap',
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        });
        changed++;
      }
    }

    if (changed > 0) this.save();
    return changed;
  }

  /**
   * Reconcile task statuses against the state manager (source of truth).
   * Updates any task whose queue status is stale (e.g. still 'pending' after
   * the orchestrator completed it before markCompleted was wired up).
   * Returns the number of tasks updated.
   */
  syncStatusesFromState(stateManager: StateManager): number {
    let changed = 0;
    for (const task of this.data.queue) {
      if (task.status === 'completed' || task.status === 'failed' || task.status === 'skipped')
        continue;
      const fState = stateManager.getFeatureState(task.id);
      if (!fState) continue;
      if (fState.status === 'completed') {
        task.status = 'completed';
        task.updatedAt = new Date().toISOString();
        changed++;
      } else if (fState.status === 'failed') {
        task.status = 'failed';
        task.updatedAt = new Date().toISOString();
        changed++;
      }
    }
    if (changed > 0) this.save();
    return changed;
  }

  listTasks(): TaskItem[] {
    return [...this.data.queue];
  }
}
