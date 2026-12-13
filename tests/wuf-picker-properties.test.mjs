import test from 'node:test';
import assert from 'node:assert/strict';
import { bindLocalModelPicker, resolveSavedModelId } from '../dist/wuf/index.js';

class Control extends EventTarget {
  value = '';
  hidden = false;
  disabled = false;
  options = [];
}

function picker(baseUrl, apiKey, override = false) {
  const input = new Control(), select = new Control(), refresh = new Control();
  const status = new Control(), clear = new Control();
  input.value = 'saved';
  const update = bindLocalModelPicker({
    baseUrl, apiKey, input, select, t: key => key, getProviderType: () => 'local',
    ...override ? {} : { refresh, status, clear },
  });
  return { update, input, select, refresh, status, clear };
}

function endpoint() {
  const baseUrl = new Control(), apiKey = new Control();
  baseUrl.value = 'https://models.example/v1';
  apiKey.value = 'first';
  return { baseUrl, apiKey };
}

test('catalog snapshots are discarded after endpoint or credential edits, including before blur', async t => {
  for (const field of ['baseUrl', 'apiKey']) for (const ok of [true, false]) {
    const controls = endpoint();
    const p = picker(controls.baseUrl, controls.apiKey);
    const mock = t.mock.method(globalThis, 'fetch', async () =>
      Response.json({ data: [{ id: 'obsolete' }] }, { status: ok ? 200 : 403 }));
    const pending = p.update();
    controls[field].value += 'edited';
    controls[field].dispatchEvent(new Event('input'));
    await pending;
    assert.deepEqual(p.select.options, []);
    assert.equal(p.input.value, 'saved');
    assert.equal(p.status.textContent, '');
    assert.equal(p.refresh.disabled, false);
    mock.mock.restore();
  }
});

test('local, page and subtitle controls share one pending catalog per credential and retry after settlement', async t => {
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (_, init) => {
    const auth = init.headers.Authorization;
    calls.push(auth);
    return Response.json({ data: [{ id: auth === 'Bearer first' ? 'A' : 'B' }] });
  });
  for (const count of [1, 2, 3]) {
    calls.length = 0;
    const { baseUrl, apiKey } = endpoint();
    const group = Array.from({length: count}, (_, i) => picker(baseUrl, apiKey, i > 0));
    const old = group.map(p => p.update());
    apiKey.value = 'second';
    await Promise.all([...old, ...group.map(p => p.update())]);
    assert.deepEqual(calls, ['Bearer first', 'Bearer second']);
    for (const p of group) assert.deepEqual(p.select.options.map(o => o.value), ['', 'B', 'saved']);
    await group[0].update();
    assert.equal(calls.length, 3);
  }
});

test('exact Watchdog IDs take precedence over other models’ aliases in either order', () => {
  for (const id of ['org/model', 'Model', '/path/model.gguf']) {
    const exact = { id, fromWatchdog: true };
    const other = { id: 'other', aliases: [id], fromWatchdog: true };
    for (const models of [[exact, other], [other, exact]]) {
      assert.deepEqual(resolveSavedModelId(id, models), { resolved: id, normalizedFromAlias: false });
    }
  }
});

test('only the newest refresh owns the lock and a later user edit always wins', async t => {
  const responses = [];
  t.mock.method(globalThis, 'fetch', () => new Promise(resolve => responses.push(resolve)));
  for (const order of [[0, 1], [1, 0]]) for (const outcomes of [0, 1, 2, 3]) {
    for (const edit of ['none', 'input', 'select', 'clear']) {
      responses.length = 0;
      const { baseUrl, apiKey } = endpoint();
      const p = picker(baseUrl, apiKey);
      const old = p.update();
      baseUrl.value = 'https://second.example/v1';
      const current = p.update();
      if (edit === 'input') {
        p.input.value = 'typed';
        p.input.dispatchEvent(new Event('input'));
      } else if (edit === 'select') {
        p.select.value = 'picked';
        p.select.dispatchEvent(new Event('change'));
      } else if (edit === 'clear') p.clear.dispatchEvent(new Event('click'));
      for (const i of order) {
        responses[i](Response.json({ data: [{ id: 'catalog-' + i }] }, { status: outcomes & (1 << i) ? 200 : 503 }));
        await [old, current][i];
        assert.equal(p.refresh.disabled, i === 0 && order[0] === 0);
      }
      const expected = { none: 'saved', input: 'typed', select: 'picked', clear: '' }[edit];
      assert.equal(p.input.value, expected);
      assert.equal(p.status.textContent, outcomes & 2 ? 'options.localModel.ready' : 'options.localModel.offlineError');
      assert.deepEqual(p.select.options.map(o => o.value), edit !== 'none' ? [] :
        outcomes & 2 ? ['', 'catalog-1', 'saved'] : ['', 'saved']);
    }
  }
});

test('Watchdog catalog filtering retains a canonical ID even when it appears as a path alias', async t => {
  const { fetchLocalModelEntries } = await import('../dist/wuf/index.js');
  for (const id of ['target', '/path/target.gguf']) {
    const models = [{ id: 'source', name: 'Source', path: id }, { id, name: 'Target' }];
    for (const order of [models, [...models].reverse()]) {
      const mock = t.mock.method(globalThis, 'fetch', async url => Response.json(
        url.endsWith('/api/status') ? { status: 'running', models: order } :
          { data: [{ id: 'source' }, { id }, { id: 'default' }] }));
      const entries = await fetchLocalModelEntries('http://localhost:8080/v1');
      assert.deepEqual(entries.map(entry => entry.id), ['source', id]);
      assert.equal(resolveSavedModelId(id, entries).resolved, id);
      mock.mock.restore();
    }
  }
});
