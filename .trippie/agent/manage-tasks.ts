#!/usr/bin/env node
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { TaskQueue } from './task-queue.js';
import { loadConfig } from './config.js';
import { parseRoadmap } from './roadmap-parser.js';
import { getProjectMode } from './project-mode.js';
import type { TaskType, TaskPriority } from './types.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

/**
 * Standalone CLI tool for managing Trippie task queue.
 *
 * Usage:
 *   npx tsx manage-tasks.ts list
 *   npx tsx manage-tasks.ts add-bug "title" -p 1 -d "description"
 *   npx tsx manage-tasks.ts add-task "title" -t improvement -p 2
 *   npx tsx manage-tasks.ts prioritize 2.1 -p 1
 *   npx tsx manage-tasks.ts move bug-001 --before 2.4
 *   npx tsx manage-tasks.ts pause 2.1 -r "crashes"
 *   npx tsx manage-tasks.ts resume 2.1
 *   npx tsx manage-tasks.ts remove bug-001
 *   npx tsx manage-tasks.ts sync-roadmap
 */

function main() {
  const args = process.argv.slice(2);

  if (args.length === 0) {
    printUsage();
    process.exit(1);
  }

  const command = args[0];
  const config = loadConfig();
  const queuePath = path.join(__dirname, 'task-queue.json');
  const statePath = config.statePath; // e.g. D:\tripster-project\agent-state.json
  const queue = new TaskQueue(queuePath);

  try {
    switch (command) {
      case 'list':
        handleList(queue);
        break;
      case 'add-bug':
        handleAddBug(queue, args.slice(1));
        break;
      case 'add-task':
        handleAddTask(queue, args.slice(1));
        break;
      case 'prioritize':
        handlePrioritize(queue, args.slice(1));
        break;
      case 'move':
        handleMove(queue, args.slice(1));
        break;
      case 'pause':
        handlePause(queue, args.slice(1));
        break;
      case 'resume':
        handleResume(queue, args.slice(1));
        break;
      case 'remove':
        handleRemove(queue, args.slice(1));
        break;
      case 'sync-roadmap':
        handleSyncRoadmap(queue, config.roadmapPath, __dirname);
        break;
      case 'reset':
        handleReset(args.slice(1), statePath);
        break;
      default:
        console.error(`Unknown command: ${command}`);
        printUsage();
        process.exit(1);
    }
  } catch (error) {
    console.error(`Error: ${(error as Error).message}`);
    process.exit(1);
  }
}

function handleList(queue: TaskQueue) {
  const tasks = queue.listTasks();

  if (tasks.length === 0) {
    console.log('No tasks in queue.');
    return;
  }

  console.log(`\nTask Queue (${tasks.length} tasks):\n`);

  // Group by priority
  const grouped = new Map<TaskPriority, typeof tasks>();
  for (const task of tasks) {
    const existing = grouped.get(task.priority) || [];
    existing.push(task);
    grouped.set(task.priority, existing);
  }

  // Print by priority
  const priorities: TaskPriority[] = [1, 2, 3, 4, 5];
  const priorityLabels = {
    1: 'P1 - Critical',
    2: 'P2 - High',
    3: 'P3 - Normal',
    4: 'P4 - Low',
    5: 'P5 - Backlog',
  };

  for (const priority of priorities) {
    const priorityTasks = grouped.get(priority);
    if (!priorityTasks || priorityTasks.length === 0) continue;

    console.log(`\n${priorityLabels[priority]}:`);
    console.log('-'.repeat(60));

    for (const task of priorityTasks) {
      const statusBadge = getStatusBadge(task.status);
      const typeLabel = task.type === 'feature' ? 'FEAT' : task.type === 'bug' ? 'BUG' : 'IMP';
      const sourceLabel = task.source === 'roadmap' ? 'roadmap' : 'manual';

      console.log(`  [${statusBadge}] ${task.id.padEnd(10)} [${typeLabel}] ${task.title}`);

      if (task.status === 'paused' && task.pauseReason) {
        console.log(`      Paused: ${task.pauseReason}`);
      }

      if (task.description && task.description !== task.title) {
        const desc =
          task.description.length > 70
            ? task.description.substring(0, 67) + '...'
            : task.description;
        console.log(`      ${desc}`);
      }

      console.log(`      Source: ${sourceLabel} | Created: ${formatDate(task.createdAt)}`);
    }
  }

  console.log('\n');
}

