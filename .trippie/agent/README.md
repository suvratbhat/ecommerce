# Trippie — Autonomous Development Agent

Trippie is a self-directed coding agent that implements your product roadmap while you sleep. It picks the next feature, writes the code, runs tests, fixes failures, commits, and emails you a summary. You wake up to working software.

---

## Why Trippie Instead of Just Asking Claude / Gemini / ChatGPT?

The honest answer: those tools are **reactive**. You prompt → they respond → you evaluate → you prompt again. Every step needs you. Every session starts from scratch.

Trippie is **proactive**. You define the roadmap once. From that point it runs — autonomously, nightly, unattended — picking tasks, writing code, running tests, repairing failures, and committing results. Your involvement is a 10-minute morning review.

| | Chat / Copilot (Claude, Gemini, ChatGPT) | Trippie |
|---|---|---|
| **Initiation** | You prompt every time | You write the roadmap once |
| **Where you work** | At your keyboard, in the chat | Asleep — Trippie runs at 2 AM |
| **Roadmap planning** | Manual — you describe features ad hoc | AI suggests a full roadmap from your codebase or project description |
| **Setup experience** | Paste context into a chat box | Guided forms: name, goals, tech stack, features — no markdown required |
| **Runs tests** | Never | Always — and self-repairs failures automatically |
| **Remembers what it built** | Per session only | Permanent state across days and sessions |
| **Handles infra (migrations, RLS)** | Only if you remind it | Built into every prompt, derived from your stack |
| **Deployment verification** | Never | Before every commit — migrations, RLS, orphaned components, redeployments |
| **Priority queue** | No | P1–P5 with bug escalation |
| **Learns from feedback** | Lost on refresh | Stored and injected into every future prompt |
| **Existing codebase** | Paste files manually | Brownfield mode — full codebase analysis, AI-suggested roadmap |
| **New project** | Start chatting and hope for consistency | Greenfield mode — describe goals, AI generates structured roadmap |
| **Database agnostic** | Whatever you describe | Auto-detects Supabase, Prisma, Drizzle, MongoDB, raw SQL |
| **Test framework agnostic** | Whatever you describe | Auto-detects Vitest, Jest, pytest, RSpec, Go test |
| **Cost** | $20+/month, plus API credits for every prompt | Uses your **existing** Claude / OpenAI / Gemini subscription — no extra billing |
| **Prompt token cost** | High — re-explain context every session | ~80% smaller — structured prompts, agent explores codebase itself |

---

## The Core Loop

```
You set up once
  (brownfield: AI analyses codebase + suggests roadmap)
  (greenfield: describe project + AI generates roadmap)
         ↓
Trippie wakes at 2 AM
         ↓
  Analyses your project once:
    detects tech stack, database, test framework,
    migration dirs, service dirs, serverless functions
         ↓
  Picks highest-priority task
         ↓
  Builds a prompt from what it detected
    (no hardcoded assumptions)
         ↓
  Writes code (up to 25 turns)
         ↓
  Runs tests → fail? → self-repairs
         ↓
  Verifies deployment (migrations, RLS, orphaned components, service redeploys)
         ↓
  Commits to git → emails you a report
         ↓
  Moves to next task
```

---

## Real-World Scenarios

### Scenario 1: A backlog that never shrinks

You have a solid roadmap — 20+ features clearly specified. The problem isn't knowing what to build, it's having the hours to build it.

With Trippie, each night becomes a sprint. You arrive in the morning, check your email summary, review the branch in 10 minutes, and merge. **Features ship while you sleep, not instead of sleep.**

---

### Scenario 2: "I don't know what to build next" — Trippie suggests it

You have an existing app but no structured roadmap. You open the **Setup → Brownfield** tab and click **Suggest with AI**.

Trippie reads its codebase analysis — every component, service function, context, and database table it has detected — and returns a structured, month-by-month roadmap of **user-facing business features** that extend what your app already does. Not "add tests" or "refactor error handling" — actual product features in your domain.

For a travel app: *Trip Detail & Inline Editing*, *Trip Search & Smart Filters*, *Share Trip with Others*.
For a marketplace: *Product Recommendations Dashboard*, *Order Status Notifications*, *Bulk Listing Actions*.

Review it in the guided form editor, adjust the titles and descriptions to match your vision, then click **Import to Queue**. Trippie starts working tonight.

---

### Scenario 3: Starting from scratch — no guesswork on tech stack

You have a product idea but no code. Open **Setup → Greenfield**, fill in the guided form:

- **Project name & domain**: FastInvoice — B2B SaaS for freelancers
- **Description**: 2–3 sentences about what the app does
- **Target users**: Freelancers billing 5–20 clients per month
- **Goals**: 3 bullet points about what success looks like
- **Planned features**: rough list — authentication, invoice creation, PDF export, payment tracking

Click **Suggest with AI** on the Tech Stack card. Based on your description and goals, Trippie's LLM suggests a stack: TypeScript / Next.js / Supabase / Vercel / Vitest. Adjust if needed. Then click **Generate Roadmap** — a full multi-month structured roadmap comes back, ready to import. No codebase analysis needed because there's no codebase yet.

