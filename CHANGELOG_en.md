# Changelog

Chinese version: [CHANGELOG.md](CHANGELOG.md)

## 1.2.2 · 2026-12-29

- New: rendered preview / source view switching in the mobile formula sheet. Each time the sheet opens it starts in rendered preview; switch to source view to edit directly with the system keyboard, and switching back syncs the content automatically. With the system keyboard active, you can also type directly in the rendered preview; the native icon bar moves into the input toolbar and is restored when the sheet closes.
- New: a slider right inside the formula OCR panel adjusts the recognition length limit (default 512, range 128–1024; also available in Advanced OCR settings). Drag right when long formulas are cut off; larger values take longer. Recognition can be cancelled at any time and stops automatically on timeout.
- Improved: images are checked for file type and an 8 MB size limit before recognition, and empty results are no longer written into the formula. Desktop menus and the recognition entry now close on a second click.
- Improved: lowered the minimum required SiYuan version to 3.8.12 so older clients can install the plugin.

## 1.2.0 · 2026-12-28

- New: local formula recognition. On desktop, tap the recognition icon next to the keyboard toggle inside the formula editor; on mobile, choose "Formula OCR" at the top of the formula sheet. Choose, drop, or paste a formula screenshot to convert it to LaTeX automatically. The recognized LaTeX fills the current formula; copy it, return to the keyboard for further editing, or clear the current formula. Recognition runs entirely on this device with no internet connection or extra setup, and images are released right after use with no history saved.
- Improved: unified Chinese and English UI wording so button hints and error messages follow the active language. Disabling the plugin now cleans up more thoroughly so re-enabling it is more reliable.
- Improved: after installing an update, if an older formula component is still active, the plugin clearly tells you to restart SiYuan.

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
