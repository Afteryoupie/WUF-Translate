import test from 'node:test';
import assert from 'node:assert/strict';
import { ensureLocalLlamaServer, probeWatchdogEndpoint, switchLocalModel } from '../dist/wuf/index.js';

test('readiness shares identical work but isolates paths, credentials and management mode', async t => {
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    const path = new URL(url).pathname;
    calls.push([path, new Headers(init.headers).get('Authorization')]);
    return Response.json({ status: 'running' }, { status: path.startsWith('/b/') ? 403 : 200 });
  });
  for (const host of ['localhost', '127.0.0.1', '[::1]']) {
    calls.length = 0;
    const run = (path, apiKey = 'one', assumeWatchdog = false) =>
      ensureLocalLlamaServer('http://' + host + ':9900/' + path + '/v1', '', { apiKey, assumeWatchdog });
    const results = await Promise.allSettled([run('a'), run('a'), run('b'), run('a', 'two'), run('a', 'one', true)]);
    assert.equal(results[2].reason?.status, 403);
    assert.deepEqual(calls, [['/a/v1/models', 'Bearer one'], ['/b/v1/models', 'Bearer one'],
      ['/a/v1/models', 'Bearer two'], ['/api/status', 'Bearer one']]);
  }
});

test('Watchdog status, wake and both switch paths consistently use the configured credential', async t => {
  const base = 'http://localhost:8080/v1';
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    const path = new URL(url).pathname;
    calls.push([path, new Headers(init.headers).get('Authorization')]);
    return Response.json(path === '/api/status' ? { status: 'sleeping' } : { status: 'ok', state: 'running' });
  });
  for (const apiKey of ['', '  token  ']) {
    calls.length = 0;
    await probeWatchdogEndpoint(base, { apiKey });
    await ensureLocalLlamaServer(base, '', { apiKey });
    await ensureLocalLlamaServer(base, 'model', { apiKey });
    await switchLocalModel(base, 'model', { apiKey });
    assert.deepEqual(calls, ['status','status','wake','status','switch','switch'].map(action =>
      ['/api/' + action, apiKey ? 'Bearer token' : null]));
  }
});

test('background never forwards stored credentials to an override endpoint', async t => {
  const { handleRuntimeMessage, DEFAULT_SETTINGS } = await import('../dist/wuf/index.js');
  const settings = structuredClone(DEFAULT_SETTINGS);
  settings.providers.local.baseUrl = 'http://localhost:8080/v1';
  const original = globalThis.chrome;
  t.after(() => { globalThis.chrome = original; });
  globalThis.chrome = { storage: {
    sync: { get: async () => ({ wufSettings: settings }) },
    local: { get: async () => ({ wufSecrets: { providerApiKeys: { local: 'fixture' } } }) },
  } };
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (_, init) => {
    calls.push(new Headers(init.headers).get('Authorization'));
    return Response.json({ status: 'running', current_model_id: 'active' });
  });
  for (const type of ['wuf:probe-watchdog', 'wuf:wake-watchdog', 'wuf:switch-local-model']) {
    for (const baseUrl of [undefined, 'http://127.0.0.1:8080/v1', 'http://localhost:8080/other']) {
      calls.length = 0;
      const result = await handleRuntimeMessage({ type, baseUrl, model: 'active' });
      assert.equal(result.ok, true, JSON.stringify(result));
      assert.deepEqual(calls, Array(type === 'wuf:probe-watchdog' ? 1 : 2).fill(baseUrl ? null : 'Bearer fixture'));
    }
  }
});
