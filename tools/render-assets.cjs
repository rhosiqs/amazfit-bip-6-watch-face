#!/usr/bin/env node
/*
 * Generates every image asset and the layout constants for the watch face
 * straight from the design copies in design/ (which mirror the Claude Design canvas).
 *
 *   node tools/render-assets.cjs
 *
 * Needs Playwright with Chromium, network access to Google Fonts, and lucide-static
 * (npm i). Outputs:
 *   assets/bip6/images/**      PNGs (background, glyph fonts, icons, levels)
 *   assets/bip6/icon.png       store/preview image
 *   watchface/generated.js       font metrics + layout numbers used by watchface/index.js
 *   docs/preview-*.png           composed previews of the result (main + AOD)
 */
const { chromium } = require('playwright')
const fs = require('fs')
const path = require('path')

const ROOT = path.resolve(__dirname, '..')
const OUT = path.join(ROOT, 'assets/bip6')
const IMG = path.join(OUT, 'images')
const LUCIDE = path.dirname(require.resolve('lucide-static/package.json', { paths: [ROOT, '/tmp/zeus'] })) + '/icons'
const FONT_LINK =
  '<link href="https://fonts.googleapis.com/css2?family=IBM+Plex+Mono:wght@400;500&family=Nunito:wght@500;600;700&family=Inter:wght@400;600&display=swap" rel="stylesheet">'
const FONT_FACES = ['500 12px "IBM Plex Mono"', '400 12px "IBM Plex Mono"', '500 12px Nunito', '600 12px Nunito', '400 12px Inter', '600 12px Inter']

// Colors from the design (composed design system + Terry's per-icon colors)
const C = {
  ink: '#080808', statusDim: '#55534F', battG: '#8BD36A', battO: '#F5A524', battR: '#E5484D', text: '#EDEBE7', dim: '#D4D1CB', mute: '#8A8781', mute2: '#A9A6A0', off: '#6E6B66',
  amber: '#D6A64A', aod: '#A9A6A0', aodDate: '#8A8781',
}

const rm = (p) => fs.rmSync(p, { recursive: true, force: true })
const mk = (p) => fs.mkdirSync(p, { recursive: true })
const rel = (p) => path.relative(OUT, p).split(path.sep).join('/')
const r1 = (n) => Math.round(n * 100) / 100

async function loadFonts(page) {
  await page.waitForLoadState('networkidle')
  await page.evaluate(async (faces) => {
    await Promise.all(faces.map((f) => document.fonts.load(f, '0123456789AaBbMm:,/°%-')))
    await document.fonts.ready
  }, FONT_FACES)
  const ok = await page.evaluate(() => document.fonts.check('600 20px Nunito') && document.fonts.check('500 20px "IBM Plex Mono"') && document.fonts.check('600 20px Inter'))
  if (!ok) throw new Error('Google Fonts did not load; check network access')
}

// ---------------------------------------------------------------- measuring the design
async function measure(page, file) {
  await page.goto('file://' + path.join(ROOT, 'design', file))
  await loadFonts(page)
  return page.evaluate(() => {
    const o = {}
    document.querySelectorAll('[data-k]').forEach((e) => {
      const r = e.getBoundingClientRect()
      const m = { x: r.x, y: r.y, w: r.width, h: r.height }
      if (e.hasAttribute('data-text')) {
        const i = document.createElement('i')
        i.style.cssText = 'display:inline-block;width:0;height:0;vertical-align:baseline'
        e.appendChild(i)
        m.base = i.getBoundingClientRect().top
        i.remove()
      }
      if (e.tagName.toLowerCase() === 'svg' && e.ownerSVGElement) {
        // nested <svg>: its box is its viewport, not the drawn shapes
        const s = e.ownerSVGElement.getBoundingClientRect()
        Object.assign(m, { x: s.left + parseFloat(e.getAttribute('x')), y: s.top + parseFloat(e.getAttribute('y')), w: parseFloat(e.getAttribute('width')), h: parseFloat(e.getAttribute('height')) })
      }
      if (e.tagName.toLowerCase() === 'text') {
        const s = e.ownerSVGElement.getBoundingClientRect()
        m.base = s.top + parseFloat(e.getAttribute('y'))
        m.ax = s.left + parseFloat(e.getAttribute('x'))
      }
      o[e.dataset.k] = m
    })
    return o
  })
}

