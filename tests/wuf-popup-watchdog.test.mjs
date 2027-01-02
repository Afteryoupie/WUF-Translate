import test from 'node:test';
import assert from 'node:assert/strict';
import { initPopup } from '../dist/wuf/popup.js';

for (const engine of ['openai-compat-local', 'google-translate']) {
  test(`open popup updates Watchdog after translation with ${engine}`, async t => {
    const local = engine === 'openai-compat-local';
    const status = {};
    const elements = {
      'wuf-popup-root': {},
      'wuf-btn-translate-webpage': { dataset: {}, addEventListener() {} },
      'wuf-translate-label': {},
      'wuf-status-text': status,
      'wuf-watchdog-guide-row': {},
    };
    let poll, probes = 0;
    const page = { ok: true, translating: false, translated: false };
    const globals = {
      document: {
        documentElement: {}, getElementById: id => elements[id] ?? null,
        querySelector: () => null, querySelectorAll: () => [],
      },
      chrome: {
        tabs: { query: async () => [{ id: 1 }], sendMessage: async () => page },
        runtime: { sendMessage: async ({ type }) => {
          if (type === 'wuf:get-settings') return { ok: true, data: { savedSettings: {
            uiLocale: 'zh-TW', webpage: { engine }, providers: { local: { baseUrl: 'http://localhost:8080' } },
          } } };
          assert.equal(type, 'wuf:probe-watchdog');
          probes++;
          return { ok: true, data: { state: page.translated ? 'running' : 'offline', currentModel: 'Riva' } };
        } },
      },
      addEventListener() {},
      setInterval(fn) { poll = fn; },
    };
    for (const [key, value] of Object.entries(globals)) {
      const original = Object.getOwnPropertyDescriptor(globalThis, key);
      t.after(() => original ? Object.defineProperty(globalThis, key, original) : delete globalThis[key]);
      Object.defineProperty(globalThis, key, { configurable: true, value });
    }
    await initPopup();
    const tick = async () => { poll(); await new Promise(resolve => setImmediate(resolve)); };
    if (local) assert.equal(status.textContent, '離線');
    page.translating = true;
    await tick();
    await tick();
    assert.equal(probes, local ? 1 : 0);
    page.translating = false;
    page.translated = true;
    await tick();
    if (local) {
      assert.match(status.textContent, /推論就緒.*Riva/);
      assert.equal(elements['wuf-watchdog-guide-row'].hidden, true);
    }
    await tick();
    assert.equal(probes, local ? 2 : 0);
    // A fast translation can finish entirely between two polls.
    page.translated = false;
    await tick();
    page.translated = true;
    await tick();
    assert.equal(probes, local ? 3 : 0);
  });
}
