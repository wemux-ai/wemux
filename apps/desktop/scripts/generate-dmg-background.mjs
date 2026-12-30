#!/usr/bin/env node
// [INPUT]: Desktop icon, Inter/CJK system fonts, and Playwright Chromium.
// [OUTPUT]: Retina-ready DMG background PNGs at 660x420 and 1320x840.
// [POS]: Deterministic generator for the dark minimalist macOS installer artwork.
// [PROTOCOL]: Update this header when the background artwork contract changes, then check apps/desktop/AGENTS.md.

import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const require = createRequire(import.meta.url)
const { DMG_WINDOW } = require('../dmg-layout.cjs')

const desktopRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const repoRoot = path.resolve(desktopRoot, '../..')
const iconPath = path.join(desktopRoot, 'assets/icons/icon.png')
const outputPath = path.join(desktopRoot, 'assets/dmg-background.png')
const retinaOutputPath = path.join(desktopRoot, 'assets/dmg-background@2x.png')

const readPngSize = (filePath) => {
  const buffer = readFileSync(filePath)
  if (buffer.toString('ascii', 1, 4) !== 'PNG') {
    throw new Error(`${filePath} is not a PNG`)
  }
  return {
    width: buffer.readUInt32BE(16),
    height: buffer.readUInt32BE(20),
  }
}

const loadPlaywright = async () => {
  try {
    return await import('playwright-core')
  } catch {
    const fallback = path.join(repoRoot, 'node_modules/playwright-core/index.js')
    if (!existsSync(fallback)) {
      throw new Error('playwright-core is required to generate the DMG background PNGs')
    }
    return import(pathToFileURL(fallback).href)
  }
}

const resolveChromePath = () => {
  const candidates = [
    process.env.CHROME_PATH,
    '/opt/google/chrome/chrome',
    '/usr/bin/google-chrome-stable',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
  ].filter(Boolean)
  return candidates.find((candidate) => existsSync(candidate))
}

const buildHtml = () => `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>Wemux DMG</title>
  <style>
    html, body {
      margin: 0;
      width: ${DMG_WINDOW.width}px;
      height: ${DMG_WINDOW.height}px;
      overflow: hidden;
      background: #09090b;
    }
    .stage {
      position: relative;
      width: ${DMG_WINDOW.width}px;
      height: ${DMG_WINDOW.height}px;
      background:
        radial-gradient(ellipse 78% 62% at 50% 34%, rgba(255,255,255,0.055) 0%, rgba(17,17,19,0.0) 58%),
        radial-gradient(ellipse 120% 90% at 50% 120%, rgba(0,0,0,0.55) 0%, rgba(9,9,11,0) 52%),
        linear-gradient(180deg, #111113 0%, #09090b 46%, #09090b 100%);
      color: #f4f4f5;
      font-family: Inter, "WenQuanYi Micro Hei", "Noto Sans", sans-serif;
    }
    .brand {
      position: absolute;
      top: 36px;
      left: 0;
      right: 0;
      display: flex;
      flex-direction: column;
      align-items: center;
      gap: 10px;
    }
    .brand img {
      width: 28px;
      height: 28px;
      border-radius: 8px;
      box-shadow: 0 0 0 1px rgba(255,255,255,0.08);
    }
    .wordmark {
      font-size: 20px;
      font-weight: 560;
      letter-spacing: 0.28em;
      text-indent: 0.28em;
      color: #fafafa;
    }
    .tagline {
      margin-top: -2px;
      font-size: 11px;
      letter-spacing: 0.16em;
      text-transform: uppercase;
      color: #71717a;
    }
    .pad {
      position: absolute;
      width: 132px;
      height: 132px;
      border-radius: 32px;
      transform: translate(-50%, -50%);
      background: radial-gradient(circle at 50% 42%, rgba(255,255,255,0.045), rgba(255,255,255,0.0) 68%);
      box-shadow: inset 0 0 0 1px rgba(255,255,255,0.035);
    }
    .arrow {
      position: absolute;
      left: 292px;
      top: 214px;
      width: 76px;
      height: 12px;
    }
    .hint {
      position: absolute;
      left: 0;
      right: 0;
      top: 338px;
      text-align: center;
    }
    .hint-en {
      font-size: 13px;
      letter-spacing: 0.01em;
      color: #d4d4d8;
    }
    .hint-zh {
      margin-top: 6px;
      font-size: 12px;
      color: #71717a;
    }
  </style>
</head>
<body>
  <div class="stage">
    <div class="brand">
      <img src="${pathToFileURL(iconPath).href}" alt="" />
      <div class="wordmark">Wemux</div>
      <div class="tagline">Drag to install</div>
    </div>
    <div class="pad" style="left: 185px; top: 220px;"></div>
    <div class="pad" style="left: 475px; top: 220px;"></div>
    <svg class="arrow" viewBox="0 0 76 12" fill="none" aria-hidden="true">
      <path d="M1 6h62" stroke="rgba(244,244,245,0.55)" stroke-width="1.4" stroke-linecap="round"/>
      <path d="M58 1.6 70.2 6 58 10.4" stroke="rgba(244,244,245,0.78)" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/>
    </svg>
    <div class="hint">
      <div class="hint-en">Drag Wemux to Applications</div>
      <div class="hint-zh">将 Wemux 拖到「应用程序」</div>
    </div>
  </div>
</body>
</html>
`

