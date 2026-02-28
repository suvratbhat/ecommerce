export class Scheduler {
  private executionStartHour: number;
  private executionEndHour: number;

  constructor(startHour = 0, endHour = 23) {
    this.executionStartHour = startHour;
    this.executionEndHour = endHour;
  }

  async sleepMs(ms: number): Promise<void> {
    const totalSec = Math.round(ms / 1000);
    const hrs = Math.floor(totalSec / 3600);
    const mins = Math.floor((totalSec % 3600) / 60);
    const secs = totalSec % 60;
    const label =
      hrs > 0
        ? `${hrs}h ${mins}m`
        : mins > 0
          ? `${mins}m ${secs}s`
          : `${secs}s`;
    console.log(`[Scheduler] Sleeping for ${label}...`);
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  /**
   * Handle a rate limit. If we have a reset time string from the API,
   * sleep until that exact time. Otherwise fall back to exponential backoff.
   *
   * @param retryCount - current retry attempt (0-based)
   * @param baseSleepMs - base sleep for exponential backoff fallback
   * @param resetTimeStr - parsed reset time like "12:30pm", "2:00 AM", or null
   */
  async handleRateLimit(
    retryCount: number,
    baseSleepMs: number,
    resetTimeStr: string | null
  ): Promise<void> {
    // Try to calculate exact sleep from the reset time
    if (resetTimeStr) {
      const sleepMs = this.calculateSleepUntil(resetTimeStr);
      if (sleepMs && sleepMs > 0) {
        const resetDate = new Date(Date.now() + sleepMs);
        const resumeTime = resetDate.toLocaleTimeString('en-US', {
          hour: 'numeric',
          minute: '2-digit',
          hour12: true,
        });
        console.log(
          `[Scheduler] Rate limited. Reset at ${resetTimeStr}. Sleeping until ${resumeTime} (${Math.round(sleepMs / 60000)}m)`
        );
        // Add 60s buffer after reset to avoid hitting the limit again immediately
        await this.sleepMs(sleepMs + 60_000);
        return;
      }
    }

    // Fallback: exponential backoff capped at 15 min
    const sleepTime = baseSleepMs * Math.pow(2, retryCount);
    const maxSleep = 15 * 60 * 1000;
    const actualSleep = Math.min(sleepTime, maxSleep);
    console.log(
      `[Scheduler] Rate limited (no reset time found). Backoff: ${Math.round(actualSleep / 1000)}s (retry ${retryCount + 1})`
    );
    await this.sleepMs(actualSleep);
  }

  /**
   * Parse a time string like "12:30pm" or "2:00 AM" and calculate
   * milliseconds from now until that time (today or tomorrow).
   */
  private calculateSleepUntil(timeStr: string): number | null {
    try {
      // Parse "HH:MM[am/pm]" format
      const match = timeStr.match(
        /^(\d{1,2}):(\d{2})\s*(am|pm|AM|PM)?$/
      );
      if (!match) return null;

      let hours = parseInt(match[1], 10);
      const minutes = parseInt(match[2], 10);
      const period = match[3]?.toLowerCase();

      // Convert 12-hour to 24-hour
      if (period === 'pm' && hours !== 12) hours += 12;
      if (period === 'am' && hours === 12) hours = 0;

      const now = new Date();
      const target = new Date();
      target.setHours(hours, minutes, 0, 0);

      // If target is in the past, it means reset is tomorrow
      let diff = target.getTime() - now.getTime();
      if (diff < 0) {
        target.setDate(target.getDate() + 1);
        diff = target.getTime() - now.getTime();
      }

      // Sanity check: don't sleep more than 24 hours
      if (diff > 24 * 60 * 60 * 1000) return null;

      return diff;
    } catch {
      return null;
    }
  }

  /** Check if we're within the allowed execution window */
  shouldContinueToday(): boolean {
    const hour = new Date().getHours();
    if (this.executionStartHour <= this.executionEndHour) {
      return hour >= this.executionStartHour && hour < this.executionEndHour;
    }
    return hour >= this.executionStartHour || hour < this.executionEndHour;
  }
}