// ---------------------------------------------------------------- glyph fonts
// Each font is a set of tokens rendered to PNG with their advance widths, so the
// watch can lay text out exactly like the browser did (same family, size, weight,
// color, letter-spacing and horizontal squeeze as the design).
const FONTS = {}
async function renderFont(page, name, spec) {
  const dir = path.join(IMG, 'f', name)
  mk(dir)
  const pad = spec.pad ?? 2
  const lh = spec.lh
  const font = { h: lh, b: 0, g: {} }
  const setTok = (tok, left) => page.evaluate(({ spec, tok, left }) => {
    const c = document.getElementById('c')
    c.style.cssText = `position:absolute;left:${left}px;top:0;white-space:pre;font-family:${spec.family};font-size:${spec.size}px;font-weight:${spec.weight};color:${spec.color};line-height:${spec.lh}px;letter-spacing:${spec.ls || 'normal'}`
    c.innerHTML = ''
    const s = document.createElement('span')
    s.style.cssText = `display:inline-block;transform:scaleX(${spec.sx || 1});transform-origin:0 0`
    s.textContent = tok
    const i = document.createElement('i')
    i.style.cssText = 'display:inline-block;width:0;height:0;vertical-align:baseline'
    c.append(s, i)
    return { w: s.getBoundingClientRect().width, base: i.getBoundingClientRect().top }
  }, { spec, tok, left })
  const metrics = []
  for (const tok of spec.tokens) metrics.push(await setTok(tok, pad))
  font.b = metrics[0].base
  // "uniform" fonts (used by IMG_TIME / TEXT_IMG, which advance by image width) get
  // whole-pixel images with no side padding; digits share one width.
  const uniformW = spec.uniform ? Math.round(Math.max(...metrics.filter((m, i) => /\d/.test(spec.tokens[i])).map((m) => m.w))) : 0
  for (let k = 0; k < spec.tokens.length; k++) {
    const tok = spec.tokens[k]
    const m = metrics[k]
    if (tok.trim() === '' ) { font.g[tok] = [r1(m.w), 0, 0, -1]; continue }
    let iw, left
    if (spec.uniform) {
      iw = /\d/.test(tok) ? uniformW : Math.round(m.w)
      // letter-spacing sits after each glyph; split it so tightened glyphs stay centred in their cell
      left = (iw - m.w) / 2 + (parseFloat(spec.ls || 0) * (spec.sx || 1)) / 2
    } else {
      iw = Math.ceil(m.w) + pad * 2
      left = pad
    }
    await setTok(tok, left)
    const file = path.join(dir, `${k}.png`)
    await page.screenshot({ path: file, omitBackground: true, clip: { x: 0, y: 0, width: iw, height: lh } })
    // [advance, image width, image x offset, file index]
    font.g[tok] = spec.uniform ? [iw, iw, 0, k] : [r1(m.w), iw, -pad, k]
  }
  font.dir = rel(dir)
  FONTS[name] = font
  return font
}

