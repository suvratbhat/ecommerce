import { loadConfig } from './config.js';
import { parseRoadmap } from './roadmap-parser.js';
import { StateManager } from './state-manager.js';
import { buildImplementationPrompt, buildRepairPrompt } from './prompt-builder.js';
import { runLLM } from './code-runner.js';
import { runTests } from './test-runner.js';
import { EmailService } from './email-service.js';
import { Scheduler } from './scheduler.js';
import { createDailyBranch, gitCommitFeature, createPullRequest, switchToMain } from './git-ops.js';
import { verifyDeploymentReadiness, formatVerificationResults } from './deployment-verifier.js';
import { TaskQueue } from './task-queue.js';
import { FeedbackManager } from './feedback-store.js';
import { loadOrBuildProjectKnowledge } from './project-knowledge.js';
import { cloneOrPullRepo, deriveLocalPath } from './repo-manager.js';
import { getProjectMode, getGreenfieldProjectSummary } from './project-mode.js';
import type { RoadmapFeature, AgentConfig, CodeRunResult, ProjectKnowledge } from './types.js';
import path from 'path';
import fs from 'fs';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __agentDir = path.dirname(__filename);

async function main() {
  console.log('\n' + '='.repeat(60));
  console.log('  🚗  TRIPPIE  -  Autonomous Coding Agent');
  console.log('='.repeat(60));
  console.log(`  Started at: ${new Date().toLocaleString()}`);
  console.log(`  Platform:   ${process.platform} | Node ${process.version}`);
  console.log('='.repeat(60));

  console.log('\n[Trippie] Loading configuration...');
  const config = loadConfig();
  console.log(`[Trippie]   Project root: ${config.projectRoot}`);
  console.log(`[Trippie]   Roadmap:      ${config.roadmapPath}`);
  console.log(`[Trippie]   State file:   ${config.statePath}`);
  console.log(
    `[Trippie]   LLM:          ${config.llm.provider} / ${config.llm.model || '(default)'}`
  );
  console.log(`[Trippie]   Max turns:    ${config.llm.maxTurns}`);
  console.log(`[Trippie]   Max retries:  ${config.llm.maxRetries}`);

  // Determine project mode and pick roadmap file accordingly
  const agentDir = __agentDir;
  const settingsPathForMode = path.join(agentDir, 'settings.json');
  const projectMode = getProjectMode(settingsPathForMode);
  console.log(`[Trippie]   Mode: ${projectMode.toUpperCase()}`);

  let roadmapPath = config.roadmapPath;
  if (projectMode === 'brownfield') {
    const bfPath = path.join(agentDir, 'brownfield-roadmap.md');
    if (fs.existsSync(bfPath)) roadmapPath = bfPath;
  } else {
    const gfPath = path.join(agentDir, 'greenfield-generated-roadmap.md');
    if (fs.existsSync(gfPath)) roadmapPath = gfPath;
  }

  console.log('\n[Trippie] Parsing roadmap...');
  const features = parseRoadmap(roadmapPath);
  console.log(
    `[Trippie]   Found ${features.length} features across ${new Set(features.map((f) => f.month)).size} months`
  );

  const stateManager = new StateManager(config.statePath);
  const emailService = new EmailService(config);
  // Run 24/7 by default - Task Scheduler controls when it starts
  const scheduler = new Scheduler(0, 23);

  stateManager.initializeFromRoadmap(features);
  stateManager.resetForNewRun();

  const progress = stateManager.getProgressSummary();
  console.log('\n[Trippie] Progress overview:');
  console.log(`[Trippie]   Total:     ${progress.total} features`);
  console.log(`[Trippie]   Completed: ${progress.completed}`);
  console.log(`[Trippie]   Failed:    ${progress.failed}`);
  console.log(`[Trippie]   Pending:   ${progress.pending}`);
  const pct = progress.total > 0 ? Math.round((progress.completed / progress.total) * 100) : 0;
  const bar = '█'.repeat(Math.round(pct / 5)) + '░'.repeat(20 - Math.round(pct / 5));
  console.log(`[Trippie]   [${bar}] ${pct}%`);

  // Clone/pull repository if configured
  if (config.repo?.url) {
    const localPath = config.repo.localPath || deriveLocalPath(config.repo.url, agentDir);
    console.log(
      `\n[Trippie] Syncing repository: ${config.repo.url} (branch: ${config.repo.branch})`
    );
    cloneOrPullRepo(config.repo.url, localPath, config.repo.branch);
  }

  // Load or build project knowledge (mode-aware)
  let projectKnowledge: ProjectKnowledge;

  if (projectMode === 'greenfield') {
    console.log('\n[Trippie] Greenfield mode — skipping codebase analysis');
    const overviewPath = path.join(agentDir, 'greenfield-overview.md');
    const overviewContent = fs.existsSync(overviewPath)
      ? fs.readFileSync(overviewPath, 'utf-8')
      : '';
    const overviewSummary = overviewContent
      ? getGreenfieldProjectSummary(overviewContent)
      : 'Greenfield project — no existing codebase';
    console.log(`[Trippie]   Overview: ${overviewSummary.slice(0, 80)}...`);

    projectKnowledge = {
      version: 2,
      generatedAt: new Date().toISOString(),
      projectRoot: config.projectRoot,
      repoUrl: config.repo?.url,
      techStack: {
        language: 'typescript',
        databases: [],
        dependencies: [],
        devDependencies: [],
      },
      architecture: {
        projectType: 'unknown',
        patterns: [],
        srcDir: 'src',
        testDir: '__tests__',
        hasDocker: false,
        conventions: 'Follow best practices for the chosen tech stack.',
      },
      codebase: {
        generatedAt: new Date().toISOString(),
        summary: overviewSummary,
        componentImports: {},
      },
      deployment: {
        generatedAt: new Date().toISOString(),
        database: 'none',
        pipelines: [],
        pendingMigrations: [],
        migrationDir: null,
        serviceDirs: [],
        serverlessFunctionDir: null,
        dbTables: {},
        rlsPolicies: {},
        securityDefinerFunctions: [],
        edgeFunctions: [],
        summary: 'No deployment infrastructure yet (greenfield project).',
      },
      promptSummary: `## Project Context (Greenfield)\n${overviewSummary}\n\nThis is a new project — create all files from scratch following best practices for the chosen tech stack.`,
    };
  } else {
    // Brownfield: full codebase analysis (cached 24 h)
    console.log('\n[Trippie] Loading project knowledge...');
    const knowledgePath = path.join(agentDir, 'project-knowledge.json');
    const { knowledge, isFirstRun } = loadOrBuildProjectKnowledge(
      config.projectRoot,
      knowledgePath,
      false,
      config.repo?.url
    );
    projectKnowledge = knowledge;
    if (isFirstRun) {
      console.log('[Trippie]   First run — full project analysis complete');
    }
    const { techStack, architecture, deployment: deploymentKnowledge } = projectKnowledge;
    console.log(
      `[Trippie]   Tech: ${techStack.language}${techStack.framework ? ` / ${techStack.framework}` : ''}`
    );
    console.log(`[Trippie]   Type: ${architecture.projectType}`);
    console.log(`[Trippie]   Pipelines: ${deploymentKnowledge.pipelines.length}`);
    console.log(
      `[Trippie]   Database: ${deploymentKnowledge.database}, DB tables: ${Object.keys(deploymentKnowledge.dbTables).length}`
    );
    console.log(`[Trippie]   RLS tables: ${Object.keys(deploymentKnowledge.rlsPolicies).length}`);
    console.log(
      `[Trippie]   SECURITY DEFINER funcs: ${deploymentKnowledge.securityDefinerFunctions.length}`
    );
    for (const p of deploymentKnowledge.pipelines) {
      console.log(`[Trippie]     ${p.name} [${p.type.toUpperCase()}]: ${p.trigger}`);
    }
  }

  // Initialize task queue (optional — falls back to roadmap order if not present)
  const queuePath = path.join(agentDir, 'task-queue.json');
  const taskQueue = fs.existsSync(queuePath) ? new TaskQueue(queuePath) : null;
  if (taskQueue) {
    console.log(`[Trippie]   Task queue loaded (${taskQueue.listTasks().length} tasks)`);
  } else {
    console.log('[Trippie]   No task queue — using roadmap order');
  }

  // Initialize feedback manager
  const feedbackPath = path.join(agentDir, 'feedback.json');
  const feedbackManager = new FeedbackManager(feedbackPath);
  const fbCount = feedbackManager.getAllEntries().length;
  if (fbCount > 0) {
    console.log(`[Trippie]   Feedback loaded (${fbCount} entries)`);
  }

  // Create a daily branch - agent NEVER commits to main/master
  const branchName = createDailyBranch(config);
  console.log(`[Orchestrator] Working on branch: ${branchName}`);

  let featuresProcessedThisRun = 0;
  const completedFeatureNames: string[] = [];
  const failedFeatureNames: string[] = [];

  // Track time slots for each feature worked on
  interface TimeSlot {
    featureId: string;
    featureTitle: string;
    startedAt: Date;
    finishedAt: Date;
    result: string;
  }
  const timeSlots: TimeSlot[] = [];
  const runStartedAt = new Date();

  // Main loop: process features one at a time
  while (true) {
    if (!scheduler.shouldContinueToday()) {
      console.log('[Orchestrator] Outside execution window. Stopping.');
      break;
    }

    const feature = taskQueue
      ? taskQueue.getNextTask(features, stateManager)
      : stateManager.getNextFeature(features);
    if (!feature) {
      const allDone = taskQueue
        ? taskQueue
            .listTasks()
            .every(
              (t) => t.status === 'completed' || t.status === 'failed' || t.status === 'skipped'
            )
        : stateManager.getProgressSummary().pending === 0;
      if (allDone && (taskQueue ? taskQueue.listTasks().length > 0 : features.length > 0)) {
        printCompletionBanner(stateManager.getProgressSummary());
      } else {
        console.log('[Orchestrator] No more features to process.');
      }
      break;
    }

    const featureIndex = features.indexOf(feature) + 1;
    const featureState = stateManager.getFeatureState(feature.id);
    const attemptNum = (featureState?.attempts || 0) + 1;

    console.log('\n' + '-'.repeat(60));
    console.log(`  FEATURE ${featureIndex}/${features.length}: ${feature.id} - ${feature.title}`);
    console.log('-'.repeat(60));
    console.log(`  Month:        ${feature.month}`);
    console.log(`  Impact:       ${feature.impact}`);
    console.log(`  Attempt:      ${attemptNum} of ${config.maxAttemptsPerFeature}`);
    console.log(
      `  Description:  ${feature.description.substring(0, 120)}${feature.description.length > 120 ? '...' : ''}`
    );
    if (feature.files.create.length > 0) {
      console.log(`  Files to create: ${feature.files.create.join(', ')}`);
    }
    if (feature.files.modify.length > 0) {
      console.log(`  Files to modify: ${feature.files.modify.join(', ')}`);
    }
    if (feature.dependencies.length > 0) {
      console.log(`  Dependencies: ${feature.dependencies.join(', ')}`);
    }
    console.log('-'.repeat(60));

    stateManager.markInProgress(feature.id);
    taskQueue?.markInProgress(feature.id);
    const featureStartedAt = new Date();

    const result = await processFeature(
      feature,
      config,
      stateManager,
      emailService,
      scheduler,
      projectKnowledge,
      feedbackManager
    );

    const featureFinishedAt = new Date();

    const elapsed = fmtDuration(featureFinishedAt.getTime() - featureStartedAt.getTime());

    if (result === 'completed') {
      featuresProcessedThisRun++;
      completedFeatureNames.push(`${feature.id} ${feature.title}`);
      taskQueue?.markCompleted(feature.id);
      timeSlots.push({
        featureId: feature.id,
        featureTitle: feature.title,
        startedAt: featureStartedAt,
        finishedAt: featureFinishedAt,
        result: 'completed',
      });
      console.log(`\n[Trippie] ✅ Feature ${feature.id} COMPLETED in ${elapsed}`);
    } else if (result === 'rate_limited') {
      console.log(`\n[Trippie] ⏳ Rate limited - will retry after sleep`);
      continue;
    } else if (result === 'context_limited') {
      stateManager.markFailed(feature.id, 'Context length exceeded - prompt too large');
      taskQueue?.markFailed(feature.id);
      failedFeatureNames.push(`${feature.id} ${feature.title}`);
      timeSlots.push({
        featureId: feature.id,
        featureTitle: feature.title,
        startedAt: featureStartedAt,
        finishedAt: featureFinishedAt,
        result: 'skipped (context limit)',
      });
      console.log(`\n[Trippie] ⚠️  Feature ${feature.id} SKIPPED (context limit) after ${elapsed}`);
    } else {
      taskQueue?.markFailed(feature.id);
      failedFeatureNames.push(`${feature.id} ${feature.title}`);
      timeSlots.push({
        featureId: feature.id,
        featureTitle: feature.title,
        startedAt: featureStartedAt,
        finishedAt: featureFinishedAt,
        result: 'failed',
      });
      console.log(`\n[Trippie] ❌ Feature ${feature.id} FAILED after ${elapsed}`);
    }
  }

  // Create Pull Request if any features were processed
  const finalProgress = stateManager.getProgressSummary();
  let prUrl = '';

  console.log('\n' + '='.repeat(60));
  console.log('  TRIPPIE - Run Complete');
  console.log('='.repeat(60));
  console.log(`  Features processed this run: ${featuresProcessedThisRun}`);
  console.log(
    `  Completed: ${completedFeatureNames.length} | Failed: ${failedFeatureNames.length}`
  );
  console.log(
    `  Overall progress: ${finalProgress.completed}/${finalProgress.total} features done`
  );
  console.log('='.repeat(60));

  if (featuresProcessedThisRun > 0) {
    console.log('\n[Trippie] Creating Pull Request...');
    prUrl = createPullRequest(config, completedFeatureNames, failedFeatureNames);
    if (prUrl) {
      console.log(`[Trippie]   PR URL: ${prUrl}`);
    } else {
      console.log('[Trippie]   PR creation skipped or failed');
    }
  }

  // Send daily summary email
  console.log('\n[Trippie] Sending daily summary email...');

  const runFinishedAt = new Date();
  const summarySnippet = buildDailySummarySnippet(
    stateManager,
    features,
    timeSlots,
    runStartedAt,
    runFinishedAt
  );
  const prInfo = prUrl ? `\n\nPull Request: ${prUrl}` : '';

  await emailService.send({
    subject: `Daily Summary - ${finalProgress.completed}/${finalProgress.total} features complete (${featuresProcessedThisRun} this run)`,
    featureId: 'N-A',
    featureTitle: `Daily Summary - ${new Date().toLocaleDateString()}`,
    status: 'daily_summary',
    codeSnippet: summarySnippet + prInfo,
    testResults: null,
    errorDetails: null,
    overallProgress: finalProgress,
  });

  // Switch back to main branch for a clean state
  switchToMain(config);

  console.log('[Orchestrator] Done.');
}

