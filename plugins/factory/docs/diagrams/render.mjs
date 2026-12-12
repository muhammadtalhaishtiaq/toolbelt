// Exports every *.excalidraw in this folder to an SVG with Excalidraw's own renderer.
// One-time setup in a scratch folder (not committed):
//   npm i @excalidraw/excalidraw@0.18 react@19 react-dom@19 esbuild
//   echo "import { exportToSvg } from '@excalidraw/excalidraw'; window.exportToSvg = exportToSvg" > entry.js
//   npx esbuild entry.js --bundle --format=iife --minify --outfile=bundle.js --define:process.env.NODE_ENV='"production"' --loader:.woff2=file --loader:.ttf=file
// Then: EXCALIDRAW_DIR=<that folder> node render.mjs
import { createRequire } from 'node:module'
import { readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const { chromium } = createRequire(import.meta.url)('playwright')
const here = dirname(fileURLToPath(import.meta.url))
const dir = process.env.EXCALIDRAW_DIR
if (!dir) { console.error('set EXCALIDRAW_DIR (see the comment at the top)'); process.exit(2) }

const browser = await chromium.launch({ args: ['--allow-file-access-from-files'] })
const page = await browser.newPage()
const errors = []
page.on('pageerror', e => errors.push(e.message))
const assets = pathToFileURL(join(dir, 'node_modules/@excalidraw/excalidraw/dist/prod/')).href
writeFileSync(join(dir, 'render.html'), `<html><body><script>window.EXCALIDRAW_ASSET_PATH = ${JSON.stringify(assets)}</script><script src="bundle.js"></script></body></html>`)
await page.goto(pathToFileURL(join(dir, 'render.html')).href)
await page.waitForFunction(() => typeof window.exportToSvg === 'function')
for (const f of readdirSync(here).filter(f => f.endsWith('.excalidraw'))) {
  const doc = JSON.parse(readFileSync(join(here, f), 'utf8'))
  const svg = await page.evaluate(async d => {
    const el = await window.exportToSvg({ elements: d.elements, appState: { ...d.appState, exportBackground: true, exportPadding: 24 }, files: d.files })
    return el.outerHTML
  }, doc)
  writeFileSync(join(here, f.replace('.excalidraw', '.svg')), svg)
  console.log(`${f} -> ${f.replace('.excalidraw', '.svg')} (${Math.round(svg.length / 1024)} KB)`)
}
if (errors.length) console.log('page errors:', errors)
await browser.close()
