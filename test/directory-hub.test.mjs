import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { createEventBus } from '../src/events.mjs';
import { createTaskServer } from '../src/tasks.mjs';

const link = { name: 'Schedule', category: 'Training', description: 'Weekly', url: 'https://example.org/' };
const legacy = { id: 7, name: 'Coach', category: 'contact', description: 'Team chat', url: null };

async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), 'directory-hub-'));
  const filename = join(dir, 'team.sqlite');
  const bus = createEventBus();
  const events = [];
  bus.subscribe(event => events.push(event));
  let server;
  const stop = async () => { if (server?.listening) await new Promise(resolve => server.close(resolve)); };
  t.after(async () => { await stop(); await rm(dir, { recursive: true, force: true }); });
  const db = new DatabaseSync(filename);
  db.exec(`CREATE TABLE resources (id INTEGER PRIMARY KEY, name TEXT NOT NULL,
    category TEXT NOT NULL CHECK (category IN ('drive','contact','social')), description TEXT NOT NULL, url TEXT) STRICT;
    INSERT INTO resources VALUES (7, 'Coach', 'contact', 'Team chat', NULL);`);
  db.close();
  async function restart() {
    await stop();
    server = createTaskServer({ filename, bus, authorize: req => {
      const actor = req.headers.authorization;
      return ['alice', 'bob'].includes(actor) && { email: `${actor}@example.org` };
    } });
    await once(server.listen(0, '127.0.0.1'), 'listening');
  }
  await restart();
  const request = async (actor, path = 'directory', method = 'GET', body) => {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/api/${path}`, {
      method, headers: { authorization: actor, 'content-type': 'application/json' }, body: JSON.stringify(body),
    });
    return [response.status, await response.json()];
  };
  return { request, events, restart };
}

test('legacy records and shared custom categories survive edits and restart', async t => {
  const { request, events, restart } = await fixture(t);
  assert.deepEqual(await request('alice'), [200, { resources: [{ ...legacy, archived: false }], categories: [], favorites: [] }]);
  assert.deepEqual(await request('alice', 'directory/categories', 'POST', { name: ' Training ' }), [201, { category: 'Training' }]);
  assert.deepEqual(await request('bob', 'resources', 'POST', link), [201, { resource: { id: 8, ...link } }]);
  assert.deepEqual(await request('alice', 'resources/7', 'PUT', link), [200, { resource: { id: 7, ...link } }]);
  await restart();
  const resources = [7, 8].map(id => ({ id, ...link }));
  assert.deepEqual(await request('bob'), [200, { resources: resources.map(row => ({ ...row, archived: false })), categories: ['Training'], favorites: [] }]);
  assert.deepEqual(await request('alice', 'resources'), [200, { resources }]);
  const drive = { ...link, category: 'drive' };
  assert.deepEqual(await request('bob', 'resources/8', 'PUT', drive), [200, { resource: { id: 8, ...drive } }]);
  assert.deepEqual(events.map(e => e.scope), Array(4).fill('resources'));
});

test('favorites are private, silent and retained across shared archive and restore', async t => {
  const { request, events, restart } = await fixture(t);
  const snapshot = (archived, favorites) => [200, { resources: [{ ...legacy, archived }], categories: [], favorites }];
  for (const actor of ['alice', 'alice', 'bob']) {
    assert.deepEqual(await request(actor, 'resources/7/favorite', 'PUT', { favorite: true }), [200, { favorite: true }]);
  }
  assert.deepEqual(await request('bob', 'resources/7/favorite', 'PUT', { favorite: false }), [200, { favorite: false }]);
  assert.deepEqual(await request('bob'), snapshot(false, []));
  assert.deepEqual(await request('alice'), snapshot(false, [7]));
  assert.deepEqual(events, []);
  for (let i = 0; i < 2; i++) assert.deepEqual(await request('bob', 'resources/7/archive', 'PUT', { archived: true }), [200, { archived: true }]);
  await restart();
  assert.deepEqual(await request('alice', 'resources'), [200, { resources: [] }]);
  assert.deepEqual(await request('alice'), snapshot(true, [7]));
  assert.deepEqual(await request('bob'), snapshot(true, []));
  assert.deepEqual(await request('alice', 'resources/7/archive', 'PUT', { archived: false }), [200, { archived: false }]);
  assert.deepEqual(await request('alice'), snapshot(false, [7]));
  assert.deepEqual(await request('bob', 'resources'), [200, { resources: [legacy] }]);
  assert.deepEqual(events.map(e => [e.scope, e.resourceId]), [['resources', 7], ['resources', 7]]);
});

test('rejects unauthorized and malformed mutations without changing directory or emitting events', async t => {
  const { request, events } = await fixture(t);
  for (const args of [[], ['directory/categories', 'POST', { name: 'Training' }], ['resources/7/archive', 'PUT', { archived: true }], ['resources/7/favorite', 'PUT', { favorite: true }]]) {
    assert.deepEqual(await request('outsider', ...args), [401, { error: 'Sign-in required' }]);
  }
  for (const name of ['', ' Drive ', 'social', 'CONTACT', 'x'.repeat(101)]) {
    assert.deepEqual(await request('alice', 'directory/categories', 'POST', { name }), [400, { error: 'Invalid category' }]);
  }
  assert.deepEqual(await request('alice', 'resources/7/favorite', 'PUT', { favorite: true, email: 'bob@example.org' }), [400, { error: 'Invalid favorite' }]);
  assert.deepEqual(await request('alice', 'resources/7/archive', 'PUT', { archived: 'false' }), [400, { error: 'Invalid archived' }]);
  assert.deepEqual(await request('alice', 'resources/1/favorite', 'PUT', { favorite: true }), [404, { error: 'Resource not found' }]);
  assert.deepEqual(await request('alice', 'resources', 'POST', link), [400, { error: 'Invalid resource' }]);
  assert.deepEqual(events, []);
  assert.deepEqual(await request('alice', 'directory/categories', 'POST', { name: 'Training' }), [201, { category: 'Training' }]);
  assert.deepEqual(await request('bob', 'directory/categories', 'POST', { name: 'training' }), [400, { error: 'Invalid category' }]);
  for (const url of [null, 'http://example.org/', 'https://example.org/?token=test']) {
    assert.deepEqual(await request('bob', 'resources/7', 'PUT', { ...link, url }), [400, { error: 'Invalid resource' }]);
  }
  for (const actor of ['alice', 'bob']) assert.deepEqual(await request(actor), [200, { resources: [{ ...legacy, archived: false }], categories: ['Training'], favorites: [] }]);
  assert.equal(events.length, 1);
});
