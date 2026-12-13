const KEYCAP_ICONS = {
    shift: `<path d="M12 20V5M6.5 10.5 12 5l5.5 5.5M7 20h10" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>`,
    backspace: `<path d="M20 5H9l-6 7 6 7h11a1 1 0 0 0 1-1V6a1 1 0 0 0-1-1ZM17 9l-6 6M11 9l6 6" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>`,
};

export function patchKeycapIcons(container: HTMLElement) {
    container.querySelectorAll("svg.svg-glyph > use").forEach(use => {
        const href = use.getAttribute("xlink:href") || use.getAttribute("href") || "";
        const kind = href === "#svg-shift"
            ? "shift"
            : href === "#svg-delete-backward"
                ? "backspace"
                : null;
        if (!kind) {
            return;
        }
        const svg = use.parentElement;
        if (!svg) {
            return;
        }
        svg.setAttribute("viewBox", "0 0 24 24");
        svg.setAttribute("data-mk-icon", kind);
        svg.innerHTML = KEYCAP_ICONS[kind];
    });
}