async function processFeature(
  feature: RoadmapFeature,
  config: AgentConfig,
  stateManager: StateManager,
  emailService: EmailService,
  scheduler: Scheduler,
  projectKnowledge: ProjectKnowledge,
  feedbackManager: FeedbackManager
): Promise<'completed' | 'failed' | 'rate_limited' | 'context_limited'> {
  const { codebase: codebaseKnowledge, deployment: deploymentKnowledge } = projectKnowledge;
  const featureState = stateManager.getFeatureState(feature.id);
  const isRetry = (featureState?.attempts || 0) > 1;
  const previousError = featureState?.errorLog?.slice(-1)[0];

  // Step 1: Build prompt (now includes deployment awareness)
  console.log('\n[Step 1/7] Building implementation prompt...');
  const feedbackSection = feedbackManager.buildFeedbackSection(feature.id);
  const prompt = buildImplementationPrompt(
    feature,
    config,
    isRetry,
    previousError,
    projectKnowledge,
    feedbackSection || undefined
  );
  console.log(`[Step 1/7]   Prompt size: ${prompt.length} chars`);
  console.log(
    `[Step 1/7]   Retry mode: ${isRetry ? 'YES (previous attempt failed)' : 'No (first attempt)'}`
  );
  console.log(`[Step 1/7]   Includes deployment awareness: YES`);
  if (isRetry && previousError) {
    console.log(`[Step 1/7]   Previous error: ${previousError.substring(0, 150)}...`);
  }

  // Step 2: Invoke LLM coding agent (with rate limit retries)
  console.log(`\n[Step 2/7] Invoking LLM agent (${config.llm.provider})...`);
  console.log(`[Step 2/7]   Working directory: ${config.projectRoot}`);
  console.log(`[Step 2/7]   Max turns: ${config.llm.maxTurns}`);
  let codeResult: CodeRunResult | null = null;
  let retryCount = 0;

  while (retryCount < config.llm.maxRetries) {
    if (retryCount > 0) {
      console.log(`[Step 2/7]   Retry ${retryCount}/${config.llm.maxRetries}...`);
    }
    codeResult = await runLLM(prompt, config);

    if (codeResult.isRateLimit) {
      await scheduler.handleRateLimit(
        retryCount,
        config.llm.rateLimitSleepMs,
        codeResult.rateLimitResetTime
      );
      retryCount++;
      continue;
    }

    if (codeResult.isContextLimit) {
      return 'context_limited';
    }

    break; // Success or non-retriable error
  }

  if (!codeResult) {
    stateManager.markFailed(feature.id, 'No result from Claude Code');
    return 'rate_limited';
  }

  const duration = (codeResult.durationMs / 1000).toFixed(1);
  console.log(`\n[Step 2/7] Claude Code finished.`);
  console.log(`[Step 2/7]   Duration: ${duration}s`);
  console.log(`[Step 2/7]   Exit status: ${codeResult.success ? 'SUCCESS' : 'FAILED'}`);
  console.log(`[Step 2/7]   Output length: ${codeResult.output.length} chars`);

  if (!codeResult.success) {
    stateManager.markFailed(feature.id, codeResult.error || 'Unknown error');

    await emailService.send({
      subject: `FAILED: Feature ${feature.id} - ${feature.title}`,
      featureId: feature.id,
      featureTitle: feature.title,
      status: 'failed',
      codeSnippet: codeResult.output.substring(0, 3000),
      testResults: null,
      errorDetails: codeResult.error,
      overallProgress: stateManager.getProgressSummary(),
    });
    return 'failed';
  }

  // Step 3: Run tests
  const testPattern = deriveTestPattern(feature);
  console.log(`\n[Step 3/7] Running tests...`);
  console.log(`[Step 3/7]   Test pattern: ${testPattern || '(all tests)'}`);
  let testResults = runTests(config, testPattern);
  const testIcon =
    testResults.failed === 0 && testResults.total > 0
      ? 'PASS'
      : testResults.failed > 0
        ? 'FAIL'
        : 'SKIP';
  console.log(
    `[Step 3/7]   Result: ${testIcon} - ${testResults.passed}/${testResults.total} passed, ${testResults.failed} failed, ${testResults.skipped} skipped`
  );
  if (testResults.failedTests.length > 0) {
    console.log(`[Step 3/7]   Failed tests:`);
    for (const ft of testResults.failedTests) {
      console.log(`[Step 3/7]     - ${ft}`);
    }
  }

  // Step 4: Self-repair if tests fail
  if (testResults.failed > 0) {
    console.log(
      `\n[Step 4/7] Self-repair: ${testResults.failed} test(s) failing, sending failures back to Claude...`
    );
    const repairPrompt = buildRepairPrompt(
      feature,
      testResults.failedTests,
      testResults.output,
      deploymentKnowledge
    );

    const repairResult = await runLLM(repairPrompt, config);

    if (repairResult.success) {
      console.log('[Step 4/7]   Repair complete, re-running tests...');
      const rerunResults = runTests(config, testPattern);
      console.log(
        `[Step 4/7]   After repair: ${rerunResults.passed}/${rerunResults.total} passed, ${rerunResults.failed} failed`
      );

      if (rerunResults.failed === 0 && rerunResults.total > 0) {
        testResults = rerunResults;
        // Fall through to verification
      } else {
        // Repair didn't fix everything
        stateManager.markFailed(
          feature.id,
          `Tests still failing after repair: ${rerunResults.failedTests.join(', ')}`
        );
        await emailService.send({
          subject: `FAILED: Feature ${feature.id} - Tests failing after repair`,
          featureId: feature.id,
          featureTitle: feature.title,
          status: 'failed',
          codeSnippet: codeResult.output.substring(0, 3000),
          testResults: rerunResults,
          errorDetails: `${rerunResults.failed} test(s) still failing after repair attempt`,
          overallProgress: stateManager.getProgressSummary(),
        });
        return 'failed';
      }
    } else {
      stateManager.markFailed(feature.id, `Repair failed: ${repairResult.error}`);
      return 'failed';
    }
  }

  // Step 5: DEPLOYMENT VERIFICATION (NEW)
  // Catches: missing migrations, wrong RLS policies, unreferenced columns,
  // video-service changes without redeploy, edge function changes without deploy
  console.log(`\n[Step 5/7] Verifying deployment readiness...`);
  const verification = verifyDeploymentReadiness(feature, config, projectKnowledge);
  const verificationLog = formatVerificationResults(verification);
  console.log(verificationLog);

  if (verification.manualActions.length > 0) {
    console.log(
      `\n[Step 5/7] ⚠️  ${verification.manualActions.length} manual action(s) required after deploy:`
    );
    for (let i = 0; i < verification.manualActions.length; i++) {
      console.log(`[Step 5/7]   ${i + 1}. ${verification.manualActions[i]}`);
    }
  }

  // If verification found issues, attempt auto-fix for migration/RLS problems
  if (!verification.allPassed) {
    const fixableIssues = verification.checks.filter(
      (c) =>
        c.status === 'warning' &&
        (c.name.startsWith('Column check:') ||
          c.name.startsWith('RLS:') ||
          c.name.startsWith('SECURITY DEFINER:') ||
          c.name.startsWith('Orphaned component:'))
    );

    if (fixableIssues.length > 0) {
      console.log(
        `\n[Step 5/7] Found ${fixableIssues.length} fixable issue(s). Sending back to Claude for auto-fix...`
      );

      const fixPrompt = buildInfraFixPrompt(
        feature,
        fixableIssues.map((i) => i.message),
        projectKnowledge
      );
      const fixResult = await runLLM(fixPrompt, config);

      if (fixResult.success) {
        console.log('[Step 5/7]   Infrastructure fix applied. Re-running tests...');
        const rerunResults = runTests(config, testPattern);
        if (rerunResults.failed > 0) {
          stateManager.markFailed(
            feature.id,
            `Tests failing after infra fix: ${rerunResults.failedTests.join(', ')}`
          );
          return 'failed';
        }
        testResults = rerunResults;

        // Re-verify
        const reVerification = verifyDeploymentReadiness(feature, config, projectKnowledge);
        console.log(
          `[Step 5/7]   Re-verification: ${reVerification.manualActions.length} manual actions remaining`
        );
      } else {
        console.log(`[Step 5/7]   Infrastructure fix failed: ${fixResult.error}`);
        // Don't fail the feature — just note the manual actions needed
      }
    }
  }

  // Step 6: Git commit
  console.log(`\n[Step 6/7] Committing changes to git...`);
  const commitHash = gitCommitFeature(feature.id, feature.title, config);
  console.log(`[Step 6/7]   Commit hash: ${commitHash}`);

  // Step 7: Mark completed and send email (include deployment actions)
  console.log(`\n[Step 7/7] Marking feature complete and sending notification...`);
  stateManager.markCompleted(feature.id, commitHash, testResults);

  // Read a snippet of the primary created file for the email
  const codeSnippet = getCreatedFileSnippet(feature, config.projectRoot);

  // Include deployment actions in the email
  const deployActions =
    verification.manualActions.length > 0
      ? `\n\n--- REQUIRED MANUAL ACTIONS ---\n${verification.manualActions.map((a, i) => `${i + 1}. ${a}`).join('\n')}\n`
      : '';

  await emailService.send({
    subject: `COMPLETED: Feature ${feature.id} - ${feature.title}${verification.manualActions.length > 0 ? ' [DEPLOY ACTIONS NEEDED]' : ''}`,
    featureId: feature.id,
    featureTitle: feature.title,
    status: 'completed',
    codeSnippet: (codeSnippet || codeResult.output.substring(0, 3000)) + deployActions,
    testResults,
    errorDetails: null,
    overallProgress: stateManager.getProgressSummary(),
  });

  const updatedProgress = stateManager.getProgressSummary();
  console.log(`[Step 7/7]   Email sent for feature ${feature.id}`);
  console.log(
    `[Step 7/7]   Overall progress: ${updatedProgress.completed}/${updatedProgress.total} completed`
  );

  return 'completed';
}

