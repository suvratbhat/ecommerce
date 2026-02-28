import fs from 'fs';
import type { RoadmapFeature } from './types.js';

/** Known feature dependencies derived from roadmap prose */
const DEPENDENCY_MAP: Record<string, string[]> = {
  '1.4': ['1.1'], // Highlights Reel uses photo scoring from 1.1
  '6.2': ['4.4'], // Chat Summary depends on Trip Chat
  '5.4': ['3.1'], // Expense Insights benefits from categorization
  '6.4': ['4.1'], // Offline sync builds on persistent live mode
};

export function parseRoadmap(roadmapPath: string): RoadmapFeature[] {
  const content = fs.readFileSync(roadmapPath, 'utf-8');
  const lines = content.split('\n');
  const features: RoadmapFeature[] = [];

  let currentMonth = 0;
  let currentFeature: Partial<RoadmapFeature> | null = null;
  let currentSection: string | null = null;
  let howItWorksLines: string[] = [];

  for (const rawLine of lines) {
    const line = rawLine.trim();

    // Detect month header: "Month N:" or "## Month N:"
    const monthMatch = line.match(/^(?:#{1,3}\s+)?Month\s+(\d+)[:\s]/i);
    if (monthMatch) {
      // Save previous feature before switching month
      if (currentFeature?.id) {
        currentFeature.howItWorks = [...howItWorksLines];
        features.push(currentFeature as RoadmapFeature);
        currentFeature = null;
      }
      currentMonth = parseInt(monthMatch[1]);
      currentSection = null;
      continue;
    }

    // Detect feature header: "N.N Title" or "### N.N Title"
    const featureMatch = line.match(
      /^(?:#{1,4}\s+)?(\d+\.\d+)\s+(.+)$/
    );
    if (featureMatch && currentMonth > 0) {
      // Save previous feature
      if (currentFeature?.id) {
        currentFeature.howItWorks = [...howItWorksLines];
        features.push(currentFeature as RoadmapFeature);
      }

      currentFeature = {
        id: featureMatch[1],
        month: currentMonth,
        title: featureMatch[2].replace(/\*+/g, '').trim(),
        description: '',
        aiApproach: '',
        howItWorks: [],
        files: { create: [], modify: [] },
        cost: '$0',
        impact: 'MEDIUM',
        dependencies: DEPENDENCY_MAP[featureMatch[1]] || [],
      };
      howItWorksLines = [];
      currentSection = null;
      continue;
    }

    if (!currentFeature) continue;

    // Detect subsection labels
    if (line.match(/^\*?\*?What:?\*?\*?:?\s*/i)) {
      currentSection = 'what';
      currentFeature.description = line
        .replace(/^\*?\*?What:?\*?\*?:?\s*/i, '')
        .trim();
    } else if (line.match(/^\*?\*?AI Approach:?\*?\*?:?\s*/i)) {
      currentSection = 'aiApproach';
      currentFeature.aiApproach = line
        .replace(/^\*?\*?AI Approach:?\*?\*?:?\s*/i, '')
        .trim();
    } else if (line.match(/^\*?\*?How it works:?\*?\*?:?\s*/i)) {
      currentSection = 'howItWorks';
      howItWorksLines = [];
    } else if (line.match(/^\*?\*?Files:?\*?\*?:?\s*/i)) {
      currentSection = 'files';
      const filesText = line
        .replace(/^\*?\*?Files:?\*?\*?:?\s*/i, '')
        .trim();
      if (filesText) parseFilesLine(filesText, currentFeature);
    } else if (line.match(/^\*?\*?Cost:?\*?\*?:?\s*/i)) {
      currentSection = 'cost';
      currentFeature.cost = line
        .replace(/^\*?\*?Cost:?\*?\*?:?\s*/i, '')
        .trim();
    } else if (line.match(/^\*?\*?Impact:?\*?\*?:?\s*/i)) {
      currentSection = 'impact';
      currentFeature.impact = line
        .replace(/^\*?\*?Impact:?\*?\*?:?\s*/i, '')
        .trim();
    } else if (currentSection === 'howItWorks' && line.length > 0) {
      // Collect bullet points (strip leading -, *, numbers)
      const cleaned = line.replace(/^[-*•]\s*/, '').replace(/^\d+\.\s*/, '');
      if (cleaned.length > 0) {
        howItWorksLines.push(cleaned);
      }
    } else if (currentSection === 'what' && line.length > 0 && !line.includes(':')) {
      // Multi-line description continuation
      currentFeature.description += ' ' + line;
    }
  }

  // Save last feature
  if (currentFeature?.id) {
    currentFeature.howItWorks = [...howItWorksLines];
    features.push(currentFeature as RoadmapFeature);
  }

  // Sort by id (1.1, 1.2, ..., 6.5)
  features.sort((a, b) => {
    const [aMonth, aNum] = a.id.split('.').map(Number);
    const [bMonth, bNum] = b.id.split('.').map(Number);
    return aMonth !== bMonth ? aMonth - bMonth : aNum - bNum;
  });

  return features;
}

function parseFilesLine(
  text: string,
  feature: Partial<RoadmapFeature>
): void {
  const parts = text.split(',').map((s) => s.trim());
  for (const part of parts) {
    const lowered = part.toLowerCase();
    if (lowered.startsWith('new ')) {
      feature.files!.create.push(part.replace(/^new\s+/i, '').trim());
    } else if (lowered.startsWith('update ')) {
      feature.files!.modify.push(part.replace(/^update\s+/i, '').trim());
    } else if (lowered.startsWith('rewrite ')) {
      feature.files!.modify.push(part.replace(/^rewrite\s+/i, '').trim());
    } else if (part.includes('/') || part.includes('.')) {
      // Looks like a file path - assume modify
      feature.files!.modify.push(part);
    }
  }
}
