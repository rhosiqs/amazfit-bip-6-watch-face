#!/usr/bin/env node
/*
 * Offline check of the watch face without a watch or the Zepp simulator.
 * Runs watchface/index.js against a fake hmUI + sensors, emulates the system
 * widgets it uses (IMG_TIME, TEXT_IMG, IMG_LEVEL, IMG_WEEK, IMG_STATUS) with the
 * design's sample data, composes the frame from the real asset PNGs, and writes:
 *   docs/sim-main.png, docs/sim-aod.png    what the watch should draw
 *   docs/compare-main.png                  design | simulated | difference
 *   docs/tap-zones.png                     IMG_CLICK zones over the face
 * Prints the mean pixel difference against the design.
 *
 *   node tools/simulate.cjs
 */
const { chromium } = require('playwright')
const fs = require('fs')
const path = require('path')
const vm = require('vm')

const ROOT = path.resolve(__dirname, '..')
const ASSETS = path.join(ROOT, 'assets/bip6')
const DOCS = path.join(ROOT, 'docs')
fs.mkdirSync(DOCS, { recursive: true })

// ---------------------------------------------------------------- sample data (= design)
const SAMPLE = {
  year: 2026, month: 12, day: 16, week: 3, hour: 10, minute: 8, second: 42, am: true,
  steps: 8432, heart: 72, cal: 412, stress: 28, paiDay: 45, paiTotal: 112, sleepMin: 452,
  battery: 82, sunrise: '06:42', sunset: '17:21', temp: 18, low: 12, high: 21, weatherIdx: 0, moonIdx: 10,
  lock: true, dnd: true, btConnected: true,
}
// SIM_SAMPLE='{"steps":12345}' SIM_TAG=edge node tools/simulate.cjs  -> try other values
Object.assign(SAMPLE, JSON.parse(process.env.SIM_SAMPLE || '{}'))
const TAG = process.env.SIM_TAG ? '-' + process.env.SIM_TAG : ''

// ---------------------------------------------------------------- fake runtime
const widgets = []
let seq = 0
const names = ['IMG', 'FILL_RECT', 'IMG_STATUS', 'TEXT_IMG', 'IMG_LEVEL', 'IMG_WEEK', 'IMG_TIME', 'IMG_CLICK', 'WIDGET_DELEGATE']
const UI = {
  widget: Object.fromEntries(names.map((n) => [n, n])),
  show_level: { ONLY_NORMAL: 1, ONLY_AOD: 2, ONLY_EDIT: 4 },
  system_status: { DISCONNECT: 'DISCONNECT', LOCK: 'LOCK', DISTURB: 'DISTURB', CLOCK: 'CLOCK' },
  data_type: new Proxy({}, { get: (_, k) => (typeof k === 'string' ? k : undefined) }),
  align: { LEFT: 'L', RIGHT: 'R', CENTER_H: 'C' },
  prop: { MORE: 'MORE', VISIBLE: 'VISIBLE' },
  createWidget(type, opts) {
    const w = { id: seq++, type, o: { ...opts }, visible: true }
    widgets.push(w)
    return {
      setProperty(p, v) {
        if (p === 'MORE') Object.assign(w.o, v)
        else if (p === 'VISIBLE') w.visible = !!v
        else w.o[p] = v
      },
    }
  },
}
const sensors = {
  Time: class { getFullYear() { return SAMPLE.year } getMonth() { return SAMPLE.month } getDate() { return SAMPLE.day } getDay() { return SAMPLE.week } onPerDay() {} onPerMinute() {} },
  Battery: class { getCurrent() { return SAMPLE.battery } onChange() {} },
  Step: class { getCurrent() { return SAMPLE.steps } onChange() {} },
  HeartRate: class { getLast() { return SAMPLE.heart } onLastChange() {} },
  Calorie: class { getCurrent() { return SAMPLE.cal } onChange() {} },
  Stress: class { getCurrent() { return { value: SAMPLE.stress, time: 0 } } onChange() {} },
  Pai: class { getToday() { return SAMPLE.paiDay } getTotal() { return SAMPLE.paiTotal } },
  Sleep: class { updateInfo() {} getInfo() { return { totalTime: SAMPLE.sleepMin } } },
}

