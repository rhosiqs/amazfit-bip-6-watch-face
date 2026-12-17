/*
 * "Composed" watch face for Amazfit Bip 6 (Zepp OS 5, API_LEVEL 4.2, 390x450).
 *
 * Static artwork (tiles, labels, static icons) is one background image rendered from
 * the design. Everything that changes is drawn on top:
 *   - system-bound widgets (IMG_TIME, IMG_WEEK, IMG_STATUS, IMG_LEVEL, TEXT_IMG) for
 *     time, weekday, status icons, battery, sunrise/sunset, weather and moon phase;
 *   - a small glyph-image text engine for values whose layout the system widgets
 *     cannot reproduce (centred icon+number groups, "8,432", "45/112", "7h 32m", dates).
 * Every data tile is an IMG_CLICK that opens the matching built-in page.
 *
 * Layout numbers and font metrics come from ./generated.js (tools/render-assets.cjs).
 */
import ui from '@zos/ui'
import { Time, Battery, Step, HeartRate, Calorie, Stress, Pai, Sleep } from '@zos/sensor'
import { FONTS, L } from './generated'

// The watch-face runtime exposes hmUI globally; @zos/ui is the same object on API 3+.
const UI = typeof hmUI !== 'undefined' ? hmUI : ui
const NORMAL = UI.show_level.ONLY_NORMAL
const AOD = UI.show_level.ONLY_AOD

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']

function glyphPath(font, idx) {
  return FONTS[font].dir + '/' + idx + '.png'
}
function digits(font) {
  const a = []
  for (let i = 0; i < 10; i++) a.push(glyphPath(font, FONTS[font].g[String(i)][3]))
  return a
}
function glyph(font, tok) {
  const g = FONTS[font].g[tok]
  return glyphPath(font, g[3])
}
function range(n, f) {
  const a = []
  for (let i = 0; i < n; i++) a.push(f(i))
  return a
}

// ---------------------------------------------------------------- glyph text engine
// A Line owns a fixed pool of IMG widgets. draw() lays out segments [[font, text], ...]
// (longest-token match per font) and positions the pool; unused widgets are hidden.
function tokenize(font, text) {
  const toks = Object.keys(FONTS[font].g).sort((a, b) => b.length - a.length)
  const out = []
  let i = 0
  while (i < text.length) {
    let hit = null
    for (let k = 0; k < toks.length; k++) {
      if (text.substr(i, toks[k].length) === toks[k]) {
        hit = toks[k]
        break
      }
    }
    if (hit === null) {
      i++
      continue
    }
    out.push(hit)
    i += hit.length
  }
  return out
}

function measure(segs) {
  let w = 0
  for (let s = 0; s < segs.length; s++) {
    const toks = tokenize(segs[s][0], segs[s][1])
    for (let t = 0; t < toks.length; t++) w += FONTS[segs[s][0]].g[toks[t]][0]
  }
  return w
}

function Line(size, level) {
  const pool = range(size, () => {
    const w = UI.createWidget(UI.widget.IMG, { x: 0, y: 0, w: 1, h: 1, show_level: level })
    w.setProperty(UI.prop.VISIBLE, false)
    return w
  })
  const shown = range(size, () => false)
  return {
    // x: left edge of the text; base: baseline y
    draw(segs, x, base) {
      let n = 0
      let cx = x
      for (let s = 0; s < segs.length; s++) {
        const font = segs[s][0]
        const F = FONTS[font]
        const toks = tokenize(font, segs[s][1])
        for (let t = 0; t < toks.length; t++) {
          const g = F.g[toks[t]]
          if (g[3] >= 0 && n < size) {
            pool[n].setProperty(UI.prop.MORE, {
              x: Math.round(cx + g[2]),
              y: Math.round(base - F.b),
              w: g[1],
              h: F.h,
              src: glyphPath(font, g[3]),
            })
            if (!shown[n]) {
              pool[n].setProperty(UI.prop.VISIBLE, true)
              shown[n] = true
            }
            n++
          }
          cx += g[0]
        }
      }
      for (let i = n; i < size; i++) {
        if (shown[i]) {
          pool[i].setProperty(UI.prop.VISIBLE, false)
          shown[i] = false
        }
      }
      return cx
    },
  }
}

