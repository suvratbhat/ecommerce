#!/usr/bin/env node

import readline from 'readline';
import path from 'path';
import { loadConfig } from './config.js';
import { StateManager } from './state-manager.js';
import { parseRoadmap } from './roadmap-parser.js';
import { FeedbackManager } from './feedback-store.js';
import { TaskQueue } from './task-queue.js';
import type { TaskPriority, TaskType } from './types.js';

const config = loadConfig();
const stateManager = new StateManager(config.statePath);
const features = parseRoadmap(config.roadmapPath);
const feedbackPath = path.join(path.dirname(config.statePath), 'feedback.json');
const feedbackManager = new FeedbackManager(feedbackPath);
const queuePath = path.join(path.dirname(config.statePath), 'task-queue.json');
const taskQueue = new TaskQueue(queuePath);

stateManager.initializeFromRoadmap(features);

// --- Formatting helpers ---

function formatStatus(status: string): string {
  const icons: Record<string, string> = {
    pending: '[--]',
    in_progress: '[WIP]',
    completed: '[OK]',
    failed: '[FAIL]',
    paused: '[PAUSE]',
    skipped: '[SKIP]',
  };
  return icons[status] || `[${status}]`;
}

function formatPriority(p: number): string {
  const labels: Record<number, string> = {
    1: 'P1 CRITICAL',
    2: 'P2 High',
    3: 'P3 Normal',
    4: 'P4 Low',
    5: 'P5 Backlog',
  };
  return labels[p] || `P${p}`;
}

// --- Dashboard ---

function showDashboard(): void {
  const progress = stateManager.getProgressSummary();

  const completed = features.filter(
    (f) => stateManager.getFeatureState(f.id)?.status === 'completed'
  );
  const failed = features.filter((f) => stateManager.getFeatureState(f.id)?.status === 'failed');
  const inProgress = features.filter(
    (f) => stateManager.getFeatureState(f.id)?.status === 'in_progress'
  );

  let totalTests = 0;
  let passedTests = 0;
  for (const f of features) {
    const state = stateManager.getFeatureState(f.id);
    if (state?.testResults) {
      totalTests += state.testResults.total;
      passedTests += state.testResults.passed;
    }
  }

  const lastSession = feedbackManager.getLastSessionAt();
  const lastSessionStr = lastSession
    ? new Date(lastSession).toLocaleDateString('en-US', {
        month: 'short',
        day: 'numeric',
        year: 'numeric',
      })
    : 'Never';

  console.log('\n' + '='.repeat(60));
  console.log('  TRIPPIE 1-on-1 SESSION');
  console.log('='.repeat(60));
  console.log(
    `  Completed: ${progress.completed} features (${completed.map((f) => f.id).join(', ') || 'none'})`
  );
  if (failed.length > 0) {
    console.log(
      `  Failed:    ${failed.length} (${failed.map((f) => `${f.id} - ${f.title}`).join(', ')})`
    );
  }
  if (inProgress.length > 0) {
    console.log(
      `  Stalled:   ${inProgress.length} (${inProgress.map((f) => `${f.id} - ${f.title}`).join(', ')})`
    );
  }
  console.log(`  Pending:   ${progress.pending} features`);
  console.log(
    `  Test rate: ${passedTests}/${totalTests} passed${totalTests > 0 ? ` (${Math.round((passedTests / totalTests) * 100)}%)` : ''}`
  );
  console.log(`  Last 1-on-1: ${lastSessionStr}`);
  console.log(
    `  Overall:   ${progress.completed}/${progress.total} (${progress.total > 0 ? Math.round((progress.completed / progress.total) * 100) : 0}%)`
  );
  console.log('='.repeat(60));
}

// --- Commands help ---

function showCommands(): void {
  console.log('\nCommands:');
  console.log('  show <id>                  Show feature/task details');
  console.log('  feedback <text>            Add general feedback');
  console.log('  feedback <id> <text>       Feedback for a specific feature');
  console.log('  history                    Show previous feedback');
  console.log('  dashboard                  Show dashboard again');
  console.log('');
  console.log('  Task Management:');
  console.log('  tasks                      Show task queue with priorities');
  console.log('  add-bug <title>            Add a bug (P1 by default)');
  console.log('  add-task <title>           Add an improvement (P3 by default)');
  console.log('  prioritize <id> <1-5>      Change task priority');
  console.log('  move <id> before <id>      Reorder task before another');
  console.log('  pause <id> [reason]        Pause a task');
  console.log('  resume <id>               Resume a paused task');
  console.log('  remove <id>               Remove task from queue');
  console.log('  sync-roadmap               Import roadmap features into queue');
  console.log('');
  console.log('  help                       Show this list');
  console.log('  quit                       Exit session');
  console.log('');
}

// --- Feature detail ---