function loadModule(file) {
  let src = fs.readFileSync(file, 'utf8')
  src = src.replace(/^import ui from '@zos\/ui'$/m, 'const ui = __UI')
  src = src.replace(/^import \{([^}]*)\} from '@zos\/sensor'$/m, 'const {$1} = __SENSORS')
  src = src.replace(/^import \{([^}]*)\} from '\.\/generated'$/m, 'const {$1} = __GEN')
  src = src.replace(/^export const /gm, 'exports.')
  return src
}
const gen = {}
vm.runInNewContext(loadModule(path.join(ROOT, 'watchface/generated.js')).replace(/exports\./g, 'exports.') , { exports: gen })
let face = null
vm.runInNewContext(loadModule(path.join(ROOT, 'watchface/index.js')), {
  __UI: UI, __SENSORS: sensors, __GEN: gen, WatchFace: (f) => { face = f }, console, isNaN, Math, String, Object,
})
// Call the same lifecycle hook the watch calls.
if (typeof face.build !== 'function') throw new Error('WatchFace has no build(): the watch would draw nothing')
face.build()

// ---------------------------------------------------------------- emulate system widgets
const { FONTS } = gen
const size = (p) => {
  const b = fs.readFileSync(path.join(ASSETS, p))
  return { w: b.readUInt32BE(16), h: b.readUInt32BE(20) }
}
function textImg(o, text) {
  // TEXT_IMG: digits from font_array, ':' / '.' -> dot_image, '-' -> negative_image, 'u' -> unit
  const parts = []
  for (const ch of text) {
    if (/\d/.test(ch)) parts.push(o.font_array[+ch])
    else if (ch === ':' || ch === '.') parts.push(o.dot_image)
    else if (ch === '-') parts.push(o.negative_image)
    else if (ch === 'u') parts.push(o.unit_en)
  }
  const ims = parts.map((p) => ({ src: p, ...size(p) }))
  const total = ims.reduce((a, b) => a + b.w, 0)
  let x = o.x
  if (o.align_h === 'R') x = o.x + o.w - total
  if (o.align_h === 'C') x = o.x + (o.w - total) / 2
  return ims.map((im) => { const r = { src: im.src, x, y: o.y, w: im.w, h: im.h }; x += im.w; return r })
}
function draws(level) {
  const out = []
  for (const w of widgets) {
    const o = w.o
    if (!w.visible || !(o.show_level & level)) continue
    switch (w.type) {
      case 'IMG': if (o.w > 1) out.push({ src: o.src, x: o.x, y: o.y, w: o.w, h: o.h }); break
      case 'FILL_RECT': out.push({ fill: '#' + o.color.toString(16).padStart(6, '0'), x: o.x, y: o.y, w: o.w, h: o.h }); break
      case 'IMG_STATUS': {
        const on = { DISCONNECT: !SAMPLE.btConnected, LOCK: SAMPLE.lock, DISTURB: SAMPLE.dnd }[o.type]
        if (on) out.push({ src: o.src, x: o.x, y: o.y, ...size(o.src) })
        break
      }
      case 'IMG_LEVEL': {
        const idx = { BATTERY: Math.round((SAMPLE.battery / 100) * (o.image_length - 1)), WEATHER_CURRENT: SAMPLE.weatherIdx, MOON: SAMPLE.moonIdx }[o.type]
        const src = o.image_array[idx]
        out.push({ src, x: o.x, y: o.y, ...size(src) })
        break
      }
      case 'IMG_WEEK': { const src = o.week_en[SAMPLE.week - 1]; out.push({ src, x: o.x, y: o.y, ...size(src) }); break }
      case 'TEXT_IMG': {
        const v = { BATTERY: SAMPLE.battery + 'u', SUN_RISE: SAMPLE.sunrise, SUN_SET: SAMPLE.sunset, WEATHER_CURRENT: SAMPLE.temp + 'u', WEATHER_LOW: SAMPLE.low + 'u', WEATHER_HIGH: SAMPLE.high + 'u' }[o.type]
        out.push(...textImg(o, v))
        break
      }
      case 'IMG_TIME': {
        const seqImgs = (arr, s) => [...s].map((c) => arr[+c])
        let x = o.hour_startX
        const put = (src, y) => { const s = size(src); out.push({ src, x, y, ...s }); x += s.w }
        seqImgs(o.hour_array, String(SAMPLE.hour).padStart(2, '0')).forEach((s) => put(s, o.hour_startY))
        put(o.hour_unit_en, o.hour_startY)
        seqImgs(o.minute_array, String(SAMPLE.minute).padStart(2, '0')).forEach((s) => put(s, o.hour_startY))
        if (o.second_array) { x = o.second_startX; seqImgs(o.second_array, String(SAMPLE.second).padStart(2, '0')).forEach((s) => put(s, o.second_startY)) }
        if (o.am_en_path) { const src = SAMPLE.am ? o.am_en_path : o.pm_en_path; out.push({ src, x: o.am_x, y: o.am_y, ...size(src) }) }
        break
      }
    }
  }
  return out
}

