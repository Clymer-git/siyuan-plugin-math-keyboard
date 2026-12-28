import test from "node:test";
import assert from "node:assert/strict";
import { createSessionScope } from "../src/session-scope.ts";

test("SessionScope 关闭后取消定时器并断开观察资源", async () => {
    globalThis.window = {setTimeout, clearTimeout};
    const scope = createSessionScope();
    let fired = 0;
    let disconnected = 0;
    scope.later(() => { fired++; }, 15);
    scope.observe({disconnect() { disconnected++; }});
    assert.deepEqual(scope.stats(), {active: true, timers: 1, resources: 1});
    scope.dispose();
    assert.deepEqual(scope.stats(), {active: false, timers: 0, resources: 0});
    await new Promise(resolve => setTimeout(resolve, 30));
    assert.equal(fired, 0);
    assert.equal(disconnected, 1);
    delete globalThis.window;
});
