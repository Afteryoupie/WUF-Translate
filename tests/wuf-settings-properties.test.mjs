import test from 'node:test';
import assert from 'node:assert/strict';
import { saveSettingsAndSecrets as save, importSanitizedSettings as restore, exportSanitizedSettings as backup,
  clearAllSettings as reset, loadSettingsSnapshot, DEFAULT_SETTINGS, sanitizeWufSettings } from '../dist/wuf/index.js';

function fixture(t) {
  const original = globalThis.chrome;
  t.after(() => { globalThis.chrome = original; });
  const area = () => {
    let data = {};
    return {
      get: async () => structuredClone(data),
      set: async patch => Object.assign(data, structuredClone(patch)),
      clear: async () => { data = {}; },
    };
  };
  const storage = {sync: area(), local: area()};
  globalThis.chrome = { storage };
  return storage;
}

test('overlapping saves and imports preserve independent changes in submission order', async t => {
  fixture(t);
  const actions = [
    () => save({ providers: { local: { model: 'model-A' } } }, { local: 'key-A' }),
    () => save({ providers: { local: { temperature: 0.7 } } }, { online: 'key-B' }),
    () => restore({ webpage: {targetLanguage: 'fr'} }),
  ];
  for (const order of ['012','021','102','120','201','210']) {
    await reset();
    await Promise.all([...order].map(i => actions[i]()));
    const {savedSettings, apiKeys} = await loadSettingsSnapshot();
    assert.equal(savedSettings.providers.local.model, 'model-A', order);
    assert.equal(savedSettings.providers.local.temperature, 0.7);
    assert.equal(savedSettings.webpage.targetLanguage, 'fr');
    assert.deepEqual(apiKeys, {local:'key-A', online:'key-B'});
  }
});

test('reset wins over preceding writes and one failed write does not block later saves', async t => {
  const storage = fixture(t);
  await Promise.all([save({uiLocale:'de'}, {local:'fixture'}), reset()]);
  assert.deepEqual(await backup(), DEFAULT_SETTINGS);
  assert.equal((await loadSettingsSnapshot()).apiKeys.local, '');
  const write = storage.sync.set;
  storage.sync.set = async () => { throw new Error('storage failure'); };
  await assert.rejects(save({uiLocale:'fr'}), /storage failure/);
  storage.sync.set = write;
  assert.equal((await save({uiLocale:'ja'})).savedSettings.uiLocale, 'ja');
});

test('settings round trips are idempotent and omit credential fields from legacy inputs', async t => {
  fixture(t);
  for (const theme of ['dark','light','system']) for (const value of [null, 0, 1.2, 99]) {
    const raw = { theme, apiKey:'secret-field', providerApiKeys:{local:'secret-field'},
      providers:{local:{apiKey:'secret-field', temperature:value}}, webpage:{autoTranslateHosts:['A.test','a.test']} };
    await restore(raw);
    const exported = await backup();
    assert.ok(!JSON.stringify(exported).includes('secret-field'));
    assert.deepEqual(sanitizeWufSettings(exported).settings, exported);
    await restore(JSON.parse(JSON.stringify(exported)));
    assert.deepEqual(await backup(), exported);
  }
});

test('an export between two saves captures exactly the earlier settings', async t => {
  fixture(t);
  for (const [first, second] of [['de', 'fr'], ['ja', 'ko']]) {
    const [, snapshot] = await Promise.all([save({uiLocale:first}), backup(), save({uiLocale:second})]);
    assert.equal(snapshot.uiLocale, first);
    assert.equal((await backup()).uiLocale, second);
  }
});
