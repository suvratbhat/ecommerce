import fs from 'fs';
import type { FeedbackEntry, FeedbackData } from './types.js';

export class FeedbackManager {
  private feedbackPath: string;
  private data: FeedbackData;

  constructor(feedbackPath: string) {
    this.feedbackPath = feedbackPath;
    this.data = this.load();
  }

  private load(): FeedbackData {
    if (fs.existsSync(this.feedbackPath)) {
      try {
        return JSON.parse(fs.readFileSync(this.feedbackPath, 'utf-8'));
      } catch {
        console.error('[FeedbackManager] Corrupt feedback file, starting fresh');
      }
    }
    return { version: 1, entries: [], lastSessionAt: null };
  }

  private save(): void {
    const tmp = this.feedbackPath + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2), 'utf-8');
    fs.renameSync(tmp, this.feedbackPath);
  }

  private getNextId(): string {
    let maxNum = 0;
    for (const entry of this.data.entries) {
      const match = entry.id.match(/^fb-(\d+)$/);
      if (match) {
        maxNum = Math.max(maxNum, parseInt(match[1], 10));
      }
    }
    return `fb-${String(maxNum + 1).padStart(3, '0')}`;
  }

  addFeedback(
    text: string,
    category: FeedbackEntry['category'] = 'general',
    featureId?: string | null
  ): FeedbackEntry {
    const entry: FeedbackEntry = {
      id: this.getNextId(),
      timestamp: new Date().toISOString(),
      category,
      featureId: featureId || null,
      text: text.trim(),
    };
    this.data.entries.push(entry);
    this.save();
    return entry;
  }

  getRecentFeedback(count = 10): FeedbackEntry[] {
    return this.data.entries.slice(-count);
  }

  getAllEntries(): FeedbackEntry[] {
    return [...this.data.entries];
  }

  getFeedbackForFeature(featureId: string): FeedbackEntry[] {
    return this.data.entries.filter((e) => e.featureId === featureId);
  }

  getLastSessionAt(): string | null {
    return this.data.lastSessionAt;
  }

  markSessionComplete(): void {
    this.data.lastSessionAt = new Date().toISOString();
    this.save();
  }

  /**
   * Build a feedback section for injection into prompts.
   * Prioritizes feature-specific feedback, then recent general feedback.
   * Target: ~500 chars.
   */
  buildFeedbackSection(featureId?: string): string | null {
    if (this.data.entries.length === 0) return null;

    const lines: string[] = [];

    // Feature-specific feedback first
    if (featureId) {
      const specific = this.getFeedbackForFeature(featureId);
      for (const entry of specific.slice(-3)) {
        const date = new Date(entry.timestamp).toLocaleDateString('en-US', {
          month: 'short',
          day: 'numeric',
        });
        lines.push(`- (${date}, re: ${featureId}) "${entry.text}"`);
      }
    }

    // Fill remaining slots with recent general feedback
    const remaining = 5 - lines.length;
    const recent = this.data.entries
      .filter((e) => !featureId || e.featureId !== featureId)
      .slice(-remaining);

    for (const entry of recent) {
      const date = new Date(entry.timestamp).toLocaleDateString('en-US', {
        month: 'short',
        day: 'numeric',
      });
      const ref = entry.featureId ? `, re: ${entry.featureId}` : '';
      lines.push(`- (${date}${ref}) "${entry.text}"`);
    }

    if (lines.length === 0) return null;

    return 'Your manager previously noted:\n' + lines.join('\n');
  }
}
