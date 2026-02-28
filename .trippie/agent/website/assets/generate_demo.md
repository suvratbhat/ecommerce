# Generating an MP4 demo from the animated SVGs

This repository contains animated SVGs that can be converted into a short MP4 video using `ffmpeg`.

Install `ffmpeg` (Windows: via choco or download ffmpeg.org builds).

Example commands (run from `d:\trippie\website`):

```powershell
# Convert animated SVG to MP4 (using librsvg for rendering or ImageMagick + ffmpeg). 
# Method A: using `rsvg-convert` to render frames then encode (recommended for fidelity):
rsvg-convert -w 900 -h 300 assets/animated-run.svg -o /tmp/animated-run.png
# For full animation you need to render frames; a simple approach is to use inkscape or headless browser to capture a short web-render.

# Method B: headless Chrome (puppeteer) script to record a few seconds of the SVG animation to a webm, then convert:
# 1) Start a tiny static server:
npx http-server -c-1 .
# 2) Use headless browser to record (example: use `record-svg-to-webm.js` script - not included). 

# Simple local approach (recommended):
# - Open the SVG in a browser, use screen capture to record 6-10 seconds, save as MP4.

# Convert webm to mp4 with ffmpeg:
ffmpeg -i demo.webm -c:v libx264 -crf 18 -preset fast -pix_fmt yuv420p assets/demo.mp4

```

If you want, I can generate a short webm/mp4 for you if you allow me to run external render tools or provide a renderer environment. Otherwise follow the simple screen-record approach for a polished MP4.
