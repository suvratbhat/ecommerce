# Troubleshooting: Run Now Button Not Working

## Symptoms
- Clicking "Run Now" shows no confirmation
- No logs appear in Console tab
- No visible feedback

---

## Step-by-Step Diagnosis

### Step 1: Is the API Server Running?

Open a terminal and run:
```bash
cd d:\tripster-project\agent
npm run api
```

**Expected output:**
```
🤖 Trippie API server running on http://localhost:3001
📊 Dashboard: http://localhost:5173/trippie
📝 State file: ...
```

**If you see an error:**
- Check if port 3001 is already in use
- Run `npm install` to ensure dependencies are installed
- Check `package.json` has the "api" script

---

### Step 2: Test the API Directly

With the API server running, open a **new terminal** and run:
```bash
cd d:\tripster-project\agent
node test-api.js
```

**Expected output:**
```
🧪 Testing Trippie API...

1️⃣ Testing health endpoint...
✅ Health: { status: 'ok', timestamp: '...', version: '1.0.0' }

2️⃣ Testing state endpoint...
✅ State: { lastRunAt: null, currentFeatureId: null, features: 0 }

3️⃣ Testing logs endpoint...
✅ Logs: { filename: 'none', size: 0, lines: 0 }

✨ API tests complete!
```

**If any test fails:**
- The API server is not responding correctly
- Check the API server terminal for errors
- Verify no firewall is blocking localhost:3001

---

### Step 3: Open Dashboard with Developer Console

1. Open browser to: **http://localhost:3001**
2. Press **F12** to open Developer Tools
3. Click on the **Console** tab (in dev tools, not in the dashboard)
4. Look for any red errors

**Common errors you might see:**

**Error: `Failed to fetch`**
- API server is not running
- Wrong port (should be 3001)
- CORS issue (shouldn't happen with our setup)

**Error: `ERR_CONNECTION_REFUSED`**
- API server is definitely not running
- Start it with `npm run api`

**Error: `404 Not Found`**
- Endpoint path is wrong
- Check API_BASE is `http://localhost:3001/api/trippie`

---

### Step 4: Click "Run Now" and Watch Console

1. In the browser Developer Console (F12), you should see:
   ```
   Starting Trippie... http://localhost:3001/api/trippie/run
   Response status: 200
   Trippie started: {success: true, message: '...', pid: 12345, logFile: 'run_...'}
   Fetching logs from: http://localhost:3001/api/trippie/logs/latest
   Logs response status: 200
   Logs data: {filename: 'run_...', size: 1234, lines: 45}
   Loaded 45 log lines
   ```

2. You should see an alert popup:
   ```
   ✅ Trippie started! (PID: 12345)

   Log file: run_2026-02-17T10-30-45-123Z.log

   Switch to Console tab to watch live logs.
   ```

3. Dashboard should automatically switch to "Console" tab

4. Console tab should show live logs

**If you don't see logs:**
- Wait 3-5 seconds (orchestrator startup time)
- Click "🔄 Refresh Logs" button manually
- Check if `agent/logs/` directory was created
- Check if log file exists: `ls agent/logs/`

---

### Step 5: Check Log File Directly

Open a terminal and run:
```bash
# List log files
ls d:\tripster-project\agent\logs

# View latest log
type d:\tripster-project\agent\logs\*.log | tail -n 50
```

**If no log files exist:**
- Check the API server terminal for errors when you clicked "Run Now"
- Verify `agent/logs/` directory exists
- Check file permissions

**If log file exists but dashboard shows no logs:**
- Browser console should show the fetch response
- Check for JavaScript errors in browser console
- Try hard refresh: Ctrl+Shift+R

---

## Quick Fixes

### Fix 1: Restart Everything
```bash
# Stop API server (Ctrl+C in its terminal)

# Clear any stuck processes
taskkill /F /IM node.exe /T

# Restart API server
cd d:\tripster-project\agent
npm run api

# Refresh browser: Ctrl+Shift+R
```

### Fix 2: Check Dependencies
```bash
cd d:\tripster-project\agent
npm install
```

### Fix 3: Verify Endpoints
Open browser to these URLs directly:

- http://localhost:3001/api/trippie/health
  - Should show: `{"status":"ok","timestamp":"...","version":"1.0.0"}`

- http://localhost:3001/api/trippie/state
  - Should show: `{"version":1,"lastRunAt":null,...}`

### Fix 4: Clear Browser Cache
1. Press F12
2. Right-click the refresh button
3. Select "Empty Cache and Hard Reload"

---

## Still Not Working?

### Enable Debug Mode

Add this to the top of `dashboard/index.html` after line 23:
```javascript
window.DEBUG = true;
console.log('DEBUG MODE ENABLED');
console.log('API_BASE:', API_BASE);
```

Then check browser console for all debug messages.

### Check Network Tab

1. Open Developer Tools (F12)
2. Click "Network" tab
3. Click "Run Now"
4. Look for the POST request to `/api/trippie/run`
5. Click on it to see:
   - Request headers
   - Response status
   - Response body

### Common Issues

**Alert() is Blocked**
- Some browsers block alert() popups
- Check browser settings
- Look for a blocked popup icon in address bar

**CORS Error**
- Our server has CORS enabled
- But if you opened the HTML file directly (file://) instead of via the server (http://localhost:3001), CORS will block it
- Always use: http://localhost:3001

**Wrong Port**
- Dashboard must be accessed via http://localhost:3001
- NOT http://localhost:5173 (that's the Tripster app)
- NOT file:/// (opening HTML directly)

---

## Expected Behavior (Reference)

### When You Click "Run Now"

1. **Immediate (< 1 second):**
   - Alert popup appears
   - Dashboard switches to Console tab
   - "Fetching logs..." message

2. **Within 3 seconds:**
   - First log lines appear:
     ```
     [2026-02-17T10:30:45.123Z] Trippie started (PID: 12345)
     ============================================================
       🚗  TRIPPIE  -  Autonomous Coding Agent
     ============================================================
     ```

3. **Within 10 seconds:**
   - More logs appear:
     ```
     [Trippie] Loading configuration...
     [Trippie] Parsing roadmap...
     [Trippie] Analyzing codebase architecture...
     ```

4. **Ongoing:**
   - Logs update every 3 seconds
   - Auto-scroll to bottom
   - Color-coded output

### If Orchestrator Fails to Start

You'll see in the log file:
```
[2026-02-17T10:30:45.123Z] Trippie started (PID: 12345)
============================================================
[2026-02-17T10:30:45.456Z] ERROR: spawn npx ENOENT
============================================================
[2026-02-17T10:30:45.789Z] Trippie exited with code 1 (signal: null)
```

This means `npx` is not installed. Fix:
```bash
npm install -g npx
# or ensure Node.js is in PATH
```

---

## Contact

If none of these fixes work, provide:
1. Output of `node test-api.js`
2. Browser console errors (screenshot)
3. API server terminal output
4. Contents of latest log file (if any)