// ---------------------------------------------------------------- SVG snippets
async function svgShot(page, file, svg, w, h, bg = 'transparent') {
  await page.setContent(`<html><head><style>html,body{margin:0;background:${bg}}</style></head><body><div style="width:${w}px;height:${h}px;line-height:0">${svg}</div></body></html>`)
  mk(path.dirname(file))
  await page.screenshot({ path: file, omitBackground: bg === 'transparent', clip: { x: 0, y: 0, width: w, height: h } })
}
function lucide(name, color, size = 24, stroke = 1.9) {
  let s = fs.readFileSync(path.join(LUCIDE, name + '.svg'), 'utf8')
  s = s.replace(/<!--[\s\S]*?-->/g, '')
  s = s.replace(/width="24"/, `width="${size}"`).replace(/height="24"/, `height="${size}"`)
  s = s.replace(/stroke="currentColor"/, `stroke="${color}"`).replace(/stroke-width="2"/, `stroke-width="${stroke}"`)
  return s.replace(/class="[^"]*"/, '')
}

// Zepp weather index 0..28 -> icon + color (docs: @zos/sensor Weather "index")
const SUN = '#F4D35E', CLOUD = '#B9C3D3', RAIN = '#6FA8F5', SNOW = '#CFE3FF', STORM = '#B48EE6', DUST = '#D9B27C', NIGHT = '#D7D3F5'
const WEATHER = [
  ['cloud-sun', SUN], // 0 cloudy (partly) — design default
  ['cloud-drizzle', RAIN], // 1 showers
  ['cloud-snow', SNOW], // 2 snow showers
  ['sun', SUN], // 3 sunny
  ['cloudy', CLOUD], // 4 overcast
  ['cloud-drizzle', RAIN], // 5 light rain
  ['cloud-snow', SNOW], // 6 light snow
  ['cloud-rain', RAIN], // 7 moderate rain
  ['cloud-snow', SNOW], // 8 moderate snow
  ['snowflake', SNOW], // 9 heavy snow
  ['cloud-rain', RAIN], // 10 heavy rain
  ['wind', DUST], // 11 sandstorm
  ['cloud-hail', SNOW], // 12 rain and snow
  ['cloud-fog', CLOUD], // 13 fog
  ['haze', DUST], // 14 hazy
  ['cloud-lightning', STORM], // 15 t-storms
  ['snowflake', SNOW], // 16 snowstorm
  ['wind', DUST], // 17 floating dust
  ['cloud-rain-wind', RAIN], // 18 very heavy rainstorm
  ['cloud-hail', RAIN], // 19 rain and hail
  ['cloud-lightning', STORM], // 20 t-storms and hail
  ['cloud-rain-wind', RAIN], // 21 heavy rainstorm
  ['wind', DUST], // 22 dust
  ['tornado', DUST], // 23 heavy sandstorm
  ['cloud-rain-wind', RAIN], // 24 rainstorm
  ['circle-help', CLOUD], // 25 unknown
  ['cloud-moon', NIGHT], // 26 cloudy night
  ['cloud-moon-rain', RAIN], // 27 showers night
  ['moon', NIGHT], // 28 sunny night
]

