import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createApp } from '../src/app.mjs';

const drive = { name: 'Scrim recordings', category: 'drive', description: 'Practice reviews', url: 'https://drive.google.com/drive/folders/example' };
const contact = { name: 'Scrim coordinator', category: 'contact', description: 'Ask in the team channel', url: null };
const social = { name: 'Social management', category: 'social', description: 'Team dashboard', url: 'https://studio.youtube.com/' };

test('invited teammates can add and edit private directory entries that survive restart', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'lol-directory-'));
  const options = {
    filename: join(dir, 'team.sqlite'), clientId: 'synthetic.apps.googleusercontent.com',
    invitedEmails: ['first@gmail.com', 'second@gmail.com'],
    client: { async verifyIdToken({ idToken }) {
      return { getPayload: () => ({ email: `${idToken}@gmail.com`, email_verified: true }) };
    } },
  };
  let app, base;
  const stop = () => app?.listening ? new Promise((resolve, reject) => app.close(error => error ? reject(error) : resolve())) : Promise.resolve();
  const start = async () => {
    app = createApp(options);
    await once(app.listen(0, '127.0.0.1'), 'listening');
    base = `http://127.0.0.1:${app.address().port}/api/resources`;
  };
  t.after(async () => { await stop(); await rm(dir, { recursive: true, force: true }); });
  const request = async (user, method = 'GET', body, path = '') => {
    const headers = { 'Content-Type': 'application/json' };
    if (user) headers.Authorization = `Bearer ${user}`;
    const response = await fetch(`${base}${path}`, { method, headers, body: body && JSON.stringify(body) });
    return [response.status, await response.json()];
  };
  await start();
  const denied = [401, { error: 'Sign-in required' }];
  assert.deepEqual(await request(null), denied);
  assert.deepEqual(await request('outsider', 'POST', drive), denied);
  assert.deepEqual(await request('first'), [200, { resources: [] }]);
  assert.deepEqual(await request('first', 'POST', drive), [201, { resource: { id: 1, ...drive } }]);
  assert.deepEqual(await request('second', 'POST', contact), [201, { resource: { id: 2, ...contact } }]);
  assert.deepEqual(await request('first', 'POST', social), [201, { resource: { id: 3, ...social } }]);
  const edited = { ...drive, name: 'VOD archive' };
  assert.deepEqual(await request('outsider', 'PUT', edited, '/1'), denied);
  assert.deepEqual(await request('second', 'PUT', edited, '/1'), [200, { resource: { id: 1, ...edited } }]);
  const expected = [200, { resources: [{ id: 1, ...edited }, { id: 2, ...contact }, { id: 3, ...social }] }];
  assert.deepEqual(await request('first'), expected);
  await stop();
  await start();
  assert.deepEqual(await request('second'), expected);
});

test('rejects invalid directory entries without creating or changing records', async t => {
  const app = createApp({ filename: ':memory:', clientId: 'test', invitedEmails: ['first@gmail.com'], client: { async verifyIdToken() {
    return { getPayload: () => ({ email: 'first@gmail.com', email_verified: true }) };
  } } });
  await once(app.listen(0, '127.0.0.1'), 'listening');
  t.after(() => new Promise(resolve => app.close(resolve)));
  const base = `http://127.0.0.1:${app.address().port}/api/resources`;
  const request = async (method, body, path = '') => {
    const response = await fetch(base + path, { method, headers: { 'Content-Type': 'application/json', Authorization: 'Bearer synthetic' }, body: body && JSON.stringify(body) });
    return [response.status, await response.json()];
  };
  for (const input of [{ ...drive, url: 'http://example.com/' }, { ...drive, url: null }, { ...drive, category: 'password' }, { ...drive, password: 'example' }]) {
    assert.deepEqual(await request('POST', input), [400, { error: 'Invalid resource' }]);
  }
  const credentialLink = { ...social, url: 'https://example.org/dashboard?access_token=placeholder' };
  assert.deepEqual(await request('POST', credentialLink), [400, { error: 'Invalid resource' }]);
  assert.deepEqual(await request('GET'), [200, { resources: [] }]);
  assert.deepEqual(await request('POST', drive), [201, { resource: { id: 1, ...drive } }]);
  assert.deepEqual(await request('PUT', { ...drive, name: ' ' }, '/1'), [400, { error: 'Invalid resource' }]);
  assert.deepEqual(await request('GET'), [200, { resources: [{ id: 1, ...drive }] }]);
});