---

### Scenario 4: A production bug outside business hours

Something breaks at midnight. You're not at your desk, but you can open the dashboard on your phone and drop in a task:

```
Title:       Checkout fails for users with non-ASCII names
Type:        bug
Priority:    P1 (Critical)
Description: TypeError thrown in sanitizeUserInput() when name contains
             accented characters. Affects ~15% of new signups.
             Error logged in Sentry: event ID abc123.
```

P1 tasks jump the queue. By morning, the fix is committed and tested. You review, merge, deploy.

---

### Scenario 5: A demo changes your priorities

You have a demo next week. The search feature planned for month 3 would make a much stronger impression than what's next in the queue.

Bump it to P1 in the dashboard. Trippie works on search tonight instead. Everything else shifts back automatically — nothing is lost.

---

### Scenario 6: Trippie develops a habit you don't like

You notice a pattern: Trippie keeps reaching for `any` types in TypeScript. You don't want that.

```
Dashboard → 1-on-1 Session → Add Feedback
  Category: Code Quality
  Text: Never use `any` types. Use `unknown` and narrow it properly.
        Prefer explicit return types on all functions.
```

From that point on, this constraint is injected into every prompt. One correction, permanent effect.

---

### Scenario 7: Switching AI providers without touching config files

You want to run a week's features through Gemini 2.5 Pro to compare quality with Claude.

Open **Settings** in the dashboard. The LLM Configuration card shows a provider dropdown with human-readable labels, a model selector with known models for that provider, and a clear info banner explaining exactly what credentials are needed and what billing applies:

- **Claude Code**: uses your claude.ai subscription credits — no separate API key needed for any Trippie AI feature
- **OpenAI**: direct API billing — key from platform.openai.com
- **Google Gemini**: direct API quota — key from aistudio.google.com

Change provider, pick model from dropdown, save. No `.env` edits, no restart. Switch back just as easily.

---

### Scenario 8: Migrating to a different tech stack

You started with Supabase/React but you're evaluating a rewrite in Django/PostgreSQL. Drop Trippie into the new repo. On next run it detects: language (Python), framework (Django), database (postgres/raw SQL), migration dir (`db/migrations/`), test framework (pytest). Every subsequent prompt — infrastructure rules, test import patterns, migration guidance — is automatically recalibrated. No configuration changes needed.

---

## Key Features

**AI-assisted roadmap planning**
Two modes — brownfield and greenfield — both with AI assistance.

*Brownfield*: Trippie analyses your codebase (components, services, database tables) and uses that understanding to suggest a roadmap of user-facing business features that extend what the app already does. Features are domain-aware — a travel app gets travel features, not generic tech improvements.

*Greenfield*: Describe your project in a guided form. Trippie's LLM suggests a tech stack based on your goals and planned features, then generates a complete structured roadmap — month-by-month, with implementation detail, file paths, and impact scores. Import it and start running.

**Guided setup forms — no markdown editing**
Setup is a structured form experience: project name, domain, description, target users, goals list, features list, tech stack dropdowns. For brownfield, month cards with expandable feature cards replace raw text editing. AI suggestions fill the forms — you review and adjust, not write from scratch.

**Uses your existing subscription**
When configured with Claude Code, Trippie routes all AI calls (roadmap generation, tech stack suggestion, codebase analysis) through the `claude` CLI subprocess — the same process that powers your coding agent. Your claude.ai subscription credits cover everything. No separate Anthropic API billing required. OpenAI and Gemini providers use their respective APIs with a clear explanation of what credentials are needed.

**Brownfield & Greenfield modes**
Two first-class workflows selectable from the Setup tab. Brownfield runs a full codebase analysis on your existing project. Greenfield skips analysis entirely, takes a plain-language project description, and generates a complete roadmap automatically — then loads it straight into the queue.

**Self-correcting project analysis**
On first run (or once per day), Trippie scans the project and builds a `ProjectKnowledge` snapshot: tech stack, architecture patterns, database type, migration directory, serverless function directory, service sub-directories, existing DB schema, RLS policies, and SECURITY DEFINER functions. Every subsequent prompt, check, and auto-fix is derived from this snapshot. Nothing is hardcoded — if the project changes stack, the next analysis snapshot recalibrates everything automatically.

**Autonomous execution loop**
Runs unattended. Processes one feature per run, moves to the next automatically. Scheduled nightly or triggered from the dashboard.

**Self-repairing test cycle**
After implementing a feature, Trippie runs your project's test runner (detected automatically — Vitest, Jest, pytest, RSpec, Go test, or your custom command). If tests fail, it generates a repair prompt with the full failure output and tries once more. Features that can't be fixed are marked `failed` with full error logs.

