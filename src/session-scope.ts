export interface SessionScope {
    later: (callback: () => void, delayMs: number) => number;
    observe: <T extends {disconnect: () => void}>(observer: T) => T;
    addCleanup: (cleanup: () => void) => void;
    dispose: () => void;
    stats: () => {active: boolean; timers: number; resources: number};
}

export function createSessionScope(): SessionScope {
    let active = true;
    const timers = new Set<number>();
    const disposers = new Set<() => void>();
    return {
        later(callback, delayMs) {
            if (!active) return -1;
            const id = window.setTimeout(() => {
                timers.delete(id);
                if (active) callback();
            }, delayMs);
            timers.add(id);
            return id;
        },
        observe(observer) {
            if (!active) {
                observer.disconnect();
                return observer;
            }
            disposers.add(() => observer.disconnect());
            return observer;
        },
        addCleanup(cleanup) {
            if (!active) cleanup();
            else disposers.add(cleanup);
        },
        dispose() {
            if (!active) return;
            active = false;
            for (const id of timers) window.clearTimeout(id);
            timers.clear();
            const pending = Array.from(disposers);
            disposers.clear();
            for (const dispose of pending) {
                try { dispose(); } catch {}
            }
        },
        stats() {
            return {active, timers: timers.size, resources: disposers.size};
        },
    };
}