function showFeature(featureId: string): void {
  const feature = features.find((f) => f.id === featureId);
  const state = stateManager.getFeatureState(featureId);
  const queueTask = taskQueue.listTasks().find((t) => t.id === featureId);

  if (!feature && !state && !queueTask) {
    console.log(`  Feature "${featureId}" not found.`);
    return;
  }

  const title = feature?.title || queueTask?.title || 'Unknown';
  console.log(`\n  Feature: ${featureId} - ${title}`);
  console.log(`  Status:  ${state?.status || queueTask?.status || 'unknown'}`);
  console.log(`  Attempts: ${state?.attempts || 0}`);

  if (queueTask) {
    console.log(`  Priority: ${formatPriority(queueTask.priority)}`);
    console.log(`  Type:    ${queueTask.type}`);
    if (queueTask.pauseReason) {
      console.log(`  Paused:  ${queueTask.pauseReason}`);
    }
  }

  if (state?.commitHash) {
    console.log(`  Commit:  ${state.commitHash}`);
  }
  if (state?.completedAt) {
    console.log(`  Completed: ${new Date(state.completedAt).toLocaleString()}`);
  }
  if (state?.testResults) {
    const tr = state.testResults;
    console.log(`  Tests:   ${tr.passed}/${tr.total} passed, ${tr.failed} failed`);
    if (tr.failedTests.length > 0) {
      console.log(`  Failed:  ${tr.failedTests.join(', ')}`);
    }
  }
  if (state?.errorLog && state.errorLog.length > 0) {
    console.log(`  Errors:`);
    for (const err of state.errorLog) {
      console.log(`    - ${err.substring(0, 200)}`);
    }
  }
  if (feature?.description) {
    console.log(`  Description: ${feature.description}`);
  }

  // Show any feedback for this feature
  const fb = feedbackManager.getFeedbackForFeature(featureId);
  if (fb.length > 0) {
    console.log(`  Feedback (${fb.length}):`);
    for (const entry of fb) {
      const date = new Date(entry.timestamp).toLocaleDateString('en-US', {
        month: 'short',
        day: 'numeric',
      });
      console.log(`    (${date}) ${entry.text}`);
    }
  }
  console.log('');
}

// --- Feedback ---

function showHistory(): void {
  const entries = feedbackManager.getAllEntries();
  if (entries.length === 0) {
    console.log('\n  No feedback recorded yet.\n');
    return;
  }

  console.log(`\n  Feedback History (${entries.length} entries):`);
  console.log('  ' + '-'.repeat(56));
  for (const entry of entries) {
    const date = new Date(entry.timestamp).toLocaleDateString('en-US', {
      month: 'short',
      day: 'numeric',
    });
    const ref = entry.featureId ? ` [${entry.featureId}]` : '';
    console.log(`  ${entry.id} (${date})${ref} [${entry.category}]`);
    console.log(`    "${entry.text}"`);
  }
  console.log('');
}

function handleFeedback(input: string): void {
  const parts = input.split(' ');
  const possibleId = parts[0];
  const featureExists =
    features.find((f) => f.id === possibleId) || stateManager.getFeatureState(possibleId);

  if (featureExists && parts.length > 1) {
    const text = parts.slice(1).join(' ');
    const entry = feedbackManager.addFeedback(text, 'feature-specific', possibleId);
    console.log(`  Saved feedback ${entry.id} for feature ${possibleId}`);
  } else {
    const entry = feedbackManager.addFeedback(input, 'general');
    console.log(`  Saved feedback ${entry.id}`);
  }
}

// --- Task management ---

function showTasks(): void {
  const tasks = taskQueue.listTasks();

  if (tasks.length === 0) {
    console.log('\n  Task queue is empty. Use "sync-roadmap" to import features.\n');
    return;
  }

  console.log('\n  Trippie Task Queue');
  console.log('  ' + '='.repeat(76));
  console.log(
    '  ' +
      'Priority'.padEnd(14) +
      'Status'.padEnd(10) +
      'ID'.padEnd(12) +
      'Type'.padEnd(12) +
      'Title'
  );
  console.log('  ' + '-'.repeat(76));

  for (const task of tasks) {
    const fState = stateManager.getFeatureState(task.id);
    const displayStatus = fState ? fState.status : task.status;

    console.log(
      '  ' +
        formatPriority(task.priority).padEnd(14) +
        formatStatus(displayStatus).padEnd(10) +
        task.id.padEnd(12) +
        task.type.padEnd(12) +
        task.title.substring(0, 36)
    );
    if (task.pauseReason) {
      console.log(`  ${''.padEnd(14)}Reason: ${task.pauseReason}`);
    }
  }
  console.log('  ' + '-'.repeat(76));
  console.log(`  Total: ${tasks.length} tasks\n`);
}

function handleAddBug(input: string): void {
  if (!input) {
    console.log('  Usage: add-bug <title>');
    console.log('  Example: add-bug Video record fails on highlights reel');
    return;
  }
  const task = taskQueue.addTask(input, 'bug', 1 as TaskPriority, input);
  console.log(`  Added bug: ${task.id} - "${task.title}" (${formatPriority(1)})`);
}

