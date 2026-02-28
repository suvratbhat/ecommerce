// Quick API test script
// Run with: node test-api.js

const API_BASE = 'http://localhost:3001/api/trippie';

async function testAPI() {
  console.log('🧪 Testing Trippie API...\n');

  // Test 1: Health check
  console.log('1️⃣ Testing health endpoint...');
  try {
    const res = await fetch(`${API_BASE}/health`);
    const data = await res.json();
    console.log('✅ Health:', data);
  } catch (err) {
    console.error('❌ Health check failed:', err.message);
    console.error('   Make sure API server is running: npm run api');
    process.exit(1);
  }

  // Test 2: Get state
  console.log('\n2️⃣ Testing state endpoint...');
  try {
    const res = await fetch(`${API_BASE}/state`);
    const data = await res.json();
    console.log('✅ State:', {
      lastRunAt: data.lastRunAt,
      currentFeatureId: data.currentFeatureId,
      features: data.features?.length || 0,
    });
  } catch (err) {
    console.error('❌ State check failed:', err.message);
  }

  // Test 3: Get logs
  console.log('\n3️⃣ Testing logs endpoint...');
  try {
    const res = await fetch(`${API_BASE}/logs/latest`);
    const data = await res.json();
    console.log('✅ Logs:', {
      filename: data.filename || 'none',
      size: data.size || 0,
      lines: data.content ? data.content.split('\n').length : 0,
    });
  } catch (err) {
    console.error('❌ Logs check failed:', err.message);
  }

  // Test 4: Run agent (optional - comment out if you don't want to start it)
  console.log('\n4️⃣ Testing run endpoint (will start Trippie)...');
  console.log('   ⚠️  Skipping - uncomment in test-api.js to test');
  /*
  try {
    const res = await fetch(`${API_BASE}/run`, { method: 'POST' });
    const data = await res.json();
    console.log('✅ Run response:', data);
  } catch (err) {
    console.error('❌ Run failed:', err.message);
  }
  */

  console.log('\n✨ API tests complete!\n');
}

testAPI();
