# Formula Key · Liyue

> **Install / update notice:** After installing an update over an existing installation on PC or mobile, if an older formula component is still active, fully restart the SiYuan client to load the new code. Disabling and re-enabling the plugin does not replace a client restart. The plugin detects this state and shows a restart prompt.

> 🎯 Ditch hand‑written LaTeX. Input math formulas visually with a virtual keyboard.

Tap an existing math block or create a new one to bring up a calculator‑style math keyboard. Insert fractions, radicals, matrices, integrals, sums and other symbols with simple clicks. Changes are written back to your document in real‑time. Works on both desktop and mobile.

## What's new

**1.2.2** · 2026-12-29

- New: rendered preview / source view switching in the mobile formula sheet. Each time the sheet opens it starts in rendered preview; switch to source view to edit directly with the system keyboard, and switching back syncs the content automatically. With the system keyboard active, you can also type directly in the rendered preview; the native icon bar moves into the input toolbar and is restored when the sheet closes.
- New: a slider right inside the formula OCR panel adjusts the recognition length limit (default 512, range 128–1024; also available in Advanced OCR settings). Drag right when long formulas are cut off; larger values take longer. Recognition can be cancelled at any time and stops automatically on timeout.
- Improved: images are checked for file type and an 8 MB size limit before recognition, and empty results are no longer written into the formula. Desktop menus and the recognition entry now close on a second click.
- Improved: lowered the minimum required SiYuan version to 3.8.12 so older clients can install the plugin.

📖 [Full changelog (CHANGELOG_en.md)](https://github.com/Clymer-git/siyuan-plugin-math-keyboard/blob/main/CHANGELOG_en.md)

## Features

- ✨ **Out‑of‑the‑box experience**: Keyboard pops up automatically when you select or create a math block. Zero configuration required.
- ⌨️ Click‑to‑insert support for fractions, radicals, subscripts/superscripts, sums, integrals and matrices. Placeholders automatically move to the next input spot.
- 🔄 **Two‑way real‑time sync between visual editor ↔ LaTeX source**. Seamlessly switch between the two editing modes.
- 📱 Supports SiYuan 3.8.12+ mobile formula sheets with Math keyboard / Formula OCR / System keyboard tabs, plus rendered preview / source view switching. Confirm or close the sheet to save; cancel to discard changes.
- 🎨 Automatically adapts to SiYuan's light / dark theme.

## Screenshots

### Desktop

| Math keyboard | Formula OCR |
| --- | --- |
| ![Desktop math keyboard](docs/images/desktop-keyboard.png) | ![Desktop formula OCR](docs/images/desktop-ocr.png) |

### Mobile

| Math keyboard | Formula OCR |
| --- | --- |
| ![Mobile math keyboard](docs/images/mobile-keyboard.png) | ![Mobile formula OCR](docs/images/mobile-ocr.png) |

## Compatibility

- SiYuan 3.8.12 or later
- Current version: `1.2.2-beta.3` (local beta)

## Formula OCR

> **Accuracy notice (please read first):** This plugin uses a lightweight on-device OCR model. It works well on clean, standard single-line formulas (such as basic fractions, superscripts/subscripts, and simple integrals or sums), but **performs poorly on complex multi-line formulas, large matrices or piecewise functions, deeply nested fractions/scripts, and handwritten, blurry, or cluttered images** — expect misread symbols, broken structures, or missing parts. Always review the recognized formula and use the math keyboard to correct or clear and re-enter it when needed.

- On PC, open Formula OCR next to the keyboard toggle and choose, drop, or paste an image. On mobile, use the Math keyboard / Formula OCR / System keyboard tabs and upload a formula screenshot from the device. Recognized LaTeX fills the current formula automatically; copy it, return to the keyboard for adjustments, or clear the current formula.
- Tips for better results: if a long formula is only partially recognized, drag the **Recognition length limit** slider to the right and try again. Cropping the image to just the target formula and keeping it sharp with a clean background also improves accuracy.
- The plugin bundles the Texo FP32 ONNX model (about 80 MB), tokenizer, and Transformers.js runtime. Recognition runs locally in a Web Worker on PC and mobile with no Python, external service, model directory configuration, or runtime download.
- Images are used only for the current recognition and are released when replaced, completed, rejected, or closed. No images, Base64 data, or recognition history is saved.

## Links

- Repository: https://github.com/Clymer-git/siyuan-plugin-math-keyboard
- Author: [Clymer-git](https://github.com/Clymer-git)

## Build

```bash
npm install
npm run build   # outputs dist/ and package.zip
```

## Acknowledgements

- Plugin template: https://github.com/siyuan-note/plugin-sample-vite-svelte
- MathLive: https://github.com/arnog/mathlive
- Texo model and web inference implementation (AGPL-3.0): https://github.com/alephpi/Texo and https://github.com/alephpi/Texo-web
- Transformers.js: https://github.com/huggingface/transformers.js
- image-js: https://github.com/image-js/image-js

### License notice

The plugin code itself is licensed under the MIT License (see [LICENSE](LICENSE)). The bundled Texo formula recognition model and Texo-web inference implementation are licensed under **AGPL-3.0**, with the full license text included at `models/texo/LICENSE`. When distributing or using the bundled recognition feature, please also comply with the AGPL-3.0 terms of that component.
