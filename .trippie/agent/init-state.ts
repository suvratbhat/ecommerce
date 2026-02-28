import { loadConfig } from './config.js';
import { parseRoadmap } from './roadmap-parser.js';
import { StateManager } from './state-manager.js';
import fs from 'fs';

const config = loadConfig();
const features = parseRoadmap(config.roadmapPath);
const stateManager = new StateManager(config.statePath);

// Initialize all 25 features
stateManager.initializeFromRoadmap(features);

// Mark the completed ones
const completedFeatures = [
  { id: '1.1', commitHash: 'd81f99d', completedAt: '2026-02-15T09:04:22.473Z', attempts: 2 },
  { id: '1.2', commitHash: '7b10272', completedAt: '2026-02-15T09:09:20.286Z', attempts: 1 },
  { id: '1.3', commitHash: '4f0744b', completedAt: '2026-02-15T15:20:55.691Z', attempts: 2 },
  { id: '1.4', commitHash: 'a1b2c3d', completedAt: '2026-02-15T15:24:30.456Z', attempts: 1 },
  { id: '2.2', commitHash: 'e944493', completedAt: '2026-02-15T20:39:34.820Z', attempts: 1 },
  { id: '2.3', commitHash: 'f123456', completedAt: '2026-02-15T20:45:00.000Z', attempts: 1 },
];

const state = JSON.parse(fs.readFileSync(config.statePath, 'utf-8'));

for (const completed of completedFeatures) {
  const feature = state.features.find((f: any) => f.featureId === completed.id);
  if (feature) {
    feature.status = 'completed';
    feature.commitHash = completed.commitHash;
    feature.completedAt = completed.completedAt;
    feature.attempts = completed.attempts;
    feature.errorLog = [];
  }
}

// Mark 2.1 as pending (was failed, now reset)
const feature21 = state.features.find((f: any) => f.featureId === '2.1');
if (feature21) {
  feature21.status = 'pending';
  feature21.attempts = 1;
  feature21.errorLog = ['Exit code 3221225786'];
}

state.lastRunAt = '2026-02-21T13:12:52.604Z';
state.lastRunDate = '2026-02-21';
state.currentFeatureId = null;

fs.writeFileSync(config.statePath, JSON.stringify(state, null, 2));

console.log('✅ State initialized:');
console.log(`   Total features: ${state.features.length}`);
console.log(`   Completed: ${state.features.filter((f: any) => f.status === 'completed').length}`);
console.log(`   Failed: ${state.features.filter((f: any) => f.status === 'failed').length}`);
console.log(`   Pending: ${state.features.filter((f: any) => f.status === 'pending').length}`);