function getStatusBadge(status: string): string {
  switch (status) {
    case 'pending':
      return 'PEND';
    case 'in_progress':
      return 'WIP ';
    case 'completed':
      return 'DONE';
    case 'failed':
      return 'FAIL';
    case 'skipped':
      return 'SKIP';
    case 'paused':
      return 'HOLD';
    default:
      return '    ';
  }
}

function formatDate(iso: string): string {
  const date = new Date(iso);
  return date.toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function handleAddBug(queue: TaskQueue, args: string[]) {
  const { title, priority, description } = parseAddArgs(args);

  const task = queue.addTask(title, 'bug', priority, description);
  console.log(`\nBug added: ${task.id}`);
  console.log(`   Title: ${task.title}`);
  console.log(`   Priority: P${task.priority}`);
  console.log(`   Description: ${task.description}\n`);
}

function handleAddTask(queue: TaskQueue, args: string[]) {
  const { title, priority, description, type } = parseAddArgs(args);

  const taskType: TaskType = type || 'improvement';
  if (taskType !== 'bug' && taskType !== 'improvement') {
    throw new Error(`Invalid task type: ${taskType}. Use 'bug' or 'improvement'.`);
  }

  const task = queue.addTask(title, taskType, priority, description);
  console.log(`\nTask added: ${task.id}`);
  console.log(`   Title: ${task.title}`);
  console.log(`   Type: ${task.type}`);
  console.log(`   Priority: P${task.priority}`);
  console.log(`   Description: ${task.description}\n`);
}

function parseAddArgs(args: string[]): {
  title: string;
  priority: TaskPriority;
  description: string;
  type?: TaskType;
} {
  if (args.length === 0) {
    throw new Error('Missing task title');
  }

  const title = args[0];
  let priority: TaskPriority = 3; // Default P3
  let description = title;
  let type: TaskType | undefined;

  // Parse flags
  for (let i = 1; i < args.length; i++) {
    const arg = args[i];

    if (arg === '-p' || arg === '--priority') {
      const pVal = parseInt(args[++i]);
      if (pVal < 1 || pVal > 5) {
        throw new Error('Priority must be 1-5');
      }
      priority = pVal as TaskPriority;
    } else if (arg === '-d' || arg === '--description') {
      description = args[++i];
    } else if (arg === '-t' || arg === '--type') {
      type = args[++i] as TaskType;
    }
  }

  return { title, priority, description, type };
}

function handlePrioritize(queue: TaskQueue, args: string[]) {
  if (args.length < 3 || (args[1] !== '-p' && args[1] !== '--priority')) {
    throw new Error('Usage: prioritize <id> -p <1-5>');
  }

  const id = args[0];
  const priority = parseInt(args[2]) as TaskPriority;

  if (priority < 1 || priority > 5) {
    throw new Error('Priority must be 1-5');
  }

  const success = queue.reprioritize(id, priority);
  if (success) {
    console.log(`\nTask ${id} prioritized to P${priority}\n`);
  } else {
    console.error(`\nTask ${id} not found\n`);
    process.exit(1);
  }
}

function handleMove(queue: TaskQueue, args: string[]) {
  if (args.length < 3 || args[1] !== '--before') {
    throw new Error('Usage: move <taskId> --before <beforeId>');
  }

  const taskId = args[0];
  const beforeId = args[2];

  const success = queue.moveBefore(taskId, beforeId);
  if (success) {
    console.log(`\nMoved ${taskId} before ${beforeId}\n`);
  } else {
    console.error(`\nOne or both tasks not found\n`);
    process.exit(1);
  }
}

function handlePause(queue: TaskQueue, args: string[]) {
  if (args.length < 3 || (args[1] !== '-r' && args[1] !== '--reason')) {
    throw new Error('Usage: pause <id> -r "<reason>"');
  }

  const id = args[0];
  const reason = args[2];

  const success = queue.pauseTask(id, reason);
  if (success) {
    console.log(`\nTask ${id} paused: ${reason}\n`);
  } else {
    console.error(`\nTask ${id} not found\n`);
    process.exit(1);
  }
}

function handleResume(queue: TaskQueue, args: string[]) {
  if (args.length === 0) {
    throw new Error('Usage: resume <id>');
  }

  const id = args[0];
  const success = queue.resumeTask(id);
  if (success) {
    console.log(`\nTask ${id} resumed\n`);
  } else {
    console.error(`\nTask ${id} not found or not paused\n`);
    process.exit(1);
  }
}

function handleRemove(queue: TaskQueue, args: string[]) {
  if (args.length === 0) {
    throw new Error('Usage: remove <id>');
  }

  const id = args[0];
  const success = queue.removeTask(id);
  if (success) {
    console.log(`\nTask ${id} removed\n`);
  } else {
    console.error(`\nTask ${id} not found\n`);
    process.exit(1);
  }
}

function handleSyncRoadmap(queue: TaskQueue, fallbackRoadmapPath: string, agentDir: string) {
  const settingsPath = path.join(agentDir, 'settings.json');
  const projectMode = getProjectMode(settingsPath);
  let roadmapPath = fallbackRoadmapPath;
  if (projectMode === 'brownfield') {
    const bfPath = path.join(agentDir, 'brownfield-roadmap.md');
    if (fs.existsSync(bfPath)) roadmapPath = bfPath;
  } else {
    const gfPath = path.join(agentDir, 'greenfield-generated-roadmap.md');
    if (fs.existsSync(gfPath)) roadmapPath = gfPath;
  }

  const features = parseRoadmap(roadmapPath);
  const added = queue.syncFromRoadmap(features);

  console.log(`\nSynced with roadmap (${projectMode}): ${added} new tasks added\n`);
}

function handleReset(args: string[], statePath: string) {
  if (args.length === 0) {
    throw new Error('Usage: reset <featureId>');
  }
  const featureId = args[0];

  if (!fs.existsSync(statePath)) {
    console.error(`\nState file not found: ${statePath}\n`);
    process.exit(1);
  }

  const state = JSON.parse(fs.readFileSync(statePath, 'utf-8'));
  const feature = state.features?.find((f: { featureId: string }) => f.featureId === featureId);

  if (!feature) {
    console.error(`\nFeature "${featureId}" not found in agent state.\n`);
    process.exit(1);
  }

  const prevAttempts = feature.attempts as number;
  feature.attempts = 0;
  feature.status = 'pending';
  feature.errorLog = [];
  feature.completedAt = null;

  const tmp = statePath + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(state, null, 2), 'utf-8');
  fs.renameSync(tmp, statePath);

  console.log(`\nReset feature ${featureId}:`);
  console.log(`  attempts: ${prevAttempts} → 0`);
  console.log(`  status:   → pending`);
  console.log(`  errorLog: cleared\n`);
}

