import { exec } from 'child_process';
import { promisify } from 'util';
import fs from 'fs/promises';
import path from 'path';
import { createRequire } from 'module';
// Use root package.json as base so require resolves from project root
const require = createRequire(path.resolve(process.cwd(), 'package.json'));
const puppeteer = require('puppeteer-core');
const ffmpegPath = require('ffmpeg-static');

const execP = promisify(exec);

async function main(){
  const cwd = path.resolve(process.cwd(), 'website');
  const outDir = path.join(cwd, 'tmp_demo_frames');
  await fs.rm(outDir, { recursive: true, force: true });
  await fs.mkdir(outDir, { recursive: true });
  // When true, keep the captured frames after assembling the video for inspection
  const KEEP_FRAMES = true;

  // Load the dashboard page (local file) so the captured video shows the real Trippie UI
  const dashboardPath = path.join(path.resolve(process.cwd()), 'dashboard', 'index.html');
  const url = 'file:///' + dashboardPath.replace(/\\/g, '/');

  console.log('Launching browser (using system Chrome if available)...');
  const chromePath = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
  const launchOpts = { args: ['--no-sandbox','--disable-setuid-sandbox'], headless: true };
  // Prefer system Chrome if present to avoid downloading Chromium
  try { launchOpts.executablePath = chromePath; } catch {}
  const browser = await puppeteer.launch(launchOpts);
  const page = await browser.newPage();
  // capture at high resolution
  const CAP_WIDTH = 1920;
  const CAP_HEIGHT = 1080;
  await page.setViewport({ width: CAP_WIDTH, height: CAP_HEIGHT, deviceScaleFactor: 1 });
  console.log('Loading SVG:', url);
  await page.goto(url, { waitUntil: 'networkidle0' });
  await new Promise((r) => setTimeout(r, 800));

  // Perform a sequence of interactions: open first project, then navigate Setup, Settings, TaskQueue (best-effort)
  async function safeWait(ms){ try { await page.waitForTimeout(ms); } catch (e) { await page.evaluate((t)=>new Promise(r=>setTimeout(r,t)), ms); } }

  async function tryClickSelectors(selectors, desc) {
    for (const sel of selectors) {
      try {
        const el = await page.$(sel);
        if (el) {
          try { await el.evaluate(n => n.scrollIntoView()); } catch(e) {}
          try { await el.hover(); } catch(e) {}
          await safeWait(200);
          try { await el.click(); } catch(e) { try { await el.evaluate(n=>n.click()); } catch(e){} }
          console.log('Clicked', sel, 'for', desc);
          await safeWait(800);
          return true;
        }
      } catch (e) {
        // ignore
      }
    }
    // try XPath by text content
    const xpaths = selectors.map(s => `//a[contains(translate(normalize-space(.),'ABCDEFGHIJKLMNOPQRSTUVWXYZ','abcdefghijklmnopqrstuvwxyz'),'${s.toLowerCase()}') or contains(translate(normalize-space(.),'ABCDEFGHIJKLMNOPQRSTUVWXYZ','abcdefghijklmnopqrstuvwxyz'),"${s.toLowerCase()}")]`);
    for (const xp of xpaths) {
      try {
        const els = await page.$x(xp);
        if (els && els.length) {
          try { await els[0].click(); } catch(e){ try{ await els[0].evaluate(n=>n.click()); }catch(e){} }
          console.log('Clicked xpath', xp, 'for', desc);
          await safeWait(800);
          return true;
        }
      } catch (e) {}
    }
    return false;
  }

  // Open first project card (common selectors)
  await tryClickSelectors(['.project-card','.trippie-card','.project-list .project-card','article.project','[data-project]','a.project-link'], 'open project');
  await safeWait(600);

  // Navigate Setup / Settings / Task Queue tabs (common labels/selectors)
  await tryClickSelectors(['Setup','setup','Settings','settings','Task Queue','taskqueue','Tasks','task-queue','.trippie-tab','nav a'], 'nav tab');

  const fps = 30;
  const seconds = 30; // final desired duration in seconds
  const frames = Math.max(180, fps * seconds);
  console.log(`Capturing ${frames} frames at ${fps} fps into ${outDir}...`);
  // compute maximum scroll so we can create a smooth scroll through the page
  const maxScroll = await page.evaluate(() => Math.max(0, document.body.scrollHeight - window.innerHeight));

  // We'll split the capture into segments and perform clicks between segments so the video shows interaction
  const segments = 5;
  const perSegment = Math.floor(frames / segments);
  let idx = 0;

  for (let s = 0; s < segments; s++){
    // during each segment, slowly scroll to create motion
    for (let j = 0; j < perSegment; j++){
      const i = idx++;
      const filename = path.join(outDir, `frame_${String(i).padStart(4,'0')}.png`);
      const t = i / (frames - 1);
      const scrollY = Math.round(t * maxScroll);
      await page.evaluate((y) => window.scrollTo({ top: y, left: 0, behavior: 'instant' }), scrollY);
      await page.screenshot({ path: filename, clip: { x: 0, y: 0, width: CAP_WIDTH, height: CAP_HEIGHT } }).catch(async () => {
        try { await page.screenshot({ path: filename, fullPage: false }); } catch(e){ await page.screenshot({ path: filename }); }
      });
      await new Promise((r) => setTimeout(r, 1000 / fps));
      if (i % 60 === 0) console.log(`Captured ${i}/${frames}`);
    }

    // After each segment, perform an interaction (best-effort)
    if (s === 0) {
      await tryClickSelectors(['.project-card','.trippie-card','.project-list .project-card','article.project','[data-project]','a.project-link'], 'open project');
    } else if (s === 1) {
      await tryClickSelectors(['Setup','setup','Setup tab','.setup-tab','#setup'], 'open setup');
    } else if (s === 2) {
      await tryClickSelectors(['Settings','settings','#settings','.settings-tab'], 'open settings');
    } else if (s === 3) {
      await tryClickSelectors(['Task Queue','taskqueue','Tasks','task-queue','.task-queue','.taskQueue'], 'open task queue');
    } else {
      // final segment: pause to show summary
      await safeWait(800);
    }
  }

  // capture any remaining frames if frames not divisible by segments
  while (idx < frames){
    const i = idx++;
    const filename = path.join(outDir, `frame_${String(i).padStart(4,'0')}.png`);
    const t = i / (frames - 1);
    const scrollY = Math.round(t * maxScroll);
    await page.evaluate((y) => window.scrollTo({ top: y, left: 0, behavior: 'instant' }), scrollY);
    await page.screenshot({ path: filename, clip: { x: 0, y: 0, width: CAP_WIDTH, height: CAP_HEIGHT } }).catch(async () => {
      try { await page.screenshot({ path: filename, fullPage: false }); } catch(e){ await page.screenshot({ path: filename }); }
    });
    await new Promise((r) => setTimeout(r, 1000 / fps));
  }

  await browser.close();

  const outMp4 = path.join(cwd, 'assets', 'demo.mp4');
  // assemble frames and speed up video by 2x (setpts=0.5*PTS)
  const ffmpegCmd = `"${ffmpegPath}" -y -framerate ${fps} -i "${path.join(outDir,'frame_%04d.png')}" -c:v libx264 -pix_fmt yuv420p -crf 18 -filter:v "setpts=0.5*PTS" "${outMp4}"`;
  console.log('Running ffmpeg to assemble mp4...');
  console.log(ffmpegCmd);
  try{
    const { stdout, stderr } = await execP(ffmpegCmd, { maxBuffer: 1024 * 1024 * 50 });
    console.log(stdout);
    console.error(stderr);
  } catch (err) {
    console.error('ffmpeg failed:', err);
    throw err;
  }

  // cleanup (skip removing frames if KEEP_FRAMES is true so we can inspect them)
  try{
    if (!KEEP_FRAMES) {
      await fs.rm(outDir, { recursive: true, force: true });
    } else {
      console.log('Keeping frames in', outDir);
    }
  } catch(e){}

  console.log('MP4 generated at', outMp4);
}

main().catch((e)=>{ console.error(e); process.exit(1); });
