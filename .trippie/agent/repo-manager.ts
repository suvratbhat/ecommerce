import { execSync } from 'child_process';
import fs from 'fs';
import path from 'path';

/**
 * Clones a remote repository or pulls the latest changes if already cloned.
 * Supports GitHub and Bitbucket via HTTPS or SSH URLs.
 *
 * @param repoUrl  - HTTPS or SSH URL (e.g. https://github.com/user/repo.git or git@github.com:user/repo.git)
 * @param localPath - Absolute local path to clone into
 * @param branch   - Branch to checkout (default: 'main')
 * @returns        - The local path (same as localPath)
 */
export function cloneOrPullRepo(repoUrl: string, localPath: string, branch = 'main'): string {
  const isAlreadyCloned = fs.existsSync(path.join(localPath, '.git'));

  if (isAlreadyCloned) {
    console.log(`[RepoManager] Pulling latest changes: ${repoUrl} → ${localPath}`);
    exec(`git -C "${localPath}" fetch origin`);
    exec(`git -C "${localPath}" checkout "${branch}"`);
    exec(`git -C "${localPath}" pull --ff-only origin "${branch}"`);
    console.log(`[RepoManager] Pull complete`);
  } else {
    console.log(`[RepoManager] Cloning: ${repoUrl} → ${localPath}`);
    fs.mkdirSync(localPath, { recursive: true });
    exec(`git clone --branch "${branch}" "${repoUrl}" "${localPath}"`);
    console.log(`[RepoManager] Clone complete`);
  }

  return localPath;
}

/**
 * Derives a default local clone path from a repo URL.
 * Repos are stored in a `repos/` directory next to the agent folder.
 *
 * Examples:
 *   https://github.com/acme/my-app.git  → <agentDir>/../repos/my-app
 *   git@bitbucket.org:acme/my-app.git   → <agentDir>/../repos/my-app
 */
export function deriveLocalPath(repoUrl: string, agentDir: string): string {
  const match = repoUrl.match(/[/:]([\w.-]+?)(?:\.git)?$/);
  const repoName = match ? match[1] : 'project';
  return path.resolve(agentDir, '..', 'repos', repoName);
}

/**
 * Returns a string describing the repo origin and current HEAD.
 * Returns null if not a git repo.
 */
export function getRepoInfo(
  localPath: string
): { origin: string; branch: string; commit: string } | null {
  if (!fs.existsSync(path.join(localPath, '.git'))) return null;
  try {
    const origin = exec(`git -C "${localPath}" remote get-url origin`).trim();
    const branch = exec(`git -C "${localPath}" rev-parse --abbrev-ref HEAD`).trim();
    const commit = exec(`git -C "${localPath}" rev-parse --short HEAD`).trim();
    return { origin, branch, commit };
  } catch {
    return null;
  }
}

// ─── Helper ───────────────────────────────────────────────────────────────────

function exec(cmd: string): string {
  try {
    return execSync(cmd, { encoding: 'utf-8', stdio: ['pipe', 'pipe', 'inherit'] });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new Error(`[RepoManager] Command failed: ${cmd}\n${msg}`);
  }
}
