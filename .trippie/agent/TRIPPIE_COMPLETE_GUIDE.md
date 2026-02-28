# Trippie Complete User Guide

## Current Status (as of Feb 22, 2026)

**Progress: 10/25 features completed (40%)**

### ✅ Completed Features (10):
1. 1.1 - Smart Photo Selection & Ordering (d81f99d)
2. 1.2 - AI-Generated Video Captions (7b10272)
3. 1.3 - Music-Aware Video Timing (4f0744b)
4. 1.4 - New Template: AI Highlights Reel (59a4df1)
5. 2.1 - Predictive Road Hazard Alerts (b57ce7e)
6. 2.2 - Smart Route Optimization (e944493)
7. 2.3 - AI Road Condition Summary (d75b4ac)
8. 3.1 - AI Expense Auto-Categorization (7955018)
9. 3.2 - Smart Settlement Optimization (b01295d)
10. 3.3 - Custom Split Ratios (ddfc593)

### 📋 Pending Features (15):
2.4, 3.4, 4.1, 4.2, 4.3, 4.4, 5.1, 5.2, 5.3, 5.4, 6.1, 6.2, 6.3, 6.4, 6.5

---

## Quick Start

### Start the Dashboard
```bash
cd d:\tripster-project\agent
npm run api
```

Open browser: **http://localhost:3001**

### Run Trippie
1. Click "Run Now" in dashboard, OR
2. CLI: `npm start`

### Manage Tasks
```bash
npm run tasks list                    # View queue
npm run tasks prioritize 2.4 -p 1    # Set critical
npm run tasks pause 3.4 -r "reason"  # Pause task
npm run tasks sync-roadmap           # Sync from roadmap
```

### Give Feedback
```bash
npm run feedback
```

---

## Complete System Overview

### Files Created/Restored

**Dashboard:**
- `dashboard/index.html` - Main UI (5 tabs)
- `dashboard/trippie-logo.svg` - Logo (200x200)
- `dashboard/favicon.svg` - Browser icon
- `dashboard/logo-showcase.html` - Logo gallery

**Core Systems:**
- `api-server.ts` - REST API (port 3001)
- `orchestrator.ts` - Main agent loop (with task queue integration)
- `codebase-analyzer.ts` - Architecture analysis
- `task-queue.ts` - Priority-based task selection
- `feedback-store.ts` - User feedback system

**CLI Tools:**
- `manage-tasks.ts` - Task management CLI
- `interactive-session.ts` - 1-on-1 feedback sessions
- `init-state.ts` - Initialize state with all features
- `fix-state.ts` - Fix completion status from git
- `reset-failed-feature.cjs` - Reset failed features

**Type System:**
- `types.ts` - Updated with TaskQueue, Feedback, CodebaseKnowledge interfaces

**State Files:**
- `../agent-state.json` - 25 features, 10 completed
- `../task-queue.json` - Priority queue (P1-P5)
- `../feedback.json` - User feedback entries
- `../BACKUP_agent-state.json` - Backup copy

---

## Priority System

**P1 - Critical** 🔴
- Urgent features
- Bug fixes blocking progress
- Selected FIRST

**P2 - High** 🟠
- Important features
- Selected after P1

**P3 - Normal** 🟡
- Default priority
- Roadmap features

**P4 - Low** 🔵
- Nice to have
- Selected after P3

**P5 - Backlog** ⚪
- Future consideration
- Selected last

---

## Common Tasks

### Check Current Progress
```bash
cd d:\tripster-project
git log --oneline | grep "feat(" | wc -l  # Count completed
```

### Verify State is Correct
```bash
cd d:\tripster-project
cat agent-state.json | grep '"status": "completed"' | wc -l
# Should show: 10
```

### Reset a Failed Feature
```bash
cd d:\tripster-project\agent
node reset-failed-feature.cjs 2.4
```

### Set Next Feature to Critical
```bash
npm run tasks list
npm run tasks prioritize 2.4 -p 1
npm start
```

### View Live Logs
Dashboard → Console tab (auto-refreshes)
OR: `tail -f logs/run_*.log`

---

## Troubleshooting

### Dashboard Shows Wrong Progress

**Fix:**
```bash
cd d:\tripster-project\agent
npx tsx fix-state.ts  # Rebuilds from git history
npm run api           # Restart server
```

