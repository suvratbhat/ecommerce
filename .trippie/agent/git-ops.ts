import { execSync } from 'child_process';
import type { AgentConfig } from './types.js';

const git = (cmd: string, cwd: string): string => {
  return execSync(cmd, { cwd, encoding: 'utf-8', timeout: 30_000 }).trim();
};

/**
 * Create a new branch for today's agent run.
 * Format: agent/YYYY-MM-DD
 * If the branch already exists (resumed run), just check it out.
 */
export function createDailyBranch(config: AgentConfig): string {
  const cwd = config.projectRoot;
  const date = new Date().toISOString().split('T')[0]; // YYYY-MM-DD
  const branchName = `agent/${date}`;

  try {
    // Make sure we start from latest main
    const baseBranch = config.git.branch; // "main"
    try {
      git(`git fetch origin ${baseBranch}`, cwd);
    } catch {
      console.warn('[Git] Fetch failed, using local state');
    }

    // Check if branch already exists (resumed run)
    const currentBranch = git('git branch --show-current', cwd);
    if (currentBranch === branchName) {
      console.log(`[Git] Already on branch ${branchName}`);
      return branchName;
    }

    // Check if branch exists locally
    try {
      git(`git rev-parse --verify ${branchName}`, cwd);
      // Branch exists, check it out
      git(`git checkout ${branchName}`, cwd);
      console.log(`[Git] Checked out existing branch ${branchName}`);
    } catch {
      // Branch doesn't exist, create from main
      git(`git checkout ${baseBranch}`, cwd);
      try {
        git(`git pull origin ${baseBranch} --rebase`, cwd);
      } catch {
        console.warn('[Git] Pull failed, branching from local state');
      }
      git(`git checkout -b ${branchName}`, cwd);
      console.log(`[Git] Created new branch ${branchName}`);
    }

    return branchName;
  } catch (err) {
    console.error('[Git] Branch creation failed:', (err as Error).message);
    // Return the branch name anyway so commits don't break
    return branchName;
  }
}

/**
 * Commit all changes for a completed feature on the current branch.
 * Never commits to main directly.
 */
export function gitCommitFeature(
  featureId: string,
  featureTitle: string,
  config: AgentConfig
): string {
  const cwd = config.projectRoot;

  try {
    // Safety check: refuse to commit on main/master
    const currentBranch = git('git branch --show-current', cwd);
    if (currentBranch === 'main' || currentBranch === 'master') {
      console.error(`[Git] REFUSED to commit on ${currentBranch}. Must be on an agent/* branch.`);
      return 'refused-main';
    }

    // Stage all changes
    git('git add -A', cwd);

    // Check if there are staged changes
    const status = git('git status --porcelain', cwd);
    if (!status) {
      console.log('[Git] No changes to commit');
      return 'no-changes';
    }

    // Show what's being committed
    const changedFiles = status.split('\n').filter(Boolean);
    console.log(`[Git] Staging ${changedFiles.length} file(s):`);
    for (const line of changedFiles.slice(0, 15)) {
      console.log(`[Git]   ${line}`);
    }
    if (changedFiles.length > 15) {
      console.log(`[Git]   ... and ${changedFiles.length - 15} more`);
    }

    // Commit with descriptive message
    const title = `feat(${featureId}): ${featureTitle}`;
    const body = `Implemented by Trippie\nFeature ${featureId} from 6-months-roadmap.md`;
    const message = `${title}\n\n${body}`;

    console.log(`[Git] Committing: ${title}`);
    git(`git commit --no-verify -m "${message.replace(/"/g, '\\"')}"`, cwd);

    const hash = git('git rev-parse --short HEAD', cwd);
    console.log(`[Git] Committed: ${hash}`);

    // Push the feature branch to remote
    if (config.git.autoPush) {
      try {
        git(`git push -u origin ${currentBranch}`, cwd);
        console.log(`[Git] Pushed branch ${currentBranch} to origin`);
      } catch (pushErr) {
        console.error('[Git] Push failed:', (pushErr as Error).message?.substring(0, 200));
      }
    }

    return hash;
  } catch (err) {
    console.error('[Git] Commit failed:', (err as Error).message);
    return 'commit-failed';
  }
}

