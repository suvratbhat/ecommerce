// Reset a failed feature back to pending status
// Usage: node reset-failed-feature.js 2.1

const fs = require('fs');
const path = require('path');

const featureId = process.argv[2];
if (!featureId) {
  console.error('Usage: node reset-failed-feature.js <featureId>');
  console.error('Example: node reset-failed-feature.js 2.1');
  process.exit(1);
}

const statePath = path.join(__dirname, '..', 'agent-state.json');

if (!fs.existsSync(statePath)) {
  console.error('Error: agent-state.json not found at:', statePath);
  process.exit(1);
}

// Read state
const state = JSON.parse(fs.readFileSync(statePath, 'utf-8'));

// Find feature
const feature = state.features.find(f => f.featureId === featureId);

if (!feature) {
  console.error(`Error: Feature ${featureId} not found in agent state`);
  process.exit(1);
}

console.log(`\nFound feature ${featureId}:`);
console.log(`  Current status: ${feature.status}`);
console.log(`  Attempts: ${feature.attempts}`);
console.log(`  Errors: ${feature.errorLog?.join(', ') || 'none'}`);

if (feature.status !== 'failed') {
  console.log(`\n⚠️  Feature is not in 'failed' status. Current status: ${feature.status}`);
  console.log('   Only failed features can be reset.');
  process.exit(1);
}

// Reset to pending
feature.status = 'pending';
// Keep attempts and error log for reference, but clear completedAt and commitHash
feature.completedAt = null;
feature.commitHash = null;
// Note: attempts is NOT reset so it will continue from where it left off

// Write back
fs.writeFileSync(statePath, JSON.stringify(state, null, 2));

console.log(`\n✅ Feature ${featureId} reset to 'pending' status`);
console.log(`   Attempts kept at ${feature.attempts} (max 3 usually)`);
console.log(`   Error log preserved for reference`);
console.log(`\n🚀 Next time Trippie runs, it will retry this feature!`);
console.log(`   Since it's Priority 1 (Critical), it will be picked up first.\n`);