/**
 * Build a prompt specifically for fixing infrastructure issues
 * (missing migrations, RLS policies, SECURITY DEFINER usage, orphaned components).
 */
function buildInfraFixPrompt(
  feature: RoadmapFeature,
  issues: string[],
  projectKnowledge: ProjectKnowledge
): string {
  const deploymentKnowledge = projectKnowledge.deployment;
  const migDir = deploymentKnowledge.migrationDir;
  const isSupabase = deploymentKnowledge.database === 'supabase';
  const isPrisma = deploymentKnowledge.database === 'prisma';

  const migrationGuidance = migDir
    ? `- If a column is referenced but has no migration: Create a migration file in ${migDir}/ with the schema change.`
    : '- If a column is referenced but has no migration: Create the appropriate migration file for your database.';

  const prismaGuidance = isPrisma
    ? `- If schema changes are needed: Update prisma/schema.prisma first, then run: npx prisma migrate dev`
    : '';

  const supabaseGuidance = isSupabase
    ? `- If an RLS INSERT policy is missing: Create a migration with the CREATE POLICY statement.
  If the insert is for a different user than auth.uid(), create a SECURITY DEFINER function instead.
- If code uses .from().insert() but should use .rpc(): Update the code to use .rpc().`
    : '';

  const securityDefinerSection =
    isSupabase && deploymentKnowledge.securityDefinerFunctions.length > 0
      ? `\n## Existing SECURITY DEFINER Functions\n${deploymentKnowledge.securityDefinerFunctions.join('\n')}`
      : '';

  const tableSchema =
    Object.entries(deploymentKnowledge.dbTables)
      .map(([table, cols]) => `Table ${table}: ${cols.map((c) => c.split(' ')[0]).join(', ')}`)
      .join('\n') || '(no tables detected)';

  // Build component wiring guidance using actual codebase knowledge
  const hasOrphanedComponent = issues.some((i) => i.includes('not imported anywhere'));
  let orphanedComponentGuidance = '';
  if (hasOrphanedComponent) {
    const importMap = projectKnowledge.codebase?.componentImports ?? {};
    const srcDir = projectKnowledge.architecture.srcDir;

    // Find the top parent containers (components that are imported by many others = likely pages/layouts)
    const parentCandidates = Object.entries(importMap)
      .filter(([, importers]) => importers.length >= 2)
      .sort((a, b) => b[1].length - a[1].length)
      .slice(0, 8)
      .map(([name, importers]) => `  ${name} (used in: ${importers.slice(0, 3).join(', ')})`);

    const parentList =
      parentCandidates.length > 0
        ? parentCandidates.join('\n')
        : `  (check ${srcDir}/App.tsx, ${srcDir}/pages/, or the nearest relevant page component)`;

    orphanedComponentGuidance = `- If a component is orphaned (not imported anywhere):
  Read the feature title ("${feature.title}") and the component's own file to understand its purpose.
  Then find the most relevant existing page or container component from the list below and:
  1. Import the new component at the top of that file
  2. Render it in a logical place in the JSX (e.g. inside the relevant tab, section, or route)
  3. Do NOT create a new page — wire it into an existing one

  Known parent components (by usage frequency):
${parentList}`;
  }

  return `
Feature ${feature.id} (${feature.title}) has been implemented and tests pass,
but deployment verification found infrastructure issues that must be fixed:

${issues.map((issue, i) => `${i + 1}. ${issue}`).join('\n')}

## What you must do:
${migrationGuidance}
${prismaGuidance}
${supabaseGuidance}
${orphanedComponentGuidance}
- Do NOT break existing tests. Run tests after your fix.

## Existing Database Schema (${deploymentKnowledge.database})
${tableSchema}
${securityDefinerSection}

Fix these infrastructure issues now. Create migration files as needed.
`.trim();
}