**Deployment-aware prompts**
Every implementation prompt includes the current database schema, active RLS policies, SECURITY DEFINER functions, and pipeline details — derived from the project knowledge snapshot, not hardcoded assumptions. Trippie won't write an `INSERT` that fails RLS, reference a column that doesn't exist in migrations, or call a direct insert where an `.rpc()` is required.

**Stack-agnostic infrastructure rules**
Prompt sections are generated from what was detected, not from a fixed template:
- Supabase → migration SQL files, RLS policy rules, SECURITY DEFINER patterns
- Prisma → schema.prisma edits first, then `npx prisma migrate dev`
- Drizzle → schema update, then `drizzle-kit generate && push`
- MongoDB → schemaless guidance, index hints for new query patterns
- React/Next.js → `@testing-library/react` imports, component test locations
- Vue/Nuxt → `@vue/test-utils` imports
- pytest → fixture and `mocker.patch()` patterns
- Go → `testing.T` with testify assertions

**Deployment verification (knowledge-driven)**
Before committing, Trippie runs 7 checks — each gated on what was detected during analysis:
1. New migration files that need manual application
2. Code referencing DB columns not yet in the schema (SQL databases only)
3. Direct inserts on RLS-protected tables without matching INSERT policies (Supabase only)
4. Changes to auto-detected service sub-directories requiring redeployment
5. Changes to serverless/edge function directories requiring platform deployment
6. Direct `.from().insert()` calls that should use `.rpc()` for SECURITY DEFINER tables
7. New component files that are created but never imported or rendered

**Smart import — append, not overwrite**
Importing a new AI-suggested roadmap never destroys existing work. Features already in the queue that are in-progress or completed are left untouched. Pending features are updated with the new roadmap data. New features are appended. You can re-import after editing the roadmap without resetting progress.

**Persistent priority queue**
Tasks survive restarts and multiple sessions. Add a bug mid-run — it jumps to P1 immediately. Pause features waiting on external dependencies. Resume them later.

**Feedback injection**
Feedback you leave in the 1-on-1 Session tab is stored in `feedback.json` and prepended to every future implementation prompt. Tell Trippie once to prefer functional components — it remembers that across all future sessions and all future features.

**Provider-aware settings UI**
The Settings tab adapts to your chosen provider. Select Claude Code and the UI explains subscription credit routing with a model dropdown showing Opus, Sonnet, and Haiku. Select OpenAI and it shows a GPT-4o/mini/o3-mini dropdown with a link to get an API key. Select Gemini and it shows Flash/Pro options with a link to Google AI Studio. No raw model ID typing required.

**Token-efficient prompts**
Trippie builds a compact, structured prompt — conventions, infra constraints, task spec — and instructs the agent to explore the codebase with its own tools rather than having that content pasted in. The result is a prompt roughly 80% smaller than an equivalent hand-crafted one. Over 25 turns per feature, across a 25-feature roadmap, this compounds to a significant reduction in token spend without sacrificing implementation quality.

**Git hygiene**
Always commits to a dated branch (`agent/YYYY-MM-DD`), never to `main`. Auto-creates a PR at the end of each session. You review and merge — Trippie never pushes to production unilaterally.

---

## What Trippie Is Not

**Not a general-purpose agent.** It's scoped to a single project and roadmap. That scope is what makes it effective — it carries deep project context in every prompt.

**Not magic.** It implements what the roadmap describes. Vague task descriptions produce vague implementations. Be specific.

**Not a replacement for your judgment.** You still review the code before merging. Trippie handles the mechanical implementation work.

---

## Getting Started

```bash
# 1. Configure agent/.env (API key optional for Claude Code — subscription covers it)
LLM_PROVIDER=claude-code
LLM_API_KEY=sk-ant-...        # optional if using claude.ai subscription
RESEND_API_KEY=re_...
RECIPIENT_EMAIL=you@example.com

# 2. Start the dashboard
npm run api
# Opens at http://localhost:3001

# 3. Choose your mode
# Dashboard → Setup → Brownfield (existing project) or Greenfield (new project)

# 4. Let AI plan your roadmap
# Brownfield: click "Suggest with AI" → review AI-suggested features → Import to Queue
# Greenfield: fill guided form → Suggest tech stack → Generate Roadmap → Import to Queue

# 5. Run
# Dashboard → Control Panel → Run Now
# (or wait for the 2 AM scheduled run)
```

Full setup guide: [developer-handbook/local-setup.md](../developer-handbook/local-setup.md)

---

## Dashboard Tabs

| Tab | What You Do Here |
|---|---|
| Setup | Choose Brownfield or Greenfield mode; use guided forms; let AI suggest tech stack or full roadmap from codebase analysis; import features to queue |
| Control Panel | Trigger a run, check status, watch live logs |
| Task Queue | Add bugs, reprioritize features, pause/resume tasks |
| 1-on-1 Session | Leave feedback that shapes all future implementations |
| Progress | See status of every roadmap feature at a glance |
| Console | Live log output — see exactly what Trippie is doing right now |
| Settings | Change LLM provider (with per-provider guidance), pick model from dropdown, set API key, configure email |
