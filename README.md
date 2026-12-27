# Formula Key · Liyue

> 🎯 Ditch hand‑written LaTeX. Input math formulas visually with a virtual keyboard.

Tap an existing math block or create a new one to bring up a calculator‑style math keyboard. Insert fractions, radicals, matrices, integrals, sums and other symbols with simple clicks. Changes are written back to your document in real‑time. Works on both desktop and mobile.

## What's new

**1.2.0-beta.26** · 2026-12-27

- New: if an older formula component is still active after installing an update, the plugin now tells you to restart SiYuan.
- Improved: unloading the plugin fully reverts every global patch and keyboard layout, and removes leftover formula containers so reloads no longer stack old and new instances.
- New: local formula recognition. Choose, drop, or paste an image; copy the LaTeX, write it into the current formula, or insert it as a formula block. Images are used only for the current recognition.
- Improved: bundled the Texo recognition model and inference runtime so recognition runs entirely on this device, with no Python, external service, or runtime download.
- Improved: unified the desktop edit toolbar to undo, redo, and paste, reduced redraw flicker, and unified Chinese and English UI wording.

📖 [Full changelog (CHANGELOG_en.md)](https://github.com/Clymer-git/siyuan-plugin-math-keyboard/blob/main/CHANGELOG_en.md)

## Features

- ✨ **Out‑of‑the‑box experience**: Keyboard pops up automatically when you select or create a math block. Zero configuration required.
- ⌨️ Click‑to‑insert support for fractions, radicals, subscripts/superscripts, sums, integrals and matrices. Placeholders automatically move to the next input spot.
- 🔄 **Two‑way real‑time sync between visual editor ↔ LaTeX source**. Seamlessly switch between the two editing modes.
- 📱 Supports SiYuan 3.9 mobile formula sheets, with free switching between the math keyboard and system keyboard. Confirm or close the sheet to save; cancel to discard changes.
- 🎨 Automatically adapts to SiYuan's light / dark theme.

## Compatibility

- SiYuan 3.9.0 or later
- Current beta: `1.2.0-beta.26`
- After installing a local beta package over an existing installation on mobile, restart the SiYuan app to load the new code. Disabling and re-enabling the plugin does not replace an app restart

## Formula OCR

- On PC, open Formula OCR next to the keyboard toggle and choose, drop, or paste an image. On mobile, use the Math keyboard / Formula OCR / System keyboard tabs and upload a formula screenshot from the device. Results can be written into the current formula before returning to the keyboard for adjustments.
- The plugin bundles the Texo FP32 ONNX model (about 80 MB), tokenizer, and Transformers.js runtime. Recognition runs locally in a Web Worker on PC and mobile with no Python, external service, model directory configuration, or runtime download.
- Recognition results can be edited, previewed, copied as LaTeX, and inserted as formula blocks.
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
