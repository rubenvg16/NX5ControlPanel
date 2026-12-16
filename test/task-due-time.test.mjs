import assert from 'node:assert/strict';
import { once } from 'node:events';
import test from 'node:test';
import { createTaskServer } from '../src/tasks.mjs';

async function start(t) {
  const email = 'player@example.org';
  const server = createTaskServer({ filename: ':memory:', members: [email], authorize: () => ({ email }) });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  return async (path = '', method = 'GET', body) => {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/api/tasks${path}`, {
      method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
    return [response.status, await response.json()];
  };
}

const dated = { title: 'Review', due: '2026-07-14' };

test('dueTime survives legacy edits, participates in history and clears with null or date removal', async t => {
  const api = await start(t);
  const [status, { task }] = await api('', 'POST', { ...dated, dueTime: '00:00' });
  assert.equal(status, 201);
  assert.equal(task.dueTime, '00:00');
  assert.deepEqual(await api(), [200, { tasks: [task] }]);
  const edit = { ...dated, title: 'Review now' };
  assert.deepEqual(await api('/1', 'PUT', edit), [200, { task: { ...task, ...edit } }]);
  const timed = { ...edit, dueTime: '23:59' };
  assert.deepEqual(await api('/1', 'PUT', timed), [200, { task: { ...task, ...timed } }]);
  await api('/1', 'PUT', timed);
  const [, cleared] = await api('/1', 'PUT', { ...edit, dueTime: null });
  assert.equal('dueTime' in cleared.task, false);
  assert.equal(cleared.task.due, dated.due);
  await api('/1', 'PUT', timed);
  assert.deepEqual(await api('/1', 'PUT', { ...edit, due: null }), [200, { task: { ...cleared.task, due: null } }]);
  const [, { history }] = await api('/1');
  assert.deepEqual(history.slice(1).map(row => row.detail.fields), [
    ['title'], ['dueTime'], ['dueTime'], ['dueTime'], ['due', 'dueTime'],
  ]);
});

test('only strict HH:mm with a date is accepted; invalid writes leave list and history unchanged', async t => {
  const api = await start(t);
  assert.equal((await api('', 'POST', dated))[0], 201);
  const before = await api('/1');
  const invalid = ['', '9:30', '12:1', '24:00', '12:60', '00:00:00', ' 09:00', 0, ['09:00']];
  for (const body of [...invalid.map(dueTime => ({ ...dated, dueTime })), { title: 'No date', dueTime: '10:00' }]) {
    const error = [400, { error: 'Invalid task' }];
    assert.deepEqual(await api('', 'POST', body), error);
    assert.deepEqual(await api('/1', 'PUT', body), error);
  }
  assert.deepEqual(await api('/1'), before);
  assert.deepEqual(await api(), [200, { tasks: [before[1].task] }]);
});