function html(list, overlay = '') {
  const els = list.map((d) => d.fill
    ? `<div style="position:absolute;left:${d.x}px;top:${d.y}px;width:${d.w}px;height:${d.h}px;background:${d.fill}"></div>`
    : `<img src="file://${path.join(ASSETS, d.src)}" style="position:absolute;left:${d.x}px;top:${d.y}px;width:${d.w}px;height:${d.h}px">`).join('')
  return `<html><body style="margin:0;background:#000"><div style="position:relative;width:390px;height:450px;overflow:hidden;border-radius:86px;background:#000">${els}${overlay}</div></body></html>`
}

;(async () => {
  const browser = await chromium.launch()
  const page = await browser.newPage({ viewport: { width: 390, height: 450 } })
  const tmp = path.join(require('os').tmpdir(), 'bip6-sim.html')
  const shot = async (content, file) => { fs.writeFileSync(tmp, content); await page.goto('file://' + tmp); await page.waitForLoadState('load'); await page.screenshot({ path: file }) }
  const main = draws(1)
  await shot(html(main), path.join(DOCS, `sim-main${TAG}.png`))
  await shot(html(draws(2)), path.join(DOCS, `sim-aod${TAG}.png`))
  if (TAG) { console.log('wrote', `docs/sim-main${TAG}.png`); await browser.close(); return }

  const clicks = widgets.filter((w) => w.type === 'IMG_CLICK').map((w) => w.o)
  const overlay = clicks.map((z) => `<div style="position:absolute;left:${z.x}px;top:${z.y}px;width:${z.w}px;height:${z.h}px;box-sizing:border-box;border:2px dashed #FF4FD8;background:rgba(255,79,216,.12)"></div><div style="position:absolute;left:${z.x + 3}px;top:${z.y + 1}px;font:600 9px Arial;color:#FF4FD8">${z.type}</div>`).join('')
  await shot(html(main, overlay), path.join(DOCS, 'tap-zones.png'))

  // design reference renders
  await page.goto('file://' + path.join(ROOT, 'design/main.html'))
  await page.waitForLoadState('networkidle')
  await page.evaluate(() => document.fonts.ready)
  await page.screenshot({ path: path.join(DOCS, 'design-main.png') })
  await page.goto('file://' + path.join(ROOT, 'design/aod.html'))
  await page.waitForLoadState('networkidle')
  await page.evaluate(() => document.fonts.ready)
  await page.screenshot({ path: path.join(DOCS, 'design-aod.png') })

  // compare (difference image + mean abs diff)
  const b64 = (f) => 'data:image/png;base64,' + fs.readFileSync(f).toString('base64')
  await page.setViewportSize({ width: 390 * 3 + 40, height: 450 })
  await page.setContent(`<html><body style="margin:0;background:#222;display:flex;gap:20px">
    <img id=a src="${b64(path.join(DOCS, 'design-main.png'))}"><img id=b src="${b64(path.join(DOCS, 'sim-main.png'))}"><canvas id=c width=390 height=450></canvas></body></html>`)
  const stats = await page.evaluate(async () => {
    const ld = (im) => new Promise((r) => (im.complete ? r() : (im.onload = r)))
    const A = document.getElementById('a'), B = document.getElementById('b')
    await ld(A); await ld(B)
    const g = (im) => { const c = document.createElement('canvas'); c.width = 390; c.height = 450; const x = c.getContext('2d'); x.drawImage(im, 0, 0); return x.getImageData(0, 0, 390, 450) }
    const a = g(A), b = g(B)
    const out = document.getElementById('c').getContext('2d').createImageData(390, 450)
    let sum = 0, big = 0
    for (let i = 0; i < a.data.length; i += 4) {
      const d = (Math.abs(a.data[i] - b.data[i]) + Math.abs(a.data[i + 1] - b.data[i + 1]) + Math.abs(a.data[i + 2] - b.data[i + 2])) / 3
      sum += d; if (d > 48) big++
      out.data[i] = Math.min(255, d * 4); out.data[i + 1] = Math.min(255, d * 4); out.data[i + 2] = Math.min(255, d * 4); out.data[i + 3] = 255
    }
    document.getElementById('c').getContext('2d').putImageData(out, 0, 0)
    return { meanAbsDiff: +(sum / (390 * 450)).toFixed(3), pixelsOver48: big }
  })
  await page.screenshot({ path: path.join(DOCS, 'compare-main.png') })
  console.log('widgets:', widgets.length, 'tap zones:', clicks.length, JSON.stringify(stats))
  await browser.close()
})().catch((e) => { console.error(e); process.exit(1) })