function handleAddTask(input: string): void {
  if (!input) {
    console.log('  Usage: add-task <title>');
    console.log('  Example: add-task Improve loading spinner UX');
    return;
  }
  const task = taskQueue.addTask(input, 'improvement' as TaskType, 3 as TaskPriority, input);
  console.log(`  Added task: ${task.id} - "${task.title}" (${formatPriority(3)}, improvement)`);
}

function handlePrioritize(input: string): void {
  const parts = input.split(' ');
  const id = parts[0];
  const p = parseInt(parts[1], 10) as TaskPriority;

  if (!id || isNaN(p) || p < 1 || p > 5) {
    console.log('  Usage: prioritize <id> <1-5>');
    console.log('  Priority: 1=critical, 2=high, 3=normal, 4=low, 5=backlog');
    return;
  }

  if (taskQueue.reprioritize(id, p)) {
    console.log(`  Updated ${id} to ${formatPriority(p)}`);
  } else {
    console.log(`  Task "${id}" not found in queue`);
  }
}

function handleMove(input: string): void {
  const match = input.match(/^(\S+)\s+before\s+(\S+)$/i);
  if (!match) {
    console.log('  Usage: move <id> before <other-id>');
    return;
  }

  const [, id, beforeId] = match;
  if (taskQueue.moveBefore(id, beforeId)) {
    console.log(`  Moved ${id} before ${beforeId}`);
  } else {
    console.log('  One or both task IDs not found');
  }
}

function handlePause(input: string): void {
  const parts = input.split(' ');
  const id = parts[0];
  if (!id) {
    console.log('  Usage: pause <id> [reason]');
    return;
  }
  const reason = parts.length > 1 ? parts.slice(1).join(' ') : 'Paused by user';
  if (taskQueue.pauseTask(id, reason)) {
    console.log(`  Paused ${id}: ${reason}`);
  } else {
    console.log(`  Task "${id}" not found`);
  }
}

function handleResume(id: string): void {
  if (!id) {
    console.log('  Usage: resume <id>');
    return;
  }
  if (taskQueue.resumeTask(id)) {
    console.log(`  Resumed ${id}`);
  } else {
    console.log(`  Task "${id}" not found or not paused`);
  }
}

function handleRemove(id: string): void {
  if (!id) {
    console.log('  Usage: remove <id>');
    return;
  }
  if (taskQueue.removeTask(id)) {
    console.log(`  Removed ${id}`);
  } else {
    console.log(`  Task "${id}" not found`);
  }
}

function handleSyncRoadmap(): void {
  const added = taskQueue.syncFromRoadmap(features);
  console.log(
    `  Synced roadmap: ${added} new features added to queue (${features.length} total in roadmap)`
  );
}

// --- Main ---

async function main(): Promise<void> {
  showDashboard();
  showCommands();

  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
    prompt: 'trippie> ',
  });

  rl.prompt();

  rl.on('line', (line: string) => {
    const input = line.trim();
    if (!input) {
      rl.prompt();
      return;
    }

    const spaceIdx = input.indexOf(' ');
    const cmd = spaceIdx === -1 ? input.toLowerCase() : input.substring(0, spaceIdx).toLowerCase();
    const rest = spaceIdx === -1 ? '' : input.substring(spaceIdx + 1).trim();

    switch (cmd) {
      case 'show':
        if (rest) {
          showFeature(rest.split(' ')[0]);
        } else {
          console.log('  Usage: show <feature-id>');
        }
        break;

      case 'feedback':
        if (!rest) {
          console.log('  Usage: feedback <text> or feedback <id> <text>');
        } else {
          handleFeedback(rest);
        }
        break;

      case 'history':
        showHistory();
        break;

      case 'dashboard':
        showDashboard();
        break;

      case 'tasks':
        showTasks();
        break;

      case 'add-bug':
        handleAddBug(rest);
        break;

      case 'add-task':
        handleAddTask(rest);
        break;

      case 'prioritize':
        handlePrioritize(rest);
        break;

      case 'move':
        handleMove(rest);
        break;

      case 'pause':
        handlePause(rest);
        break;

      case 'resume':
        handleResume(rest.split(' ')[0]);
        break;

      case 'remove':
        handleRemove(rest.split(' ')[0]);
        break;

      case 'sync-roadmap':
        handleSyncRoadmap();
        break;

      case 'help':
        showCommands();
        break;

      case 'quit':
      case 'exit':
        feedbackManager.markSessionComplete();
        console.log('\n  Session ended. Feedback saved. See you next time!\n');
        rl.close();
        return;

      default:
        console.log(`  Unknown command: "${cmd}". Type "help" to see available commands.`);
        break;
    }

    rl.prompt();
  });

  rl.on('close', () => {
    process.exit(0);
  });
}

main();
