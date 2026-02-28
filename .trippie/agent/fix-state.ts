import { loadConfig } from './config.js';
import { parseRoadmap } from './roadmap-parser.js';
import { StateManager } from './state-manager.js';
import fs from 'fs';

const config = loadConfig();
const features = parseRoadmap(config.roadmapPath);
const stateManager = new StateManager(config.statePath);

stateManager.initializeFromRoadmap(features);

const completedFeatures = [
  { id: '1.1', commitHash: 'd81f99d' },
  { id: '1.2', commitHash: '7b10272' },
  { id: '1.3', commitHash: '4f0744b' },
  { id: '1.4', commitHash: '59a4df1' },
  { id: '2.1', commitHash: 'b57ce7e' },
  { id: '2.2', commitHash: 'e944493' },
  { id: '2.3', commitHash: 'd75b4ac' },
  { id: '3.1', commitHash: '7955018' },
  { id: '3.2', commitHash: 'b01295d' },
  { id: '3.3', commitHash: 'ddfc593' },
];

const state = JSON.parse(fs.readFileSync(config.statePath, 'utf-8'));

for (const completed of completedFeatures) {
  const feature = state.features.find((f: any) => f.featureId === completed.id);
  if (feature) {
    feature.status = 'completed';
    feature.commitHash = completed.commitHash;
    feature.completedAt = '2026-02-15T20:00:00.000Z';
    feature.attempts = 1;
    feature.errorLog = [];
  }
}

state.lastRunAt = '2026-02-21T13:12:52.604Z';
state.lastRunDate = '2026-02-21';
state.currentFeatureId = null;

fs.writeFileSync(config.statePath, JSON.stringify(state, null, 2));

console.log('✅ CORRECTED State:');
console.log(`   Total: ${state.features.length}`);
console.log(`   Completed: ${state.features.filter((f: any) => f.status === 'completed').length}`);
console.log(`   Pending: ${state.features.filter((f: any) => f.status === 'pending').length}`);
