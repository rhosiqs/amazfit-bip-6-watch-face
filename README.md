# Night Ledger — Amazfit Bip 6 watch face

<p align="center">
  <a href="app.json"><img alt="version" src="https://img.shields.io/badge/dynamic/json?url=https%3A%2F%2Fraw.githubusercontent.com%2Frhosiqs%2Famazfit-bip-6-watch-face%2Fmain%2Fapp.json&query=%24.app.version.name&label=version&color=007ec6"></a>
  <a href="LICENSE"><img alt="license" src="https://img.shields.io/badge/license-GPL--3.0-4c1"></a>
</p>

Custom Zepp OS watch face for the Amazfit Bip 6 (Zepp OS 5, API_LEVEL 4.2, 390×450, corner radius 86).
The design lives in Claude Design (canvas "Bip 6 watch face", artboards **Main**, **AOD**, **Taps**);
`design/main.html` and `design/aod.html` are copies of those artboards that the asset generator measures.

| Main (simulated from the real assets) | AOD |
| --- | --- |
| ![main](docs/sim-main.png) | ![aod](docs/sim-aod.png) |

## What is on the face

- Status bar: Bluetooth (blue; red badge when disconnected), lock and Do Not Disturb (dim grey, lit when on), battery (green, orange below 25 %, red below 10 %).
- Sky row above the date: weather now | high / low | sunrise / sunset. Moon phase sits above the seconds.
- Date with year, Sunday-first weekday row with today highlighted.
- Time with seconds and AM/PM (AM/PM hides itself when the watch is set to 24-hour).
- Steps, heart rate, stress, PAI today / this week, calories, sleep duration.
- AOD: time and "Wed, Dec 16" only.

## Tap targets

Every data tile is an `IMG_CLICK` widget whose `type` tells the system which built-in page to open
([data_type list](https://github.com/zepp-health/zeppos-docs/blob/main/docs/watchface/api/hmUI/widget/data_type.mdx)).
Zepp does not document which types actually open a page on each model, so the last column needs a check on the watch.

| Tap area | `data_type` | Expected page | Confidence |
| --- | --- | --- | --- |
| Steps | `STEP` | Activity / steps | Common on Zepp OS faces |
| Heart rate | `HEART` | Heart rate | Common |
| Stress | `STRESS` | Stress | Documented example |
| PAI | `PAI_WEEKLY` | PAI | Likely; some firmwares ignore it |
| Calories | `CAL` | Activity | Common |
| Sleep | `SLEEP` | Sleep | Needs on-watch test |
| Weather (now + high/low columns) | `WEATHER_CURRENT` | Weather | Common |
| Moon (44×44 around the icon) | `MOON` | Weather / moon | Needs on-watch test |
| Battery | `BATTERY` | Battery | Common |
| Sunrise / sunset column | `SUN_RISE` | Weather / sun | Needs on-watch test |
| BT / lock / DND icons, date, time | none | — | Zepp OS has no jump type for these |

## Install on the watch (needs your phone once)

1. **Zepp app → Profile → Settings → About**, tap the Zepp logo 7 times. "Developer Mode" appears under Profile.
2. On a computer with Node.js 18+: `npm i -g @zeppos/zeus-cli`, then in this folder `npm install`, `zeus login` (signs in with your Zepp account in the browser), `zeus preview`, choose **Amazfit Bip 6**. A QR code is printed.
3. **Zepp app → Profile → Developer Mode → Scan**, scan the QR code. The face installs and becomes active on the watch.

The prebuilt package (`.zab`) from `zeus build` is attached to the pull request / project files, but the Zepp app only
installs developer builds through the QR code from `zeus preview`, so step 2 is still needed.

## Development

```bash
npm install
node tools/render-assets.cjs   # re-measure design/*.html, regenerate assets/ and watchface/generated.js
node tools/simulate.cjs        # offline render of the face -> docs/sim-*.png, compare with design
zeus build                     # dist/*.zab
node tools/check-package.cjs dist/<file>.zab   # run before every store upload
```

`tools/render-assets.cjs` and `tools/simulate.cjs` need Playwright with Chromium and access to Google Fonts.

How it is built:

- `assets/bip6/images/bg.png` is the Main artboard with every changing element hidden, so tiles, labels and fixed icons are pixel-identical to the design.
- Text is drawn from glyph images rendered in the design's own fonts (Nunito for the time, Inter, IBM Plex Mono), sizes, colors and horizontal squeeze.
- System-bound widgets show time, weekday, status icons, sunrise/sunset, weather and moon phase, so they update without app code.
- A small glyph-text engine in `watchface/index.js` draws values whose layout the system widgets cannot reproduce (centered icon + number groups, `8,432`, `45/112`, `7h 32m`, dates, battery right-aligned), using `@zos/sensor` and refreshing on sensor events, every minute, at midnight and when the face resumes.

Known limits:

- Weather numbers are system widgets at fixed positions matching the design; a current temperature of −10 °C or colder next to a two-digit low would crowd the "/ low" text.
- `zeus build` picks the image format from the chip name in Zepp's device list (`upload-cdn.zepp.com`, cached in `~/.zepp/.zeus_devices`); the Bip 6 is `ZPS`. Never hand-write that cache: an unknown chip name silently produces images the store review shows as slanted stripes (this is why 1.0.6 was rejected). `tools/check-package.cjs` catches it.

## License

Copyright (C) 2026 rhosiqs. Licensed under the GNU General Public License v3.0 (`GPL-3.0-only`), see [LICENSE](LICENSE).
Icons (Lucide, ISC/MIT) and fonts used to render the glyph images (OFL 1.1) keep their own licenses, see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
