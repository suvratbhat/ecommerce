/**
 * Generates sample email HTML previews you can open in a browser.
 * Run: npx tsx generate-preview.ts
 * Then open agent/logs/emails/preview-*.html in your browser.
 */
import { loadConfig } from './config.js';
import { EmailService } from './email-service.js';
import type { EmailPayload } from './types.js';

const config = loadConfig();
const emailService = new EmailService(config);

// Sample payloads for all email types
const payloads: EmailPayload[] = [
  // 1. Daily Summary
  {
    subject: 'Daily Summary - 8/25 features complete (2 this run)',
    featureId: 'N/A',
    featureTitle: `Daily Summary - ${new Date().toLocaleDateString()}`,
    status: 'daily_summary',
    codeSnippet: `Feature Status Summary:

[OK] 1.1 Smart Photo Selection & Ordering (completed)
[OK] 1.2 AI-Generated Video Captions & Narration Text (completed)
[OK] 1.3 Music-Aware Video Timing (completed)
[OK] 1.4 New Template: AI Highlights Reel (completed)
[OK] 2.1 Predictive Road Hazard Alerts (completed)
[OK] 2.2 Smart Route Optimization (completed)
[OK] 2.3 AI Road Condition Summary (completed)
[OK] 2.4 Community Report Photo Analysis (completed)
[--] 3.1 AI Expense Auto-Categorization (pending)
[--] 3.2 Smart Settlement Optimization (pending)
[--] 3.3 Custom Split Ratios (pending)
[--] 3.4 Trip Budget Tracker with AI Alerts (pending)
[--] 4.1 Persistent Live Mode with Supabase Realtime (pending)
[--] 4.2 Voice Expense Entry (pending)
[--] 4.3 Activity Feed & Notifications (pending)
[--] 4.4 In-App Trip Chat (pending)
[--] 5.1 AI Trip Planner / Destination Suggestions (pending)
[--] 5.2 Post-Trip AI Summary & Stats (pending)
[--] 5.3 Packing List Generator (pending)
[--] 5.4 Expense Insights Dashboard (pending)
[--] 6.1 AI Photo Enhancement for Videos (pending)
[--] 6.2 AI Chat Summary (pending)
[--] 6.3 Trip Templates & Discovery (pending)
[--] 6.4 Offline-First with Background Sync (pending)
[--] 6.5 Multi-Language Support (pending)`,
    testResults: null,
    errorDetails: null,
    overallProgress: { total: 25, completed: 8, failed: 0, pending: 17 },
  },

  // 2. Feature Completed
  {
    subject: 'COMPLETED: Feature 1.1 - Smart Photo Selection & Ordering',
    featureId: '1.1',
    featureTitle: 'Smart Photo Selection & Ordering',
    status: 'completed',
    codeSnippet: `import * as tf from '@tensorflow/tfjs';

interface PhotoScore {
  url: string;
  sharpness: number;
  brightness: number;
  colorDiversity: number;
  overallScore: number;
  sceneType: 'landscape' | 'food' | 'group' | 'landmark' | 'selfie';
}

/**
 * Analyze a batch of photos and return them scored and sorted
 * for optimal video narrative flow.
 */
export async function analyzeAndSortPhotos(
  photoUrls: string[]
): Promise<PhotoScore[]> {
  const scores: PhotoScore[] = [];

  for (const url of photoUrls) {
    const img = await loadImage(url);
    const tensor = tf.browser.fromPixels(img);

    const sharpness = calculateSharpness(tensor);
    const brightness = calculateBrightness(tensor);
    const colorDiversity = calculateColorDiversity(tensor);

    scores.push({
      url,
      sharpness,
      brightness,
      colorDiversity,
      overallScore: sharpness * 0.4 + brightness * 0.3 + colorDiversity * 0.3,
      sceneType: classifyScene(tensor),
    });

    tensor.dispose();
  }

  return orderForNarrative(scores);
}`,
    testResults: {
      total: 5,
      passed: 5,
      failed: 0,
      skipped: 0,
      duration: 1847,
      failedTests: [],
      output:
        '✓ analyzeAndSortPhotos returns scored photos\n✓ sharpness detection works for blurry images\n✓ scene classification identifies landscapes\n✓ narrative ordering places wide shots first\n✓ handles empty photo array gracefully',
    },
    errorDetails: null,
    overallProgress: { total: 25, completed: 1, failed: 0, pending: 24 },
  },

  // 3. Feature Failed
  {
    subject: 'FAILED: Feature 3.1 - AI Expense Auto-Categorization',
    featureId: '3.1',
    featureTitle: 'AI Expense Auto-Categorization',
    status: 'failed',
    codeSnippet: `import * as tf from '@tensorflow/tfjs';

export async function categorizeExpense(
  description: string
): Promise<string> {
  const model = await loadCategoryModel();
  const input = tokenize(description);
  const prediction = model.predict(input) as tf.Tensor;
  // ...
}`,
    testResults: {
      total: 4,
      passed: 2,
      failed: 2,
      skipped: 0,
      duration: 3210,
      failedTests: [
        'categorizeExpense > should classify "Uber to airport" as Transportation',
        'categorizeExpense > should handle empty description gracefully',
      ],
      output:
        '✓ categorizeExpense returns a valid category\n✓ loadCategoryModel loads without error\n✗ should classify "Uber to airport" as Transportation\n  Expected: "Transportation"\n  Received: "Activities"\n✗ should handle empty description gracefully\n  TypeError: Cannot read properties of undefined (reading \'predict\')',
    },
    errorDetails: `2 test(s) still failing after repair attempt.

Failed: categorizeExpense > should classify "Uber to airport" as Transportation
  Expected: "Transportation", Received: "Activities"
  The text classification model is not returning correct categories for transportation-related descriptions.

Failed: categorizeExpense > should handle empty description gracefully
  TypeError: Cannot read properties of undefined (reading 'predict')
  The model is not properly handling null/empty inputs - needs a guard clause before calling predict().`,
    overallProgress: { total: 25, completed: 8, failed: 1, pending: 16 },
  },
];

// Generate previews by calling send() which saves local copies
async function main() {
  console.log('Generating email previews...\n');

  for (const payload of payloads) {
    // We only want local saves, not actual sends - EmailService.send() does both.
    // So we call it but the direct transport will likely fail (no MX for localhost)
    // which is fine - the local copy is saved regardless.
    await emailService.send(payload);
  }

  console.log('\nDone! Open the HTML files in your browser:');
  console.log('  agent/logs/emails/');
}

main();
