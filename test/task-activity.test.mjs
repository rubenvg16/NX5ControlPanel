import assert from 'node:assert/strict';
import { once } from 'node:events';
import test from 'node:test';
import { createTaskServer } from '../src/tasks.mjs';

const authorize = request => {
  const user = /^Bearer (\w+)$/.exec(request.headers.authorization ?? '')?.[1];
  return user ? { email: `${user}@gmail.com`, name: null } : false;
};

async function start(t) {
  let tick = 0;
  const now = () => `2026-01-02T03:04:${String(tick++).padStart(2, '0')}.000Z`;
  const server = createTaskServer({ filename: ':memory:', authorize, members: ['ana@gmail.com', 'leo@gmail.com'], now });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}/api/tasks`;
  return async (path = '', { method = 'GET', body, user = 'ana' } = {}) => {
    const response = await fetch(`${base}${path}`, { method, headers: { Authorization: `Bearer ${user}`, 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
    return [response.status, await response.json()];
  };
}

test('checklist items are added, checked, renamed and removed', async t => {
  const api = await start(t);
  await api('', { method: 'POST', body: { title: 'Scrim day' } });
  const [status, detail] = await api('/1/checklist', { method: 'POST', body: { text: ' Book room ' } });
  assert.equal(status, 201);
  assert.deepEqual(detail.task.checklist, [{ id: 1, text: 'Book room', done: false }]);
  await api('/1/checklist', { method: 'POST', body: { text: 'Send invite' } });
  assert.deepEqual((await api('/1/checklist/1', { method: 'PATCH', body: { done: true } }))[1].task.checklist[0], { id: 1, text: 'Book room', done: true });
  assert.deepEqual((await api('/1/checklist/2', { method: 'PATCH', body: { text: 'Send invites' } }))[1].task.checklist[1], { id: 2, text: 'Send invites', done: false });
  for (const [path, method, body] of [['/1/checklist', 'POST', { text: '' }], ['/1/checklist', 'POST', { text: 'x'.repeat(201) }], ['/1/checklist/1', 'PATCH', { done: 'yes' }], ['/1/checklist/1', 'PATCH', {}], ['/1/checklist/1', 'PATCH', { text: ' ' }]]) {
    assert.deepEqual(await api(path, { method, body }), [400, { error: 'Invalid checklist item' }]);
  }
  assert.deepEqual(await api('/1/checklist/9', { method: 'PATCH', body: { done: true } }), [404, { error: 'Checklist item not found' }]);
  assert.deepEqual(await api('/2/checklist', { method: 'POST', body: { text: 'Lost' } }), [404, { error: 'Task not found' }]);
  assert.deepEqual((await api('/1/checklist/1', { method: 'DELETE' }))[1].task.checklist, [{ id: 2, text: 'Send invites', done: false }]);
  assert.deepEqual((await api())[1].tasks[0].checklist, [{ id: 2, text: 'Send invites', done: false }]);
});

test('Drive links on a task must be safe HTTPS links', async t => {
  const api = await start(t);
  await api('', { method: 'POST', body: { title: 'Sponsor deck' } });
  const url = 'https://drive.google.com/drive/folders/deck';
  const [status, detail] = await api('/1/links', { method: 'POST', body: { title: ' Deck ', url } });
  assert.equal(status, 201);
  assert.deepEqual(detail.task.links, [{ id: 1, title: 'Deck', url }]);
  for (const body of [{ title: 'Deck', url: 'http://drive.google.com/x' }, { title: 'Deck', url: 'https://drive.google.com/x?access_token=abc' }, { title: 'Deck', url: 'https://user:pw@drive.google.com/x' }, { title: '', url }, { title: 'Deck' }]) {
    assert.deepEqual(await api('/1/links', { method: 'POST', body }), [400, { error: 'Invalid link' }]);
  }
  assert.deepEqual(await api('/1/links/5', { method: 'DELETE' }), [404, { error: 'Link not found' }]);
  assert.deepEqual((await api('/1/links/1', { method: 'DELETE' }))[1].task.links, []);
});

test('members comment on tasks and only the author can delete a comment', async t => {
  const api = await start(t);
  await api('', { method: 'POST', body: { title: 'VOD review' } });
  const [status, detail] = await api('/1/comments', { method: 'POST', body: { body: ' Check minute 12 ' }, user: 'leo' });
  assert.equal(status, 201);
  assert.deepEqual(detail.comments, [{ id: 1, author: 'leo@gmail.com', body: 'Check minute 12', createdAt: '2026-01-02T03:04:01.000Z' }]);
  assert.equal(detail.task.commentCount, 1);
  for (const body of [{ body: '' }, { body: 'x'.repeat(2001) }, {}]) assert.deepEqual(await api('/1/comments', { method: 'POST', body }), [400, { error: 'Invalid comment' }]);
  assert.deepEqual(await api('/1/comments/1', { method: 'DELETE', user: 'ana' }), [403, { error: 'Only the author can delete this comment' }]);
  assert.equal((await api('/1'))[1].comments.length, 1);
  assert.deepEqual((await api('/1/comments/1', { method: 'DELETE', user: 'leo' }))[1].comments, []);
  assert.equal((await api())[1].tasks[0].commentCount, 0);
});

test('task history records who did what, oldest first', async t => {
  const api = await start(t);
  await api('', { method: 'POST', body: { title: 'Scrim' } });
  await api('/1', { method: 'PUT', user: 'leo', body: { title: 'Scrim vs KOI', priority: 'high' } });
  await api('/1', { method: 'PUT', user: 'leo', body: { title: 'Scrim vs KOI', priority: 'high' } });
  await api('/1', { method: 'PATCH', body: { state: 'in_progress' } });
  await api('/1', { method: 'PATCH', body: { state: 'in_progress', index: 0 } });
  await api('/1/checklist', { method: 'POST', body: { text: 'Draft picks' } });
  await api('/1/checklist/1', { method: 'PATCH', body: { done: true }, user: 'leo' });
  await api('/1/links', { method: 'POST', body: { title: 'Notes', url: 'https://docs.google.com/document/d/x' } });
  await api('/1/comments', { method: 'POST', body: { body: 'Ready' } });
  await api('/1', { method: 'PATCH', body: { archived: true } });
  await api('/1', { method: 'PATCH', body: { archived: false }, user: 'leo' });
  const [status, { history }] = await api('/1');
  assert.equal(status, 200);
  assert.deepEqual(history.map(({ actor, action, detail }) => [actor.split('@')[0], action, detail]), [
    ['ana', 'created', { title: 'Scrim' }],
    ['leo', 'edited', { fields: ['title', 'priority'] }],
    ['ana', 'moved', { from: 'pending', to: 'in_progress' }],
    ['ana', 'checklist_added', { text: 'Draft picks' }],
    ['leo', 'checklist_done', { text: 'Draft picks' }],
    ['ana', 'link_added', { title: 'Notes' }],
    ['ana', 'commented', {}],
    ['ana', 'archived', {}],
    ['leo', 'restored', {}],
  ]);
  assert.deepEqual(history.map(event => event.id), [1, 2, 3, 4, 5, 6, 7, 8, 9]);
  assert.ok(history.every(event => /^2026-01-02T03:04:\d\d\.000Z$/.test(event.createdAt)));
});

test('sub-resource routes reject unknown methods and other tasks\' items', async t => {
  const api = await start(t);
  await api('', { method: 'POST', body: { title: 'One' } });
  await api('', { method: 'POST', body: { title: 'Two' } });
  await api('/1/checklist', { method: 'POST', body: { text: 'Mine' } });
  assert.deepEqual(await api('/2/checklist/1', { method: 'DELETE' }), [404, { error: 'Checklist item not found' }]);
  assert.deepEqual(await api('/1/links', { method: 'GET' }), [405, { error: 'Method not allowed' }]);
  assert.deepEqual(await api('/1/comments/1', { method: 'PATCH', body: { body: 'x' } }), [405, { error: 'Method not allowed' }]);
  assert.equal((await api('/1'))[1].task.checklist.length, 1);
});