function fmtThousands(n) {
  const s = String(Math.max(0, Math.floor(n)))
  let out = ''
  for (let i = 0; i < s.length; i++) {
    if (i > 0 && (s.length - i) % 3 === 0) out += ','
    out += s[i]
  }
  return out
}
function safe(f, fallback) {
  try {
    const v = f()
    return v === undefined || v === null || isNaN(v) ? fallback : v
  } catch (e) {
    return fallback
  }
}

WatchFace({
  initView() {
    // ------------------------------------------------------------ backgrounds
    UI.createWidget(UI.widget.IMG, { x: 0, y: 0, w: 390, h: 450, src: 'images/bg.png', show_level: NORMAL })
    UI.createWidget(UI.widget.FILL_RECT, { x: 0, y: 0, w: 390, h: 450, color: 0x000000, show_level: AOD })

    // ------------------------------------------------------------ status bar
    const st = L.status
    UI.createWidget(UI.widget.IMG_STATUS, { x: st.bt[0] - 2, y: st.bt[1] - 2, type: UI.system_status.DISCONNECT, src: 'images/status/bt_off.png', show_level: NORMAL })
    UI.createWidget(UI.widget.IMG_STATUS, { x: st.lock[0], y: st.lock[1], type: UI.system_status.LOCK, src: 'images/status/lock.png', show_level: NORMAL })
    UI.createWidget(UI.widget.IMG_STATUS, { x: st.dnd[0], y: st.dnd[1], type: UI.system_status.DISTURB, src: 'images/status/dnd.png', show_level: NORMAL })

    const stDigits = digits('st')
    for (const [k, type] of [['rise', UI.data_type.SUN_RISE], ['set', UI.data_type.SUN_SET]]) {
      UI.createWidget(UI.widget.TEXT_IMG, {
        x: st[k].x, y: st[k].y, w: st[k].w, h: FONTS.st.h,
        type, font_array: stDigits, dot_image: glyph('st', ':'), invalid_image: glyph('st', '--:--'),
        h_space: 0, align_h: UI.align.LEFT, show_level: NORMAL,
      })
    }

    // ------------------------------------------------------------ weekday row (Sunday first)
    UI.createWidget(UI.widget.IMG_WEEK, {
      x: L.week.x, y: L.week.y,
      week_en: range(7, (i) => 'images/week/' + i + '.png'),
      week_sc: range(7, (i) => 'images/week/' + i + '.png'),
      week_tc: range(7, (i) => 'images/week/' + i + '.png'),
      show_level: NORMAL,
    })

    // ------------------------------------------------------------ time
    const t = L.time
    const colon = glyph('time', ':')
    UI.createWidget(UI.widget.IMG_TIME, {
      hour_zero: 1, hour_startX: t.hx, hour_startY: t.hy, hour_array: digits('time'), hour_space: 0,
      hour_unit_en: colon, hour_unit_sc: colon, hour_unit_tc: colon, hour_align: UI.align.LEFT,
      minute_zero: 1, minute_follow: 1, minute_array: digits('time'), minute_space: 0, minute_align: UI.align.LEFT,
      second_zero: 1, second_startX: t.sx, second_startY: t.sy, second_array: digits('sec'), second_space: 0, second_align: UI.align.LEFT,
      am_x: t.ampmX, am_y: t.ampmY, am_en_path: 'images/time/am.png', am_sc_path: 'images/time/am.png', am_tc_path: 'images/time/am.png',
      pm_x: t.ampmX, pm_y: t.ampmY, pm_en_path: 'images/time/pm.png', pm_sc_path: 'images/time/pm.png', pm_tc_path: 'images/time/pm.png',
      show_level: NORMAL,
    })
    const aColon = glyph('aod', ':')
    UI.createWidget(UI.widget.IMG_TIME, {
      hour_zero: 1, hour_startX: L.aod.hx, hour_startY: L.aod.hy, hour_array: digits('aod'), hour_space: 0,
      hour_unit_en: aColon, hour_unit_sc: aColon, hour_unit_tc: aColon, hour_align: UI.align.LEFT,
      minute_zero: 1, minute_follow: 1, minute_array: digits('aod'), minute_space: 0, minute_align: UI.align.LEFT,
      show_level: AOD,
    })

    // ------------------------------------------------------------ weather + moon (system data)
    const w = L.weather
    UI.createWidget(UI.widget.IMG_LEVEL, {
      x: w.iconX, y: w.iconY, image_array: range(29, (i) => 'images/weather/' + i + '.png'), image_length: 29,
      type: UI.data_type.WEATHER_CURRENT, show_level: NORMAL,
    })
    const deg22 = glyph('m22u', '°')
    UI.createWidget(UI.widget.TEXT_IMG, {
      x: w.temp.x, y: w.temp.y, w: w.temp.w, h: FONTS.m22u.h,
      type: UI.data_type.WEATHER_CURRENT, font_array: digits('m22u'),
      negative_image: FONTS.m22u.minus || glyph('m22u', '-'), invalid_image: glyph('m22u', '--'),
      unit_en: deg22, unit_sc: deg22, unit_tc: deg22, imperial_unit_en: deg22, imperial_unit_sc: deg22, imperial_unit_tc: deg22,
      h_space: 0, align_h: UI.align.LEFT, show_level: NORMAL,
    })
    const deg12 = glyph('m12g', '°')
    for (const [k, type, align] of [['low', UI.data_type.WEATHER_LOW, UI.align.LEFT], ['high', UI.data_type.WEATHER_HIGH, UI.align.LEFT]]) {
      UI.createWidget(UI.widget.TEXT_IMG, {
        x: w[k].x, y: w[k].y, w: w[k].w, h: FONTS.m12g.h,
        type, font_array: digits('m12g'), negative_image: glyph('m12g', '-'), invalid_image: glyph('m12g', '--'),
        unit_en: deg12, unit_sc: deg12, unit_tc: deg12, imperial_unit_en: deg12, imperial_unit_sc: deg12, imperial_unit_tc: deg12,
        h_space: 0, align_h: align, show_level: NORMAL,
      })
    }
    UI.createWidget(UI.widget.IMG_LEVEL, {
      x: L.moon[0], y: L.moon[1], image_array: range(29, (i) => 'images/moon/' + i + '.png'), image_length: 29,
      type: UI.data_type.MOON, show_level: NORMAL,
    })

    // ------------------------------------------------------------ JS-drawn values
    const battIcon = UI.createWidget(UI.widget.IMG, { x: 0, y: st.batt.iconY, w: st.batt.iw, h: st.batt.ih, src: 'images/battery/20.png', show_level: NORMAL })
    const stepsIcon = UI.createWidget(UI.widget.IMG, { x: 0, y: L.steps.iconY, w: L.steps.icon, h: L.steps.icon, src: 'images/icon/steps.png', show_level: NORMAL })
    const hrIcon = UI.createWidget(UI.widget.IMG, { x: 0, y: L.hr.iconY, w: L.hr.icon, h: L.hr.icon, src: 'images/icon/hr.png', show_level: NORMAL })
    const lines = {
      batt: Line(4, NORMAL),
      date: Line(12, NORMAL),
      steps: Line(7, NORMAL),
      hr: Line(4, NORMAL),
      bpm: Line(1, NORMAL),
      stress: Line(3, NORMAL),
      pai: Line(8, NORMAL),
      cal: Line(5, NORMAL),
      sleep: Line(7, NORMAL),
      aodDate: Line(12, AOD),
    }

    // A sensor that is missing or not permitted must not stop the rest of the face.
    const make = (S) => {
      try {
        return new S()
      } catch (e) {
        return null
      }
    }
    const time = make(Time)
    const battery = make(Battery)
    const step = make(Step)
    const heart = make(HeartRate)
    const calorie = make(Calorie)
    const stress = make(Stress)
    const pai = make(Pai)
    const sleep = make(Sleep)

    const center = (line, segs, cx, base) => line.draw(segs, cx - measure(segs) / 2, base)

    function drawDate() {
      if (!time) return
      const y = time.getFullYear()
      const m = time.getMonth() // 1-12
      const d = time.getDate()
      const wd = time.getDay() // 1 = Monday
      lines.date.draw([['date', MONTHS[m - 1] + ' ' + d], ['dateG', ', ' + y]], L.date.x, L.date.base)
      center(lines.aodDate, [['aodDate', DAYS[wd - 1] + ', ' + MONTHS[m - 1] + ' ' + d]], L.aod.dateCx, L.aod.dateBase)
    }
    // Battery group is right-aligned to the design's right edge so "100%" never spills out.
    function drawBattery() {
      const v = Math.max(0, Math.min(100, Math.round(safe(() => battery.getCurrent(), 0))))
      const segs = [[v < 10 ? 'battR' : v < 25 ? 'battO' : 'batt', v + '%']]
      const x0 = st.batt.right - measure(segs) - st.batt.gap - st.batt.iw
      battIcon.setProperty(UI.prop.MORE, { x: Math.round(x0), y: st.batt.iconY, w: st.batt.iw, h: st.batt.ih, src: 'images/battery/' + Math.min(20, Math.max(0, Math.floor(v / 5))) + '.png' })
      lines.batt.draw(segs, x0 + st.batt.iw + st.batt.gap, st.batt.base)
    }
    function drawSteps() {
      const txt = fmtThousands(safe(() => step.getCurrent(), 0))
      const segs = [['m22', txt]]
      const total = L.steps.icon + L.steps.gap + measure(segs)
      const x0 = L.steps.cx - total / 2
      stepsIcon.setProperty(UI.prop.MORE, { x: Math.round(x0), y: L.steps.iconY, w: L.steps.icon, h: L.steps.icon, src: 'images/icon/steps.png' })
      lines.steps.draw(segs, x0 + L.steps.icon + L.steps.gap, L.steps.base)
    }
    function drawHeart() {
      const v = safe(() => heart.getLast(), 0)
      const segs = [['m32', v > 0 ? String(v) : '--']]
      const total = L.hr.icon + L.hr.gap + measure(segs) + L.hr.gap + L.hr.bpmW
      const x0 = L.hr.cx - total / 2
      hrIcon.setProperty(UI.prop.MORE, { x: Math.round(x0), y: L.hr.iconY, w: L.hr.icon, h: L.hr.icon, src: 'images/icon/hr.png' })
      const end = lines.hr.draw(segs, x0 + L.hr.icon + L.hr.gap, L.hr.base)
      lines.bpm.draw([['bpm', 'BPM']], end + L.hr.gap, L.hr.bpmBase)
    }
    function drawStress() {
      const v = safe(() => stress.getCurrent().value, 0)
      center(lines.stress, [['m17', v >= 1 && v <= 100 ? String(v) : '--']], L.stress.cx, L.stress.base)
    }
    function drawPai() {
      const d = safe(() => pai.getToday(), 0)
      const tot = safe(() => pai.getTotal(), 0)
      center(lines.pai, [['m17', String(Math.round(d))], ['m11', '/' + Math.round(tot)]], L.pai.cx, L.pai.base)
    }
    function drawCal() {
      center(lines.cal, [['m17', String(safe(() => calorie.getCurrent(), 0))]], L.cal.cx, L.cal.base)
    }
    function drawSleep() {
      safe(() => sleep.updateInfo(), 0)
      const mins = safe(() => sleep.getInfo().totalTime, 0)
      const segs = mins > 0
        ? [['m17', String(Math.floor(mins / 60))], ['m11', 'h '], ['m17', String(mins % 60)], ['m11', 'm']]
        : [['m17', '--']]
      center(lines.sleep, segs, L.sleep.cx, L.sleep.base)
    }
    function drawAll() {
      const fns = [drawBattery, drawDate, drawSteps, drawHeart, drawStress, drawPai, drawCal, drawSleep]
      for (let i = 0; i < fns.length; i++) {
        try {
          fns[i]()
        } catch (e) {
          console.log('draw failed: ' + e)
        }
      }
    }
    drawAll()

    safe(() => battery.onChange(drawBattery))
    safe(() => step.onChange(drawSteps))
    safe(() => heart.onLastChange(drawHeart))
    safe(() => calorie.onChange(drawCal))
    safe(() => stress.onChange(drawStress))
    safe(() => time.onPerDay(drawAll))
    safe(() => time.onPerMinute(() => {
      drawPai()
      drawSleep()
    }))

    UI.createWidget(UI.widget.WIDGET_DELEGATE, {
      resume_call: drawAll,
    })

    // ------------------------------------------------------------ tap zones -> built-in pages
    for (const z of L.clicks) {
      const type = UI.data_type[z.type]
      if (type === undefined) continue
      UI.createWidget(UI.widget.IMG_CLICK, { x: z.x, y: z.y, w: z.w, h: z.h, src: z.src, type, show_level: NORMAL })
    }
  },

  // The watch-face runtime calls build() (not initView) when the face is created.
  build() {
    this.initView()
  },

  onInit() {},
  onDestroy() {},
})