function moonSvg(i, n, size) {
  // i = 0 new moon ... n/2 full ... n-1 thin waning crescent (northern hemisphere view)
  const p = i / n
  const k = (1 - Math.cos(2 * Math.PI * p)) / 2 // lit fraction
  const rx = r1(Math.abs(9 * Math.cos(2 * Math.PI * p)))
  const waxing = p < 0.5
  const outerSweep = waxing ? 1 : 0 // right limb lit when waxing
  const gib = k > 0.5
  const innerSweep = waxing ? (gib ? 1 : 0) : (gib ? 0 : 1)
  const lit = k < 0.02 ? '' : `<path d="M12 3a9 9 0 0 ${outerSweep} 0 18a${rx} 9 0 0 ${innerSweep} 0-18Z" fill="#D7D3F5" stroke="none"></path>`
  return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="#D7D3F5" stroke-width="1.6"><circle cx="12" cy="12" r="9"></circle>${lit}</svg>`
}

// ---------------------------------------------------------------- main
;(async () => {
  rm(IMG)
  mk(IMG)
  const browser = await chromium.launch()
  const page = await browser.newPage({ viewport: { width: 390, height: 450 }, deviceScaleFactor: 1 })

  // 1. Measure the designs
  const M = await measure(page, 'main.html')
  const A = await measure(page, 'aod.html')

  // 2. Background: the main design with every dynamic element hidden.
  //    The weather " / " separator is static, drawn here at its final spot.
  await page.goto('file://' + path.join(ROOT, 'design/main.html'))
  await loadFonts(page)

  // glyph advance of IBM Plex Mono 500 12px is 0.6em = 7.2px
  // Weather uses system-bound TEXT_IMG widgets, so positions are fixed and can't follow the
  // value. The design reserves 4 glyphs for the temperature ("-12°"), so high/low (stacked,
  // left-aligned) never collide with it.
  const W = {
    iconX: Math.round(M.weatherIcon.x), iconY: Math.round(M.weatherIcon.y), tempX: Math.round(M.temp.x),
    lowX: Math.round(M.low.x), highX: Math.round(M.high.x),
  }
  await page.evaluate(({ W, base, dim }) => {
    // Lock and DND stay on the face as dimmed icons; IMG_STATUS lays the lit icon on top when active.
    for (const k of ['lock', 'dnd']) {
      const e = document.querySelector(`[data-k="${k}"]`)
      e.dataset.stroke = e.getAttribute('stroke')
      e.setAttribute('stroke', dim)
      e.removeAttribute('data-dyn')
    }
    document.querySelectorAll('[data-dyn]').forEach((e) => { e.style.visibility = 'hidden' })
  }, { W, dim: C.statusDim })
  await page.screenshot({ path: path.join(IMG, 'bg.png'), clip: { x: 0, y: 0, width: 390, height: 450 } })

  // Design icons that move with their numbers (steps, heart rate) or toggle (lock, DND)
  const iconMarkup = await page.evaluate(() => {
    const o = {}
    for (const k of ['stepsIcon', 'hrIcon', 'lock', 'dnd']) {
      const e = document.querySelector(`[data-k="${k}"]`).cloneNode(true)
      e.removeAttribute('style')
      if (e.dataset.stroke) e.setAttribute('stroke', e.dataset.stroke)
      o[k] = e.outerHTML
    }
    return o
  })
  // Weekday letter centres: the design spaces them by equal gaps, not equal pitch
  const WEEK_X = await page.evaluate(() => [...document.querySelectorAll('[data-k="weekRow"] text')].map((t) => parseFloat(t.getAttribute('x'))))
  const SI = Math.round(M.stepsIcon.w), HI = Math.round(M.hrIcon.w), STI = Math.round(M.bt.w)
  await svgShot(page, path.join(IMG, 'icon/steps.png'), iconMarkup.stepsIcon, SI, SI)
  await svgShot(page, path.join(IMG, 'icon/hr.png'), iconMarkup.hrIcon, HI, HI)
  await svgShot(page, path.join(IMG, 'status/lock.png'), iconMarkup.lock, STI, STI)
  await svgShot(page, path.join(IMG, 'status/dnd.png'), iconMarkup.dnd, STI, STI)
  // Bluetooth disconnected: white BT glyph on a red badge (icon + 4px, drawn 2px up-left of
  // the icon) that covers the blue connected-state glyph baked into the background
  const BB = STI + 4
  await svgShot(page, path.join(IMG, 'status/bt_off.png'),
    `<svg width="${BB}" height="${BB}" viewBox="0 0 ${BB} ${BB}"><rect width="${BB}" height="${BB}" rx="6" fill="#D23F3A"></rect><g transform="translate(3 3)">${lucide('bluetooth', '#FFFFFF', BB - 6, 2.3)}</g></svg>`, BB, BB)

  // Battery icon, 21 fill levels (index = floor(percent / 5)): red below 10 %, orange below 25 %
  const BI = [Math.round(M.batteryIcon.w), Math.round(M.batteryIcon.h)]
  for (let lv = 0; lv <= 20; lv++) {
    const col = lv <= 1 ? C.battR : lv <= 4 ? C.battO : C.battG
    const fw = r1((16 * lv) / 20)
    const fill = fw > 0 ? `<rect x="3.5" y="4.5" width="${fw}" height="7" rx="1.2" fill="${col}" stroke="none"></rect>` : ''
    await svgShot(page, path.join(IMG, `battery/${lv}.png`),
      `<svg width="${BI[0]}" height="${BI[1]}" viewBox="0 0 26 16" fill="none" stroke="${col}" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="1" y="2" width="21" height="12" rx="3"></rect><path d="M24.5 6.5v3"></path>${fill}</svg>`, BI[0], BI[1])
  }
  // Weather (29) and moon phase (29) level images
  const WI = Math.round(M.weatherIcon.w), MI = Math.round(M.moon.w)
  for (let i = 0; i < WEATHER.length; i++) await svgShot(page, path.join(IMG, `weather/${i}.png`), lucide(WEATHER[i][0], WEATHER[i][1], WI), WI, WI)
  for (let i = 0; i < 29; i++) await svgShot(page, path.join(IMG, `moon/${i}.png`), moonSvg(i, 29, MI), MI, MI)

  // Weekday row, Sunday first. IMG_WEEK wants Monday..Sunday.
  const letters = ['S', 'M', 'T', 'W', 'T', 'F', 'S']
  const WEEK_CLIP = { x: 184, y: 8, w: 176, h: 30 } // in date-svg coordinates
  for (let d = 0; d < 7; d++) {
    const sunIdx = (d + 1) % 7 // Monday(0)->1 ... Sunday(6)->0
    const t = letters.map((L, i) => `<text x="${r1(WEEK_X[i] - WEEK_CLIP.x)}" y="${30 - WEEK_CLIP.y}" text-anchor="middle" fill="${i === sunIdx ? C.text : C.mute}" style="font-family: Inter, sans-serif; font-size: 22px; font-weight: 600">${L}</text>`).join('')
    const u = `<rect x="${r1(WEEK_X[sunIdx] - 8 - WEEK_CLIP.x)}" y="${35 - WEEK_CLIP.y}" width="16" height="2" rx="1" fill="${C.amber}"></rect>`
    await page.setContent(`<html><head>${FONT_LINK}<style>body{margin:0;background:transparent}</style></head><body><svg width="${WEEK_CLIP.w}" height="${WEEK_CLIP.h}" style="display:block;overflow:visible">${t}${u}</svg></body></html>`)
    await loadFonts(page)
    await page.screenshot({ path: path.join(IMG, `week/${d}.png`), omitBackground: true, clip: { x: 0, y: 0, width: WEEK_CLIP.w, height: WEEK_CLIP.h } })
  }
  // AM / PM stack (active amber, inactive grey)
  for (const which of ['am', 'pm']) {
    const ac = (k) => (k === which ? C.amber : C.off)
    await page.setContent(`<html><head>${FONT_LINK}<style>body{margin:0;background:transparent}</style></head><body><svg width="40" height="74" style="display:block;overflow:visible">
      <text x="1" y="18" fill="${ac('am')}" style="font-family: Inter, sans-serif; font-size: 22px; font-weight: 600">AM</text>
      <text x="1" y="${r1(18 + M.pm.base - M.am.base)}" fill="${ac('pm')}" style="font-family: Inter, sans-serif; font-size: 22px; font-weight: 600">PM</text></svg></body></html>`)
    await loadFonts(page)
    await page.screenshot({ path: path.join(IMG, `time/${which}.png`), omitBackground: true, clip: { x: 0, y: 0, width: 40, height: 74 } })
  }

  // Press-feedback images for the tap zones (subtle light overlay in the tile's shape)
  async function pressImg(name, w, h, r) {
    await svgShot(page, path.join(IMG, `click/${name}.png`), `<svg width="${w}" height="${h}"><rect width="${w}" height="${h}" rx="${r}" fill="#FFFFFF" fill-opacity="0"></rect></svg>`, w, h)
    return `images/click/${name}.png`
  }

  // 3. Glyph fonts
  await page.setContent(`<html><head>${FONT_LINK}<style>html,body{margin:0;background:transparent}</style></head><body><div id="c"></div></body></html>`)
  await loadFonts(page)
  const D = '0123456789'.split('')
  const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
  const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']
  const widthOf = (spec, s) => page.evaluate(({ spec, s }) => {
    const c = document.getElementById('c')
    c.style.cssText = `position:absolute;white-space:pre;font-family:${spec.family};font-size:${spec.size}px;font-weight:${spec.weight};letter-spacing:${spec.ls || 'normal'}`
    c.textContent = s
    return c.getBoundingClientRect().width
  }, { spec, s })
  const nunito = (size, weight) => ({ family: 'Nunito', size, weight })
  const inter = (size, weight) => ({ family: 'Inter', size, weight })
  const plex = (size) => ({ family: "'IBM Plex Mono'", size, weight: 500 })

  // Hours and minutes use the seconds' horizontal scale, so both have the same letterforms;
  // the width is fitted with letter-spacing instead of squeezing the glyphs.
  const secSx = 52 / (await widthOf(nunito(40, 600), '42'))
  const timeSx = secSx
  const TIME_LS = -3.14
  const aodSx = 296 / (await widthOf(nunito(108, 500), '10:08'))
  const dateSx = 97 / (await widthOf(inter(28, 600), 'Dec 16,'))

  const F = {}
  F.time = await renderFont(page, 'time', { ...nunito(96, 600), ls: TIME_LS + 'px', color: C.text, lh: 126, sx: timeSx, uniform: true, pad: 0, tokens: [...D, ':'] })
  F.sec = await renderFont(page, 'sec', { ...nunito(40, 600), color: C.amber, lh: 54, sx: secSx, uniform: true, pad: 0, tokens: D })
  F.aod = await renderFont(page, 'aod', { ...nunito(108, 500), color: C.aod, lh: 142, sx: aodSx, uniform: true, pad: 0, tokens: [...D, ':'] })
  F.date = await renderFont(page, 'date', { ...inter(28, 600), color: C.text, lh: 38, sx: dateSx, tokens: [...D, ...MONTHS, ' '] })
  F.dateG = await renderFont(page, 'dateG', { ...inter(28, 600), color: C.mute2, lh: 38, sx: dateSx, tokens: [',', ' '] })
  F.year = await renderFont(page, 'year', { ...inter(22, 600), color: C.mute2, lh: 30, tokens: D })
  F.aodDate = await renderFont(page, 'aodDate', { ...inter(36, 600), color: C.aodDate, lh: 46, ls: '0.02em', tokens: [...D, ...MONTHS, ...DAYS, ',', ' '] })
  F.st = await renderFont(page, 'st', { ...plex(22), color: C.dim, lh: 26, uniform: true, pad: 0, tokens: [...D, ':', '--:--'] })
  // Battery % shares the icon's color: green >= 25 %, orange 10-24 %, red < 10 %
  F.batt = await renderFont(page, 'batt', { ...inter(22, 400), color: C.battG, lh: 28, tokens: [...D, '%', '-'] })
  F.battO = await renderFont(page, 'battO', { ...inter(22, 400), color: C.battO, lh: 28, tokens: [...D, '%', '-'] })
  F.battR = await renderFont(page, 'battR', { ...inter(22, 400), color: C.battR, lh: 28, tokens: [...D, '%', '-'] })
  F.m22 = await renderFont(page, 'm22', { ...plex(26), color: C.dim, lh: 30, tokens: [...D, ',', '°', '-', ' '] })
  F.m22u = await renderFont(page, 'm22u', { ...plex(26), color: C.dim, lh: 30, uniform: true, pad: 0, tokens: [...D, '°', '-', '--'] })
  F.m32 = await renderFont(page, 'm32', { ...plex(36), color: C.dim, lh: 40, tokens: [...D, '-'] })
  F.bpm = await renderFont(page, 'bpm', { ...inter(22, 600), color: C.mute2, lh: 26, tokens: ['BPM'] })
  F.m17 = await renderFont(page, 'm17', { ...plex(22), color: C.dim, lh: 26, tokens: [...D, '-'] })
  F.m11 = await renderFont(page, 'm11', { ...plex(22), color: C.mute2, lh: 26, tokens: [...D, '/', 'h', 'm'] })
  // weather low (grey) and high (light)
  F.m12g = await renderFont(page, 'm12g', { ...plex(22), color: C.mute2, lh: 26, uniform: true, pad: 0, tokens: [...D, '°', '-', '--'] })
  F.m12h = await renderFont(page, 'm12h', { ...plex(22), color: C.dim, lh: 26, uniform: true, pad: 0, tokens: [...D, '°', '-', '--'] })

  // Narrow minus for the temperature: the design reserves 3 glyphs ("18°"), so a full-width
  // Plex minus would push "-5°" into high/low. An 8px bar keeps -1..-9 inside the reserve.
  {
    const f = F.m22u, y = r1(f.b - 0.30 * 26)
    await svgShot(page, path.join(IMG, 'f/m22u/minus.png'), `<svg width="11" height="${f.h}"><rect x="1.5" y="${y - 1.2}" width="9" height="2.6" rx="0.8" fill="${C.dim}"></rect></svg>`, 11, f.h)
    f.minus = 'images/f/m22u/minus.png'
  }

  // 4. Layout numbers (screen px; device design width is 390 so px() is 1:1)
  const R = Math.round
  const yFor = (font, base) => R(base - F[font].b)
  const L = {}
  L.time = {
    hx: R(M.time.ax - (TIME_LS * timeSx) / 2), hy: yFor('time', M.time.base),
    sx: R(M.seconds.ax - 2 * F.sec.g['0'][1]), sy: yFor('sec', M.seconds.base),
    ampmX: R(M.am.ax - 1), ampmY: R(M.am.base - 18),
  }
  L.aod = {
    hx: R(A.time.ax - (4 * F.aod.g['0'][1] + F.aod.g[':'][1]) / 2), hy: yFor('aod', A.time.base),
    dateCx: r1(A.date.x + A.date.w / 2), dateBase: r1(A.date.base),
  }
  L.date = { x: r1(M.date.ax), base: r1(M.date.base) }
  L.week = { x: R(M.dateSvg.x + WEEK_CLIP.x), y: R(M.dateSvg.y + WEEK_CLIP.y) }
  L.status = {
    bt: [R(M.bt.x), R(M.bt.y)], lock: [R(M.lock.x), R(M.lock.y)], dnd: [R(M.dnd.x), R(M.dnd.y)],
    rise: { x: R(M.sunrise.x), y: yFor('st', M.sunrise.base), w: 68 },
    set: { x: R(M.sunset.x), y: yFor('st', M.sunset.base), w: 68 },
    battIcon: [R(M.batteryIcon.x), R(M.batteryIcon.y)],
    batt: { iw: BI[0], ih: BI[1], right: r1(M.batteryGroup.x + M.batteryGroup.w), gap: 6, iconY: R(M.batteryIcon.y), base: r1(M.battery.base) },
  }
  L.steps = { icon: SI, cx: r1(M.stepsTile.x + M.stepsTile.w / 2), iconY: R(M.stepsIcon.y), gap: 8, base: r1(M.steps.base) }
  L.hr = { icon: HI, cx: r1(M.hrTile.x + M.hrTile.w / 2), iconY: R(M.hrIcon.y), gap: 9, base: r1(M.hr.base), bpmBase: r1(M.bpm.base), bpmW: F.bpm.g.BPM[0] }
  const tileCx = (t) => r1(M[t].x + M[t].w / 2)
  L.stress = { cx: tileCx('stressTile'), base: r1(M.stress.base) }
  L.pai = { cx: tileCx('paiTile'), base: r1(M.pai.base) }
  L.cal = { cx: tileCx('calTile'), base: r1(M.cal.base) }
  L.sleep = { cx: tileCx('sleepTile'), base: r1(M.sleep.base) }
  L.weather = {
    iconX: W.iconX, iconY: W.iconY,
    temp: { x: W.tempX, y: yFor('m22u', M.temp.base), w: 72 },
    low: { x: W.lowX, y: yFor('m12g', M.low.base), w: 64 },
    high: { x: W.highX, y: yFor('m12h', M.high.base), w: 64 },
  }
  L.moon = [R(M.moon.x), R(M.moon.y)]

  // Tap zones -> built-in pages (IMG_CLICK data types)
  const zone = async (name, type, b, r = 14, padY = 0) => ({
    name, type, x: R(b.x), y: R(b.y - padY), w: R(b.w), h: R(b.h + 2 * padY),
    src: await pressImg(name, R(b.w), R(b.h + 2 * padY), r),
  })
  const grow = (b, l, rr) => ({ x: b.x - l, y: b.y, w: b.w + l + rr, h: b.h })
  L.clicks = [
    // Sunrise / sunset share the sky tile: each takes its half of the tile's height
    // Sunrise + sunset column: one zone (the design's tap map), opens the sunrise/sunset page
    await zone('sun', 'SUN_RISE', { x: M.sunGroup.x, y: M.skyTile.y, w: M.sunGroup.w, h: M.skyTile.h }, 0),
    await zone('battery', 'BATTERY', grow(M.batteryGroup, 6, 6), 8, 7),
    await zone('steps', 'STEP', M.stepsTile),
    await zone('heart', 'HEART', M.hrTile),
    await zone('stress', 'STRESS', M.stressTile),
    await zone('pai', 'PAI_WEEKLY', M.paiTile),
    await zone('cal', 'CAL', M.calTile),
    await zone('sleep', 'SLEEP', M.sleepTile),
    // weather covers the first two columns (current temp + high/low)
    await zone('weather', 'WEATHER_CURRENT', { x: M.skyTile.x, y: M.skyTile.y, w: M.sunGroup.x - M.skyTile.x, h: M.skyTile.h }, 0),
    await zone('moon', 'MOON', { x: M.moon.x + M.moon.w / 2 - 22, y: M.moon.y + M.moon.h / 2 - 22, w: 44, h: 44 }, 0),
  ]

  // 5. Store icon / preview (Bip 6 preview size 266x307)
  await page.goto('file://' + path.join(ROOT, 'design/main.html'))
  await loadFonts(page)
  await page.screenshot({ path: path.join(OUT, 'icon.png'), clip: { x: 0, y: 0, width: 390, height: 450 } })

  // 6. Write generated.js
  const fontsOut = {}
  for (const [k, f] of Object.entries(FONTS)) fontsOut[k] = { dir: f.dir, h: f.h, b: r1(f.b), g: f.g, ...(f.minus ? { minus: f.minus } : {}) }
  const js = `// Generated by tools/render-assets.cjs from design/*.html. Do not edit by hand.\n` +
    `export const FONTS = ${JSON.stringify(fontsOut)}\n` +
    `export const L = ${JSON.stringify(L, null, 1)}\n`
  fs.writeFileSync(path.join(ROOT, 'watchface/generated.js'), js)
  fs.writeFileSync(path.join(ROOT, 'tools/.measure.json'), JSON.stringify({ M, A }, null, 1))
  console.log('assets written:', path.relative(ROOT, IMG))
  await browser.close()
})().catch((e) => { console.error(e); process.exit(1) })