### Task Queue Not Working

**Symptoms:** Features processed in roadmap order, not priority

**Cause:** Orchestrator not using task queue

**Check:**
```bash
grep "taskQueue" orchestrator.ts
# Should see: const feature = taskQueue ? taskQueue.getNextTask(...)
```

**Fix:** The orchestrator has been updated to use task queue

### "Run Now" Button Doesn't Work

**Check logs in browser console (F12)**

Common issues:
- API server not running → Start with `npm run api`
- Port 3001 in use → Change TRIPPIE_API_PORT in .env
- tsx not found → `npm install`

### No Logs Appearing

**Check:**
1. Logs directory exists: `ls logs/`
2. Latest log file: `ls -lt logs/ | head`
3. Orchestrator actually started: `ps aux | grep tsx`

**Fix:**
```bash
cd d:\tripster-project\agent
rm -rf logs
mkdir logs
npm start  # Will create new log
```

---

## Architecture

### How Trippie Works

1. **Startup**
   - Load config, roadmap, state
   - Analyze codebase architecture
   - Load task queue (optional)
   - Load user feedback

2. **Feature Selection**
   - If task queue exists: Pick highest priority with deps met
   - Else: Pick next pending from roadmap

3. **Implementation**
   - Build prompt (with codebase knowledge + feedback)
   - Invoke Claude Code CLI
   - Run tests
   - Self-repair if tests fail
   - Git commit
   - Send email

4. **Completion**
   - Update state
   - Mark task complete
   - Create PR (if features processed)
   - Send daily summary

---

## API Endpoints

**Base URL:** http://localhost:3001/api/trippie

### Agent State
- `GET /state` - Full agent state
- `GET /progress` - Progress summary

### Task Queue
- `GET /queue` - List all tasks
- `POST /tasks` - Add task
- `PATCH /tasks/:id/priority` - Change priority
- `POST /tasks/:id/pause` - Pause task
- `POST /tasks/:id/resume` - Resume task
- `DELETE /tasks/:id` - Remove task
- `POST /tasks/sync` - Sync from roadmap

### Feedback
- `GET /feedback` - All feedback
- `POST /feedback` - Add feedback
- `GET /feedback/:featureId` - Feature-specific

### Control
- `POST /run` - Start orchestrator (background)
- `POST /pause` - Pause current feature
- `POST /schedule` - Toggle schedule

### Logs
- `GET /logs` - List log files
- `GET /logs/latest` - Latest log content
- `GET /logs/:filename` - Specific log

---

## Emergency Recovery

### If Everything Breaks

```bash
cd d:\tripster-project\agent

# 1. Rebuild state from git
npx tsx fix-state.ts

# 2. Resync task queue
npx tsx manage-tasks.ts sync-roadmap

# 3. Restart API
npm run api

# 4. Open dashboard
# http://localhost:3001
```

### If State File Corrupted

```bash
cd d:\tripster-project
cp BACKUP_agent-state.json agent-state.json
```

### If Git History Lost

**You have 10 completed features with these commit hashes:**
- 1.1: d81f99d
- 1.2: 7b10272
- 1.3: 4f0744b
- 1.4: 59a4df1
- 2.1: b57ce7e
- 2.2: e944493
- 2.3: d75b4ac
- 3.1: 7955018
- 3.2: b01295d
- 3.3: ddfc593

---

## Known Issues

1. **Windows spawn errors** - Fixed by using file descriptors
2. **npx not found** - Fixed by using local tsx.cmd
3. **State file resets** - Fixed with init-state.ts and fix-state.ts
4. **Completion count wrong** - Always verify from git: `git log --grep="feat("`

---

## Contact & Support

**Dashboard:** http://localhost:3001
**Roadmap:** d:/tripster-project/6-months-roadmap.md
**State:** d:/tripster-project/agent-state.json
**Queue:** d:/tripster-project/task-queue.json

**Verify completion count:**
```bash
git log --all --grep="feat([0-9]" --oneline | wc -l
```
Should show: **10**

---

**Last Updated:** Feb 22, 2026
**Status:** 40% Complete (10/25 features)
**Next Priority:** Set via `npm run tasks prioritize <id> -p 1`