/** Print a fashionable completion banner when the queue hits zero pending tasks */
function printCompletionBanner(progress: {
  completed: number;
  failed: number;
  total: number;
}): void {
  const w = 62;
  const border = '═'.repeat(w);
  const pad = (s: string) => {
    const visible = s.replace(/\x1b\[[0-9;]*m/g, '');
    const spaces = Math.max(0, w - visible.length);
    return s + ' '.repeat(spaces);
  };

  const lines = [
    '',
    `╔${border}╗`,
    `║  ${pad('🛣️   ROAD COMPLETE  ·  ALL FEATURES DELIVERED')}  ║`,
    `╠${border}╣`,
    `║  ${pad(`  ✦  ${progress.completed} feature${progress.completed !== 1 ? 's' : ''} shipped  ·  ${progress.failed} failed  ·  ${progress.total} total`)}  ║`,
    `║  ${pad('  ✦  The queue is empty. Your codebase leveled up.')}  ║`,
    `║  ${pad('  ✦  Review the PR, run your smoke tests, ship it.')}  ║`,
    `╚${border}╝`,
    '',
  ];

  for (const line of lines) {
    console.log(line);
  }
}

/** Derive a test pattern from the feature's primary file */
function deriveTestPattern(feature: RoadmapFeature): string | undefined {
  if (feature.files.create.length > 0) {
    const primaryFile = feature.files.create[0];
    const baseName = path.basename(primaryFile).replace(/\.(ts|tsx)$/, '');
    return baseName;
  }
  return undefined;
}

/** Read the first created file as a code snippet for the email */
function getCreatedFileSnippet(feature: RoadmapFeature, projectRoot: string): string {
  for (const filePath of feature.files.create) {
    const fullPath = path.join(projectRoot, filePath);
    if (fs.existsSync(fullPath)) {
      try {
        const content = fs.readFileSync(fullPath, 'utf-8');
        return content.substring(0, 3000);
      } catch {
        continue;
      }
    }
  }
  return '';
}

/** Format a Date to a short time string like "2:05 AM" */
function fmtTime(d: Date): string {
  return d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', hour12: true });
}

/** Format duration in ms to a human-readable string like "12m 34s" */
function fmtDuration(ms: number): string {
  const totalSec = Math.round(ms / 1000);
  const hrs = Math.floor(totalSec / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  const secs = totalSec % 60;
  if (hrs > 0) return `${hrs}h ${mins}m ${secs}s`;
  if (mins > 0) return `${mins}m ${secs}s`;
  return `${secs}s`;
}

/** Build a text summary of all features for the daily email */
function buildDailySummarySnippet(
  stateManager: StateManager,
  features: RoadmapFeature[],
  timeSlots: Array<{
    featureId: string;
    featureTitle: string;
    startedAt: Date;
    finishedAt: Date;
    result: string;
  }>,
  runStartedAt: Date,
  runFinishedAt: Date
): string {
  const lines: string[] = [];

  // Time log section
  lines.push('Agent Work Log:');
  lines.push(`  Run started:  ${fmtTime(runStartedAt)}`);
  lines.push(`  Run finished: ${fmtTime(runFinishedAt)}`);
  lines.push(`  Total time:   ${fmtDuration(runFinishedAt.getTime() - runStartedAt.getTime())}`);
  lines.push('');

  if (timeSlots.length > 0) {
    lines.push('Time Slots:');
    lines.push('  From        To          Duration    Feature');
    lines.push('  ' + '-'.repeat(68));
    for (const slot of timeSlots) {
      const dur = fmtDuration(slot.finishedAt.getTime() - slot.startedAt.getTime());
      const resultTag = slot.result === 'completed' ? '' : ` [${slot.result.toUpperCase()}]`;
      lines.push(
        `  ${fmtTime(slot.startedAt).padEnd(12)}${fmtTime(slot.finishedAt).padEnd(12)}${dur.padEnd(12)}${slot.featureId} ${slot.featureTitle}${resultTag}`
      );
    }
  } else {
    lines.push('Time Slots: (none - no features processed this run)');
  }

  lines.push('');
  lines.push('Feature Status Summary:');
  lines.push('');
  for (const feature of features) {
    const state = stateManager.getFeatureState(feature.id);
    const status = state?.status || 'unknown';
    const icon =
      status === 'completed'
        ? '[OK]'
        : status === 'failed' || status === 'skipped'
          ? '[FAIL]'
          : status === 'in_progress'
            ? '[WIP]'
            : '[--]';
    lines.push(`${icon} ${feature.id} ${feature.title} (${status})`);
  }
  return lines.join('\n');
}

// Run
main().catch((err) => {
  console.error('[Orchestrator] Fatal error:', err);
  process.exit(1);
});