const capture = async (page, htmlPath, output, scale) => {
  await page.setViewportSize({ width: DMG_WINDOW.width, height: DMG_WINDOW.height })
  await page.goto(pathToFileURL(htmlPath).href, { waitUntil: 'load' })
  await page.screenshot({
    path: output,
    type: 'png',
    clip: { x: 0, y: 0, width: DMG_WINDOW.width, height: DMG_WINDOW.height },
    scale: scale === 2 ? 'device' : 'css',
  })
}

const generate = async () => {
  if (!existsSync(iconPath)) throw new Error(`missing desktop icon at ${iconPath}`)
  mkdirSync(path.dirname(outputPath), { recursive: true })
  const { chromium } = await loadPlaywright()
  const workDir = mkdtempSync(path.join(tmpdir(), 'wemux-dmg-background-'))
  const chromePath = resolveChromePath()
  const browser = await chromium.launch({
    headless: true,
    executablePath: chromePath,
    args: ['--no-sandbox', '--disable-gpu', '--hide-scrollbars'],
  })
  try {
    const htmlPath = path.join(workDir, 'dmg-background.html')
    writeFileSync(htmlPath, buildHtml())
    const oneX = await browser.newPage({ deviceScaleFactor: 1 })
    await capture(oneX, htmlPath, outputPath, 1)
    await oneX.close()
    const twoX = await browser.newPage({ deviceScaleFactor: 2 })
    await capture(twoX, htmlPath, retinaOutputPath, 2)
    await twoX.close()
    const oneXSize = readPngSize(outputPath)
    const twoXSize = readPngSize(retinaOutputPath)
    if (oneXSize.width !== DMG_WINDOW.width || oneXSize.height !== DMG_WINDOW.height) {
      throw new Error(`1x background must be ${DMG_WINDOW.width}x${DMG_WINDOW.height}, got ${oneXSize.width}x${oneXSize.height}`)
    }
    if (twoXSize.width !== DMG_WINDOW.width * 2 || twoXSize.height !== DMG_WINDOW.height * 2) {
      throw new Error(`2x background must be ${DMG_WINDOW.width * 2}x${DMG_WINDOW.height * 2}, got ${twoXSize.width}x${twoXSize.height}`)
    }
    process.stdout.write(
      `[dmg-background] wrote ${outputPath} (${oneXSize.width}x${oneXSize.height}) and ${retinaOutputPath} (${twoXSize.width}x${twoXSize.height})\n`,
    )
  } finally {
    await browser.close()
    rmSync(workDir, { recursive: true, force: true })
  }
}

await generate()
