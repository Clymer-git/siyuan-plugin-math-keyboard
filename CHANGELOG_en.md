# Changelog

Chinese version: [CHANGELOG.md](CHANGELOG.md)

## 1.2.0 · 2026-12-28

- New: local formula recognition. On desktop, an OCR entry sits next to the keyboard toggle inside the formula editor; on mobile, the formula sheet header now offers "Math keyboard / Formula OCR / System keyboard" tabs. Choose, drop, or paste an image with Ctrl+V to convert it to LaTeX automatically.
- New: recognition results can be copied as LaTeX, written into the current formula for further editing, cleared from the current formula, or inserted as a new formula block. Images are used only for the current recognition and released when replaced, completed, rejected, or closed, with no image or history storage.
- New: bundled the Texo recognition model and inference runtime so recognition runs entirely on this device in a Web Worker, with no Python, external service, or runtime download.
- New: when an older formula component is still active after installing an update, the plugin now tells you to restart SiYuan instead of silently doing nothing.
- Improved: the OCR entry icon now matches the keyboard toggle icon in size and style; added desktop and mobile screenshots plus an explicit install / update notice.
- Improved: unified the desktop edit toolbar to undo, redo, and paste, reduced redraw flicker, and allowed reopening the keyboard by tapping the formula block or keyboard panel.
- Improved: unified Chinese and English UI wording so OCR entries, toolbar hints and error messages follow the active language.
- Improved: unloading the plugin now fully reverts every global patch and keyboard layout, and removes leftover formula containers so reloads no longer stack old and new instances.
- Improved: clarified the AGPL-3.0 licensing boundary of the bundled recognition model, with its full license text included in the package.
- Fixed: the mobile formula sheet observer now waits for DOM readiness before starting and removes its listener on unload.

## 1.1.0 · 2026-12-14

- New: support for the SiYuan 3.9 mobile formula sheet, letting you edit a formula directly in the sheet after tapping or creating a formula block.
- New: switch freely between the math keyboard and the system keyboard at the top of the formula sheet.
- New: clipboard paste and math menu entries in the formula sheet.
- New: confirm or close the formula sheet to save; cancel to discard changes.
- Improved: simplified the mobile settings page to keep only diagnostics and mobile usage notes.
- Improved: upgraded MathLive to 0.111.4.
- Improved: unified vector icons for the Shift and Backspace keycaps for more stable rendering.

## 1.0.0 · 2026-11-15

- First stable release: tapping or creating a formula block automatically opens the MathLive virtual keyboard, with visual input for fractions, radicals, scripts, integrals, sums, matrices and more.
- New: two-way real-time sync between the visual editor and LaTeX source, with desktop, mobile and light/dark theme support.
- Improved: new marketplace icon and the "Formula Key · Liyue" name.
- Fixed: the system IME and the math keyboard could appear together when creating a formula block.
- Fixed: the block menu could overlap the math keyboard and the formula editing panel.