/**
 * Create a Pull Request from the current agent branch to main.
 * Uses GitHub CLI (gh). Returns the PR URL or empty string on failure.
 */
export function createPullRequest(
  config: AgentConfig,
  completedFeatures: string[],
  failedFeatures: string[]
): string {
  const cwd = config.projectRoot;

  try {
    const currentBranch = git('git branch --show-current', cwd);
    if (
      currentBranch === 'main' ||
      currentBranch === 'master' ||
      !currentBranch.startsWith('agent/')
    ) {
      console.log('[Git] Not on an agent branch, skipping PR creation');
      return '';
    }

    // Check if there are any commits ahead of main
    try {
      const ahead = git(`git rev-list --count origin/${config.git.branch}..${currentBranch}`, cwd);
      if (ahead === '0') {
        console.log('[Git] No commits ahead of main, skipping PR');
        return '';
      }
    } catch {
      // If comparison fails, try creating PR anyway
    }

    // Check gh is available before attempting
    try {
      execSync('gh --version', { encoding: 'utf-8', timeout: 5_000 });
    } catch {
      console.log('[Git] GitHub CLI (gh) not found — skipping PR creation.');
      console.log('[Git]   Install: winget install GitHub.cli  |  https://cli.github.com');
      return '';
    }

    // Make sure branch is pushed
    try {
      git(`git push -u origin ${currentBranch}`, cwd);
    } catch {
      console.warn('[Git] Push before PR failed');
    }

    // Build PR title and body
    const date = new Date().toLocaleDateString('en-US', {
      year: 'numeric',
      month: 'short',
      day: 'numeric',
    });
    const title = `Agent: ${completedFeatures.length} feature(s) implemented - ${date}`;

    const completedList =
      completedFeatures.length > 0
        ? completedFeatures.map((f) => `- [x] ${f}`).join('\n')
        : '- (none this run)';

    const failedList =
      failedFeatures.length > 0 ? failedFeatures.map((f) => `- [ ] ${f}`).join('\n') : '- (none)';

    const body = `## Summary
Automated implementation by Trippie.

### Completed Features
${completedList}

### Failed Features (need manual review)
${failedList}

## Test Plan
- [ ] Review generated code for correctness
- [ ] Verify all tests pass: \`npm test\`
- [ ] Check build succeeds: \`npm run build\`
- [ ] Manual smoke test of new features

---
Generated by Trippie on ${date}`;

    // Create PR using GitHub CLI
    const prOutput = git(
      `gh pr create --base ${config.git.branch} --head ${currentBranch} --title "${title.replace(/"/g, '\\"')}" --body "${body.replace(/"/g, '\\"')}"`,
      cwd
    );

    // gh pr create returns the PR URL
    const prUrl = prOutput.trim();
    console.log(`[Git] PR created: ${prUrl}`);
    return prUrl;
  } catch (err) {
    const msg = (err as Error).message || '';
    // If PR already exists, that's fine
    if (msg.includes('already exists')) {
      console.log('[Git] PR already exists for this branch');
      // Try to get the existing PR URL
      try {
        const existing = git(
          `gh pr view ${git('git branch --show-current', cwd)} --json url --jq .url`,
          cwd
        );
        return existing.trim();
      } catch {
        return 'pr-exists';
      }
    }
    console.error('[Git] PR creation failed:', msg.substring(0, 300));
    return '';
  }
}

/**
 * Switch back to main branch at the end of a run.
 * Leaves the agent branch intact for the PR.
 */
export function switchToMain(config: AgentConfig): void {
  try {
    git(`git checkout ${config.git.branch}`, config.projectRoot);
    console.log(`[Git] Switched back to ${config.git.branch}`);
  } catch {
    console.warn('[Git] Could not switch back to main');
  }
}
