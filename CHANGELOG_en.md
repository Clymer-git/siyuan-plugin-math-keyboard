# Changelog

Chinese version: [CHANGELOG.md](CHANGELOG.md)

## 1.2.0-beta.33 · 2026-12-28

- Improved: the Formula OCR entry icon now matches the keyboard toggle icon in size and style.
- Improved: recognition results offer a "Clear current formula" action, with clear feedback when inserting a formula block or clearing the current formula.
- Fixed: mobile formula sheet observer now waits for DOM readiness before starting and removes its listener on unload.
- Improved: added desktop and mobile screenshots plus an explicit install / update notice, and surfaced the latest changes at the top of the README.

## 1.2.0-beta.26 · 2026-12-27

- New: when an older formula component is still active after installing an update, the plugin now tells you to restart SiYuan instead of silently doing nothing.
- Improved: unloading the plugin now fully reverts every global patch (textarea select, formula block pointerdown, block menu, IME guard) and the global keyboard layouts, and removes leftover formula containers so reloads no longer stack old and new instances.
- Improved: the component self-check is now read-only and no longer writes a runtime mark file, while keeping the restart prompt.

## 1.2.0-beta.25 · 2026-12-27

- New: local formula recognition. On desktop, an OCR entry sits next to the keyboard toggle inside the formula editor; on mobile, switch between "Math keyboard / Formula OCR / System keyboard". Choose, drop, or paste an image with Ctrl+V to convert it to LaTeX automatically.
- New: recognition results can be copied as LaTeX, written into the current formula for further editing, or inserted as a new formula block. Images are used only for the current recognition and released when replaced, completed, rejected, or closed, with no image or history storage.
- Improved: bundled the Texo recognition model and inference runtime so recognition runs entirely on this device, with no Python, external service, or runtime download.
- Improved: unified the desktop edit toolbar to undo, redo, and paste, reduced redraw flicker, and allowed reopening the keyboard by tapping the formula block or keyboard panel.
- Improved: unified Chinese and English UI wording so OCR entries and error messages follow the active language.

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
