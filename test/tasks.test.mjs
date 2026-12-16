import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createTaskServer } from '../src/tasks.mjs';

async function start(t, filename, authorize) {
  const server = createTaskServer({ filename, authorize: authorize && (async request => (await authorize(request)) && { email: 'member@gmail.com', name: null }) });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  return `http://127.0.0.1:${server.address().port}/api/tasks`;
}

async function request(url, options) {
  const response = await fetch(url, options);
  return [response.status, await response.json()];
}

const blank = { description: '', priority: 'medium', labels: [], assignees: [], due: null, state: 'pending', archived: false, legacyOwner: null, checklist: [], links: [], commentCount: 0 };
const rest = (method, body) => ({ method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

// The tests use a synthetic membership check; production verification is separate.
test('two invited clients share notes and state survives a server restart', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'lol-tasks-'));
  const file = join(dir, 'tasks.sqlite');
  const title = 'Review scrim';
  let note;
  await t.test('create, move and read using separate clients', async t => {
    const url = await start(t, file, () => true);
    assert.deepEqual(await request(url), [200, { tasks: [] }]);
    const created = await request(url, rest('POST', { title, description: 'Notes', due: '2028-02-29' }));
    assert.equal(created[0], 201);
    note = created[1].task;
    assert.deepEqual(note, { ...blank, id: 1, title, description: 'Notes', due: '2028-02-29', position: 0 });
    assert.deepEqual(await request(url), [200, { tasks: [note] }]);
    note = { ...note, state: 'done' };
    assert.deepEqual(await request(`${url}/1`, rest('PATCH', { state: 'done' })), [200, { task: note }]);
  });
  await t.test('read after reopening the same database', async t => {
    const url = await start(t, file, () => true);
    assert.deepEqual(await request(url), [200, { tasks: [note] }]);
  });
  await rm(dir, { recursive: true, force: true });
});

test('untrusted clients cannot read or create tasks by default', async t => {
  const url = await start(t, ':memory:');
  assert.deepEqual(await request(url), [401, { error: 'Sign-in required' }]);
  assert.deepEqual(await request(url, rest('POST', { title: 'Scrim' })), [401, { error: 'Sign-in required' }]);
});

test('invalid inputs do not change the task list', async t => {
  const url = await start(t, ':memory:', () => true);
  assert.deepEqual(await request(url, rest('POST', { title: 'Scrim', due: '2026-02-29' })), [400, { error: 'Invalid task' }]);
  assert.deepEqual(await request(url, rest('POST', { title: 'Scrim', owner: 'Analysis' })), [400, { error: 'Invalid task' }]);
  assert.deepEqual(await request(`${url}/1`, rest('PATCH', { state: 'unknown' })), [400, { error: 'Invalid move' }]);
  assert.deepEqual(await request(url), [200, { tasks: [] }]);
  assert.deepEqual(await request(url, rest('POST', { title: 'Scrim' })), [201, { task: { ...blank, id: 1, title: 'Scrim', position: 0 } }]);
});
