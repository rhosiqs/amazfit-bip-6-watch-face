#!/usr/bin/env node
/*
 * Checks a built .zab before it goes to the Zepp store.
 *
 *   node tools/check-package.cjs dist/<file>.zab
 *
 * zeus converts every PNG for the watch's graphics chip, chosen by "chip.manufacturer" in
 * its device list. The Bip 6 is "ZPS": rows padded to 16 px, RGBA palette. With an unknown
 * chip name zeus silently falls back to another layout (unpadded rows, BGRA palette), and
 * the store review renders that as slanted stripes with wrong colors. This script decodes
 * each packed image as ZPS and compares it with its source in assets/bip6.
 * Needs `unzip` and Playwright's Chromium (to read the source PNGs).
 */
const { chromium } = require('playwright')
const { execFileSync } = require('child_process')
const fs = require('fs')
const os = require('os')
const path = require('path')

const ROOT = path.resolve(__dirname, '..')
const SRC = path.join(ROOT, 'assets/bip6')
const zab = process.argv[2]
if (!zab) { console.error('usage: node tools/check-package.cjs <file.zab>'); process.exit(2) }

const unzip = (file, dir) => execFileSync('unzip', ['-qo', file, '-d', dir])
const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]))

// Packed image: TGA header, 46-byte "SOMH" block (real width, layout flag), palette, rows
function decode(b) {
  if (b.toString('latin1', 18, 22) !== 'SOMH') return { error: 'not converted' }
  const w = b.readUInt16LE(22), stride = b.readUInt16LE(12), h = b.readUInt16LE(14)
  if (stride % 16 || stride < w) return { error: `rows are ${stride} px, not padded to 16 (wrong chip in the device list?)` }
  if (b[26] !== 1) return { error: 'not in the ZPS layout (wrong chip in the device list?)' }
  const out = Buffer.alloc(w * h * 4)
  let o = 18 + b[0]
  const pal = b[1] ? b.subarray(o, (o += 1024)) : null
  if (b.length < o + stride * h * (pal ? 1 : 2)) return { error: 'truncated' }
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const d = (y * w + x) * 4, i = y * stride + x
      if (pal) pal.copy(out, d, b[o + i] * 4, b[o + i] * 4 + 4)
      else {
        const v = b.readUInt16LE(o + i * 2)
        out[d] = ((v >> 11) * 255) / 31; out[d + 1] = (((v >> 5) & 63) * 255) / 63; out[d + 2] = ((v & 31) * 255) / 31; out[d + 3] = 255
      }
    }
  }
  return { w, h, px: out }
}

;(async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'zab-'))
  unzip(zab, tmp)
  const { zpks } = JSON.parse(fs.readFileSync(path.join(tmp, 'manifest.json'), 'utf8'))
  const browser = await chromium.launch()
  const page = await browser.newPage()
  const source = async (file) => {
    const r = await page.evaluate(async (b64) => {
      const im = await createImageBitmap(await (await fetch('data:image/png;base64,' + b64)).blob())
      const c = new OffscreenCanvas(im.width, im.height).getContext('2d')
      c.drawImage(im, 0, 0)
      return { w: im.width, h: im.height, px: Array.from(c.getImageData(0, 0, im.width, im.height).data) }
    }, fs.readFileSync(file).toString('base64'))
    return r
  }
  const problems = []
  let checked = 0, worst = 0
  for (const zpk of zpks) {
    const dir = path.join(tmp, zpk.md5)
    unzip(path.join(tmp, zpk.name), dir)
    unzip(path.join(dir, 'device.zip'), path.join(dir, 'device'))
    const packed = path.join(dir, 'device/assets')
    for (const file of walk(SRC).filter((f) => f.endsWith('.png'))) {
      const name = path.relative(SRC, file)
      if (!fs.existsSync(path.join(packed, name))) { problems.push(`${name}: missing`); continue }
      const got = decode(fs.readFileSync(path.join(packed, name)))
      checked++
      if (got.error) { problems.push(`${name}: ${got.error}`); continue }
      if (name === 'icon.png') continue // resized by zeus
      const want = await source(file)
      if (got.w !== want.w || got.h !== want.h) { problems.push(`${name}: size ${got.w}x${got.h}, source ${want.w}x${want.h}`); continue }
      // mean difference of what shows on black (hides quantization of invisible pixels)
      let sum = 0
      for (let i = 0; i < want.px.length; i += 4) {
        for (let k = 0; k < 3; k++) sum += Math.abs((got.px[i + k] * got.px[i + 3] - want.px[i + k] * want.px[i + 3]) / 255)
      }
      const diff = sum / (want.w * want.h * 3)
      worst = Math.max(worst, diff)
      // zeus's 256-color palette coarsens soft edges: thin red battery outlines reach about 6
      if (diff > 8) problems.push(`${name}: differs from the source (mean ${diff.toFixed(1)}/255)`)
    }
  }
  await browser.close()
  fs.rmSync(tmp, { recursive: true, force: true })
  problems.slice(0, 10).forEach((p) => console.log('FAIL', p))
  console.log(`${checked} images checked, ${problems.length} problems, largest mean difference ${worst.toFixed(2)}/255`)
  process.exit(problems.length ? 1 : 0)
})().catch((e) => { console.error(e); process.exit(1) })
