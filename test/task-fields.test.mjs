import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { createTaskServer } from '../src/tasks.mjs';

const members = ['ana@gmail.com', 'leo@gmail.com'];
// Synthetic identities: "Bearer ana" signs in as ana@gmail.com.
const authorize = request => {
  const user = /^Bearer (\w+)$/.exec(request.headers.authorization ?? '')?.[1];
  return user ? { email: `${user}@gmail.com`, name: null } : false;
};

async function start(t, filename = ':memory:') {
  const server = createTaskServer({ filename, authorize, members, now: () => '2026-01-02T03:04:05.000Z' });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}/api/tasks`;
  return async (path = '', { method = 'GET', body, user = 'ana' } = {}) => {
    const response = await fetch(`${base}${path}`, { method, headers: { Authorization: `Bearer ${user}`, 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
    return [response.status, await response.json()];
  };
}

const blank = { description: '', priority: 'medium', labels: [], assignees: [], due: null, state: 'pending', archived: false, legacyOwner: null, checklist: [], links: [], commentCount: 0 };
const ids = (tasks, state) => tasks.filter(task => task.state === state && !task.archived).map(task => task.id);

test('tasks carry description, priority, free labels and assignees chosen among members', async t => {
  const api = await start(t);
  assert.deepEqual(await api('', { method: 'POST', body: { title: ' Scrim ' } }), [201, { task: { id: 1, title: 'Scrim', position: 0, ...blank } }]);
  const full = { title: 'Sponsor deck', description: 'First draft', priority: 'urgent', labels: [' Sponsors ', 'sponsors', 'Contenido'], assignees: ['LEO@gmail.com', 'ana@gmail.com', 'leo@gmail.com'], due: '2028-02-29' };
  const [status, { task }] = await api('', { method: 'POST', body: full });
  assert.equal(status, 201);
  assert.deepEqual(task, { ...blank, id: 2, title: 'Sponsor deck', description: 'First draft', priority: 'urgent', labels: ['Sponsors', 'Contenido'], assignees: ['ana@gmail.com', 'leo@gmail.com'], due: '2028-02-29', position: 1 });
  const edit = { title: 'Sponsor deck v2', description: '', priority: 'low', labels: [], assignees: ['leo@gmail.com'], due: null };
  assert.deepEqual(await api('/2', { method: 'PUT', body: edit, user: 'leo' }), [200, { task: { ...task, ...edit } }]);
  assert.deepEqual(await api('/9', { method: 'PUT', body: edit }), [404, { error: 'Task not found' }]);
});

test('invalid task fields are rejected and leave stored tasks unchanged', async t => {
  const api = await start(t);
  await api('', { method: 'POST', body: { title: 'Keep me' } });
  const [, before] = await api();
  for (const body of [
    {}, { title: '' }, { title: 'x'.repeat(91) }, { title: 'A', priority: 'critical' }, { title: 'A', labels: 'Sponsors' },
    { title: 'A', labels: ['x'.repeat(25)] }, { title: 'A', labels: Array.from({ length: 9 }, (_, i) => `l${i}`) }, { title: 'A', labels: [7] },
    { title: 'A', assignees: ['stranger@gmail.com'] }, { title: 'A', assignees: 'ana@gmail.com' }, { title: 'A', description: 'x'.repeat(2001) },
    { title: 'A', owner: 'Analysis' }, { title: 'A', due: '2026-02-29' },
  ]) {
    assert.deepEqual(await api('', { method: 'POST', body }), [400, { error: 'Invalid task' }], JSON.stringify(body).slice(0, 60));
    assert.deepEqual(await api('/1', { method: 'PUT', body }), [400, { error: 'Invalid task' }]);
  }
  assert.deepEqual(await api(), [200, before]);
});

test('tasks keep their order inside a column and moves accept a destination index', async t => {
  const api = await start(t);
  for (const title of ['A', 'B', 'C']) await api('', { method: 'POST', body: { title } });
  assert.deepEqual(ids((await api())[1].tasks, 'pending'), [1, 2, 3]);
  assert.equal((await api('/3', { method: 'PATCH', body: { state: 'pending', index: 0 } }))[0], 200);
  assert.deepEqual(ids((await api())[1].tasks, 'pending'), [3, 1, 2]);
  await api('/1', { method: 'PATCH', body: { state: 'done' } });
  const [, { task }] = await api('/2', { method: 'PATCH', body: { state: 'done', index: 0 } });
  assert.equal(task.state, 'done');
  const [, { tasks }] = await api();
  assert.deepEqual([ids(tasks, 'pending'), ids(tasks, 'done')], [[3], [2, 1]]);
  for (const body of [{ state: 'done', index: -1 }, { state: 'done', index: 1.5 }, { state: 'done', index: '0' }, { state: 'later' }, {}, { state: 'done', archived: true }]) {
    assert.deepEqual(await api('/3', { method: 'PATCH', body }), [400, { error: 'Invalid move' }]);
  }
  assert.deepEqual(await api(), [200, { tasks }]);
  assert.deepEqual(await api('/3', { method: 'PATCH', body: { state: 'done', index: 99 } }), [200, { task: { ...tasks.find(item => item.id === 3), state: 'done', position: 2 } }]);
});

test('tasks are archived and restored, and only archived tasks can be deleted', async t => {
  const api = await start(t);
  await api('', { method: 'POST', body: { title: 'Old' } });
  assert.deepEqual(await api('/1', { method: 'DELETE' }), [409, { error: 'Archive the task before deleting it' }]);
  const [, { task }] = await api('/1', { method: 'PATCH', body: { archived: true } });
  assert.equal(task.archived, true);
  assert.deepEqual((await api())[1].tasks.map(item => [item.id, item.archived]), [[1, true]]);
  assert.equal((await api('/1', { method: 'PATCH', body: { archived: false } }))[1].task.archived, false);
  await api('/1', { method: 'PATCH', body: { archived: true } });
  assert.deepEqual(await api('/1', { method: 'DELETE', user: 'leo' }), [200, { deleted: 1 }]);
  assert.deepEqual(await api(), [200, { tasks: [] }]);
  assert.deepEqual(await api('/1', { method: 'DELETE' }), [404, { error: 'Task not found' }]);
  assert.deepEqual(await api('/1'), [404, { error: 'Task not found' }]);
});

test('an existing board database is migrated without losing tasks or resources', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'lol-migrate-'));
  const file = join(dir, 'tasks.sqlite');
  const legacy = new DatabaseSync(file);
  legacy.exec(`CREATE TABLE tasks (id INTEGER PRIMARY KEY, title TEXT NOT NULL, owner TEXT NOT NULL, due TEXT,
    state TEXT NOT NULL CHECK (state IN ('pending', 'in_progress', 'done'))) STRICT;
    CREATE TABLE resources (id INTEGER PRIMARY KEY, name TEXT NOT NULL, category TEXT NOT NULL CHECK (category IN ('drive', 'contact', 'social')), description TEXT NOT NULL, url TEXT) STRICT;
    INSERT INTO tasks (title, owner, due, state) VALUES ('Review VOD', 'Analysis', '2026-05-01', 'in_progress'), ('Book scrim', 'Coach', NULL, 'in_progress');
    INSERT INTO resources (name, category, description, url) VALUES ('Coach', 'contact', 'Ask first', NULL);`);
  legacy.close();
  const migrated = [
    { ...blank, id: 1, title: 'Review VOD', legacyOwner: 'Analysis', due: '2026-05-01', state: 'in_progress', position: 0 },
    { ...blank, id: 2, title: 'Book scrim', legacyOwner: 'Coach', state: 'in_progress', position: 1 },
  ];
  for (let run = 0; run < 2; run++) {
    const api = await start(t, file);
    assert.deepEqual(await api(), [200, { tasks: migrated }]);
  }
  // Registered last: after-hooks run in order, so the servers release the file before it is removed.
  t.after(() => rm(dir, { recursive: true, force: true }));
  const check = new DatabaseSync(file, { readOnly: true });
  assert.deepEqual(check.prepare('SELECT name, category, description, url FROM resources').all().map(row => ({ ...row })), [{ name: 'Coach', category: 'contact', description: 'Ask first', url: null }]);
  check.close();
});