function printUsage() {
  console.log(`
Trippie Task Queue Manager

Usage:
  npx tsx manage-tasks.ts <command> [options]

Commands:
  list                              List all tasks grouped by priority
  add-bug "<title>" [options]       Add a new bug
  add-task "<title>" [options]      Add a new task (improvement)
  prioritize <id> -p <1-5>          Change task priority
  move <taskId> --before <beforeId> Move task before another
  pause <id> -r "<reason>"          Pause a task
  resume <id>                       Resume a paused task
  remove <id>                       Remove a task from queue
  sync-roadmap                      Sync queue with roadmap
  reset <id>                        Reset a feature's attempt count (unblocks exhausted features)

Options:
  -p, --priority <1-5>    Priority level (1=Critical, 5=Backlog, default=3)
  -d, --description <txt> Task description
  -t, --type <type>       Task type: bug or improvement (for add-task)
  -r, --reason <txt>      Pause reason (for pause command)

Examples:
  npx tsx manage-tasks.ts list
  npx tsx manage-tasks.ts add-bug "Login fails on Safari" -p 1 -d "Users can't login"
  npx tsx manage-tasks.ts add-task "Optimize images" -t improvement -p 3
  npx tsx manage-tasks.ts prioritize 2.1 -p 1
  npx tsx manage-tasks.ts move bug-001 --before 2.4
  npx tsx manage-tasks.ts pause 2.1 -r "Waiting for API fix"
  npx tsx manage-tasks.ts resume 2.1
  npx tsx manage-tasks.ts remove bug-001
  npx tsx manage-tasks.ts sync-roadmap
  npx tsx manage-tasks.ts reset 3.1
`);
}

main();
