# Formula Key · Liyue

> 🎯 Ditch hand‑written LaTeX. Input math formulas visually with a virtual keyboard.

Tap an existing math block or create a new one to bring up a calculator‑style math keyboard. Insert fractions, radicals, matrices, integrals, sums and other symbols with simple clicks. Changes are written back to your document in real‑time. Works on both desktop and mobile.

## What's new

**1.1.0-beta.9** · 2026-12-14

- New: support for the SiYuan 3.9 mobile formula sheet, letting you edit a formula directly in the sheet after tapping or creating a formula block.
- New: switch freely between the math keyboard and the system keyboard at the top of the formula sheet.
- New: clipboard paste and math menu entries in the formula sheet.
- New: confirm or close the formula sheet to save; cancel to discard changes.
- Improved: simplified the mobile settings page to keep only diagnostics and mobile usage notes.
- Improved: upgraded MathLive to 0.111.4.
- Improved: unified vector icons for the Shift and Backspace keycaps for more stable rendering.

📖 [Full changelog (CHANGELOG_en.md)](https://github.com/Clymer-git/siyuan-plugin-math-keyboard/blob/main/CHANGELOG_en.md)

## Features

- ✨ **Out‑of‑the‑box experience**: Keyboard pops up automatically when you select or create a math block. Zero configuration required.
- ⌨️ Click‑to‑insert support for fractions, radicals, subscripts/superscripts, sums, integrals and matrices. Placeholders automatically move to the next input spot.
- 🔄 **Two‑way real‑time sync between visual editor ↔ LaTeX source**. Seamlessly switch between the two editing modes.
- 📱 Supports SiYuan 3.9 mobile formula sheets, with free switching between the math keyboard and system keyboard. Confirm or close the sheet to save; cancel to discard changes.
- 🎨 Automatically adapts to SiYuan's light / dark theme.

## Compatibility

- SiYuan 3.9.0 or later
- Current beta: `1.1.0-beta.9`
- After installing a local beta package over an existing installation on mobile, restart the SiYuan app to load the new code. Disabling and re-enabling the plugin does not replace an app restart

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
