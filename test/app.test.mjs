import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createApp } from '../src/app.mjs';

const clientId = 'test.apps.googleusercontent.com';
test('serves the board and shares tasks only between invited clients', async t => {
  const client = { async verifyIdToken({ idToken, audience }) {
    assert.equal(audience, clientId);
    return { getPayload: () => ({ email: `${idToken}@gmail.com`, email_verified: true }) };
  } };
  const dir = await mkdtemp(join(tmpdir(), 'lol-app-'));
  const options = { filename: join(dir, 'tasks.sqlite'), vapidFile: join(dir, 'vapid.json'), client, clientId, invitedEmails: ['alpha@gmail.com', 'beta@gmail.com'] };
  let app;
  let base;
  const stop = () => app?.listening ? new Promise((resolve, reject) => app.close(error => error ? reject(error) : resolve())) : Promise.resolve();
  const start = async () => {
    app = createApp(options);
    app.listen(0, '127.0.0.1');
    await once(app, 'listening');
    base = `http://127.0.0.1:${app.address().port}`;
  };
  t.after(async () => { await stop(); await rm(dir, { recursive: true, force: true }); });
  await start();
  const page = await fetch(base);
  assert.equal(page.status, 200);
  assert.match(await page.text(), /Tablón de tareas/);
  for (const [route, type] of [
    ['/theme.js', 'text/javascript; charset=utf-8'],
    ['/live.js', 'text/javascript; charset=utf-8'],
    ['/task-detail.js', 'text/javascript; charset=utf-8'],
    ['/filter-bar.js', 'text/javascript; charset=utf-8'],
    ['/task-drag.js', 'text/javascript; charset=utf-8'],
    ['/task-drag.css', 'text/css; charset=utf-8'],
    ['/sw.js', 'text/javascript; charset=utf-8'],
    ['/manifest.webmanifest', 'application/manifest+json'],
  ]) {
    const asset = await fetch(`${base}${route}`);
    assert.equal(asset.status, 200);
    assert.equal(asset.headers.get('content-type'), type);
    assert.equal(asset.headers.get('x-content-type-options'), 'nosniff');
    assert.ok((await asset.text()).length > 0);
  }
  const worker = await fetch(`${base}/sw.js`);
  assert.equal(worker.headers.get('service-worker-allowed'), '/');
  assert.match(worker.headers.get('content-security-policy'), /worker-src 'self'/);
  const manifest = await (await fetch(`${base}/manifest.webmanifest`)).json();
  assert.deepEqual([manifest.name, manifest.short_name, manifest.start_url, manifest.display], ['NX5 · Espacio del equipo', 'NX5', '/', 'standalone']);
  assert.equal((await fetch(`${base}/api/settings/notifications`)).status, 401);
  const images = [
    ['/brand/nx5.png', 'image/png', '89504e470d0a1a0a'],
    ['/brand/topography.jpg', 'image/jpeg', 'ffd8ff'],
    ['/brand/manrope.woff2', 'font/woff2', '774f4632'],
    ['/brand/space-grotesk.woff2', 'font/woff2', '774f4632'],
  ];
  for (const [route, type, signature] of images) {
    const image = await fetch(`${base}${route}`);
    assert.equal(image.status, 200);
    assert.equal(image.headers.get('content-type'), type);
    assert.equal(image.headers.get('x-content-type-options'), 'nosniff');
    assert.ok(Buffer.from(await image.arrayBuffer()).toString('hex').startsWith(signature));
  }
  const config = await fetch(`${base}/config.json`);
  assert.deepEqual(await config.json(), { clientId });
  const api = async (token, { path = '', method = 'GET', body } = {}) => {
    const response = await fetch(`${base}/api/tasks${path}`, { method, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) });
    return [response.status, await response.json()];
  };
  const create = { method: 'POST', body: { title: 'Review draft', description: 'Check it' } };
  assert.deepEqual(await api('outsider', create), [401, { error: 'Sign-in required' }]);
  assert.deepEqual(await api('beta'), [200, { tasks: [] }]);
  const task = { id: 1, title: 'Review draft', description: 'Check it', priority: 'medium', labels: [], assignees: [], due: null, state: 'pending', position: 0, archived: false, legacyOwner: null, checklist: [], links: [], commentCount: 0 };
  assert.deepEqual(await api('alpha', create), [201, { task }]);
  assert.deepEqual(await api('beta'), [200, { tasks: [task] }]);
  const move = state => ({ path: '/1', method: 'PATCH', body: { state } });
  assert.deepEqual(await api('outsider'), [401, { error: 'Sign-in required' }]);
  assert.deepEqual(await api('outsider', move('done')), [401, { error: 'Sign-in required' }]);
  assert.deepEqual(await api('alpha'), [200, { tasks: [task] }]);
  for (const state of ['in_progress', 'done']) {
    const moved = { ...task, state };
    assert.deepEqual(await api('beta', move(state)), [200, { task: moved }]);
    assert.deepEqual(await api('alpha'), [200, { tasks: [moved] }]);
  }
  const edit = body => ({ path: '/1', method: 'PUT', body });
  const details = { title: ' Updated draft ', description: 'Check it', assignees: ['beta@gmail.com'], due: '2028-02-29' };
  const updated = { ...task, title: 'Updated draft', assignees: ['beta@gmail.com'], due: details.due, state: 'done' };
  assert.deepEqual(await api('outsider', edit(details)), [401, { error: 'Sign-in required' }]);
  assert.deepEqual(await api('beta', edit({ ...details, due: '2027-02-29' })), [400, { error: 'Invalid task' }]);
  assert.deepEqual(await api('alpha'), [200, { tasks: [{ ...task, state: 'done' }] }]);
  assert.deepEqual(await api('beta', edit(details)), [200, { task: updated }]);
  assert.deepEqual(await api('alpha'), [200, { tasks: [updated] }]);
  const cleared = { ...updated, due: null };
  assert.deepEqual(await api('alpha', edit({ ...details, due: null })), [200, { task: cleared }]);
  assert.deepEqual(await api('alpha', { ...edit(details), path: '/2' }), [404, { error: 'Task not found' }]);
  await stop();
  await start();
  assert.deepEqual(await api('beta'), [200, { tasks: [cleared] }]);
});
