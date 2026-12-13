import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import { buildSync } from 'esbuild';

const boot = readFileSync('dist/wuf/theme-init.js', 'utf8');
const moduleCopy = buildSync({ entryPoints: ['wuf-src/ui/theme-init.ts'], bundle: true,
  format: 'iife', globalName: 'theme', write: false }).outputFiles[0].text;

function page(cached, dark) {
  const attrs = new Map();
  const media = Object.assign(new EventTarget(), { matches: dark });
  let reads = 0;
  const { promise, resolve } = Promise.withResolvers();
  const context = vm.createContext({
    window: {}, matchMedia: () => media,
    document: { documentElement: { setAttribute: (k,v) => attrs.set(k,v), removeAttribute: k => attrs.delete(k) } },
    localStorage: { getItem: () => cached, setItem: (_, value) => { cached = value; } },
    chrome: { storage: { sync: { get: () => { reads++; return promise; } } } },
  });
  vm.runInContext(boot, context);
  vm.runInContext(moduleCopy, context);
  return { attrs, media, reads, theme: context.theme, cache: () => cached,
    finish: saved => { resolve({ wufSettings: { theme: saved } }); return context.window.__wufThemeReady; } };
}

test('classic and module scripts share one settings read and late storage cannot overwrite edits', async () => {
  for (const cached of [null, 'system', 'light', 'dark']) for (const choice of ['light', 'dark']) {
    const p = page(cached, false);
    p.theme.applyThemeMode(choice);
    await p.finish(choice === 'dark' ? 'light' : 'dark');
    assert.equal(p.attrs.get('data-theme'), choice);
    assert.equal(p.cache(), choice);
    assert.equal(p.reads, 1);
    assert.equal(p.attrs.has('data-theme-pending'), false);
  }
});

test('only system modes follow live OS changes, including after explicit user overrides', async () => {
  for (const initial of [true, false]) for (const mode of ['system', 'auto', 'dark', 'light']) {
    const p = page(null, initial);
    await p.finish(mode);
    for (const selected of [mode, 'light', 'system', 'dark', 'auto']) {
      p.theme.applyThemeMode(selected);
      for (const dark of [!initial, initial]) {
        p.media.matches = dark;
        p.media.dispatchEvent(new Event('change'));
        const fixed = selected === 'dark' || selected === 'light';
        assert.equal(p.attrs.get('data-theme'), fixed ? selected : dark ? 'dark' : 'light');
        assert.equal(p.cache(), fixed ? selected : 'system');
      }
    }
  }
});
