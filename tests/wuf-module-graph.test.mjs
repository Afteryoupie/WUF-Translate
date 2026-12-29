import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve, dirname, relative } from 'node:path';
import ts from 'typescript';

test('extension modules share dictionaries and all production imports survive store packaging', () => {
  const root = resolve(process.env.WUF_MODULE_ROOT || 'dist/wuf');
  if (root === resolve('dist/wuf-store')) {
    const manifest = JSON.parse(readFileSync(resolve(root, 'manifest.json'), 'utf8'));
    assert.ok(!Object.hasOwn(manifest, 'key'), 'Edge store manifest must omit key');
  }
  const graph = new Map();
  function visit(file) {
    if (graph.has(file)) return;
    assert.ok(!relative(root, file).startsWith('..'));
    const source = readFileSync(file, 'utf8');
    graph.set(file, source);
    for (const { fileName } of ts.preProcessFile(source).importedFiles) {
      assert.ok(fileName.startsWith('./'), fileName);
      visit(resolve(dirname(file), fileName));
    }
  }
  for (const entry of ['background.js', 'popup.js', 'options.js']) visit(resolve(root, entry));
  assert.ok(!graph.has(resolve(root, 'index.js')));
  if (!process.env.WUF_MODULE_ROOT) visit(resolve(root, 'index.js'));
  for (const marker of ['// wuf-src/i18n/locales.ts', '// node_modules/opencc-js/']) {
    const owners = [...graph].filter(([, source]) => source.includes(marker));
    assert.equal(owners.length, 1, marker + ' in ' + owners.map(([file]) => relative(root, file)));
  }
});
