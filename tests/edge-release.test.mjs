import { test } from 'node:test';
import assert from 'node:assert/strict';
import { submit } from '../scripts/publish-edge.mjs';

const env = {
  EDGE_PRODUCT_ID: '00000000-0000-0000-0000-000000000000',
  EDGE_CLIENT_ID: 'client', EDGE_API_KEY: 'fake', GITHUB_REF_NAME: 'v0.3.3',
};
const accepted = () => new Response(null, { status: 202, headers: { location: 'operation-1' } });
const skipWait = async () => {};

test('Edge submission waits for the uploaded package and checks both operations', async () => {
  const calls = [];
  const replies = [accepted(), Response.json({ status: 'InProgress' }),
    Response.json({ status: 'Succeeded' }), accepted(), Response.json({ status: 'Succeeded' })];
  await submit(env, Buffer.from('zip'), async (url, options) => {
    assert.equal(options.headers.Authorization, 'ApiKey fake');
    assert.equal(options.headers['X-ClientID'], 'client');
    calls.push([options.method || 'GET', url.split('/submissions')[1]]);
    return replies.shift();
  }, skipWait);
  assert.deepEqual(calls, [['POST', '/draft/package'], ['GET', '/draft/package/operations/operation-1'],
    ['GET', '/draft/package/operations/operation-1'], ['POST', ''], ['GET', '/operations/operation-1']]);
});

test('missing credentials and failed uploads never publish a draft', async () => {
  let calls = 0;
  const request = async () => ++calls === 1 ? accepted() : Response.json({ status: 'Failed' });
  await assert.rejects(submit({}, null, request, skipWait), /Missing/);
  assert.equal(calls, 0);
  await assert.rejects(submit(env, null, request, skipWait), /Upload did not succeed/);
  assert.equal(calls, 2);
});
