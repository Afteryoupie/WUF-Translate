import { readFile } from 'node:fs/promises';
import { setTimeout as sleep } from 'node:timers/promises';

export async function submit(env, zip, request = fetch, wait = sleep) {
  const missing = ['EDGE_PRODUCT_ID', 'EDGE_CLIENT_ID', 'EDGE_API_KEY'].filter(k => !env[k]?.trim());
  if (missing.length) throw new Error('Missing GitHub Actions secrets: ' + missing.join(', '));
  const product = env.EDGE_PRODUCT_ID.trim();
  if (!/^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(product)) {
    throw new Error('EDGE_PRODUCT_ID must be the Partner Center GUID');
  }
  const base = 'https://api.addons.microsoftedge.microsoft.com/v1/products/' + product + '/submissions';
  const headers = { Authorization: 'ApiKey ' + env.EDGE_API_KEY.trim(), 'X-ClientID': env.EDGE_CLIENT_ID.trim() };
  async function operation(label, path, body, type) {
    const url = base + path;
    const response = await request(url, {
      method: 'POST', headers: { ...headers, 'Content-Type': type }, body,
      redirect: 'error', signal: AbortSignal.timeout(120000),
    });
    if (response.status !== 202) throw new Error(label + ' HTTP ' + response.status);
    const id = response.headers.get('location')?.split(/[?#]/)[0].replace(/\/$/, '').split('/').pop();
    if (!id || !/^[a-z0-9_-]+$/i.test(id)) throw new Error(label + ' missing operation ID');
    console.log(label + ' accepted, operation ' + id);
    for (let i = 0; i < 60; i++) {
      await wait(10000);
      const result = await request(url + '/operations/' + id, {
        headers, redirect: 'error', signal: AbortSignal.timeout(30000),
      });
      if (result.status === 429 || result.status >= 500) continue;
      if (!result.ok) throw new Error(label + ' status HTTP ' + result.status);
      const { status } = await result.json();
      if (status === 'Succeeded' || status === 'Success') return;
      if (status !== 'InProgress' && status !== 'Pending') {
        throw new Error(label + ' did not succeed. Check Partner Center before retrying.');
      }
    }
    throw new Error(label + ' timed out. Check Partner Center before retrying.');
  }
  await operation('Upload', '/draft/package', zip, 'application/zip');
  await operation('Submission', '', JSON.stringify({ notes: 'WUF Translate ' + env.GITHUB_REF_NAME }), 'application/json');
  console.log('Submitted to Microsoft. Check Partner Center for certification results.');
}

if (import.meta.main) {
  await submit(process.env, await readFile('dist/wuf-translate-store.zip'));
}
