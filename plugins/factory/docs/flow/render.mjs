// Renders flow.html into factory-cloud.gif and factory-local.gif.
// Needs Playwright (Chromium) and ffmpeg. Run from this folder:
//   node render.mjs   (or NODE_PATH=$(npm root -g) node render.mjs)
import { createRequire } from 'node:module'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { execFileSync } from 'node:child_process'

// createRequire honours NODE_PATH, so a global Playwright works too.
const { chromium } = createRequire(import.meta.url)('playwright')
const here = dirname(fileURLToPath(import.meta.url))
const FPS = 12
const WIDTH = 960

const browser = await chromium.launch()
const page = await browser.newPage({ viewport: { width: 1200, height: 675 }, deviceScaleFactor: 1 })

for (const mode of ['cloud', 'local']) {
  const url = pathToFileURL(join(here, 'flow.html')).href + `?mode=${mode}&capture=1`
  await page.goto(url)
  const total = await page.evaluate(() => window.factoryFlow.totalDuration())
  const frames = Math.ceil(total * FPS)
  const dir = mkdtempSync(join(tmpdir(), `flow-${mode}-`))
  for (let i = 0; i < frames; i++) {
    await page.evaluate(t => window.factoryFlow.render(t), i / FPS)
    await page.locator('#stage').screenshot({ path: join(dir, `f${String(i).padStart(4, '0')}.png`) })
  }
  const out = join(here, `factory-${mode}.gif`)
  const filter = `fps=${FPS},scale=${WIDTH}:-1:flags=lanczos,split[a][b];[a]palettegen=max_colors=96[p];[b][p]paletteuse=dither=none`
  execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-framerate', String(FPS), '-i', join(dir, 'f%04d.png'), '-vf', filter, '-loop', '0', out])
  rmSync(dir, { recursive: true, force: true })
  console.log(`${out}: ${frames} frames, ${total.toFixed(1)} s`)
}
await browser.close()
