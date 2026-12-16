import assert from 'node:assert/strict';
import { once } from 'node:events';
import test from 'node:test';
import { createEventBus } from '../src/events.mjs';
import { createTaskServer } from '../src/tasks.mjs';

const alice = 'alice@example.org';
const bob = 'bob@example.org';
const at = '2030-01-01T00:00:00.000Z';
const first = { start: '2030-03-24T18:00:00.000Z', end: '2030-03-24T19:00:00.000Z' };
const second = { start: '2030-03-31T17:00:00.000Z', end: '2030-03-31T18:00:00.000Z' };
const fields = { title: 'Scrim', type: 'Entrenamientos y scrims', participants: [bob] };
const batch = { ...fields, occurrences: [first, second] };
const single = { ...fields, ...first };

async function setup(t) {
  const bus = createEventBus();
  const changes = [];
  bus.subscribe(event => changes.push(event));
  const server = createTaskServer({
    filename: ':memory:', bus, now: () => at, members: [alice, ' Bob@example.org '],
    authorize: request => ({ email: request.headers['x-user'] }),
  });
  await once(server.listen(0, '127.0.0.1'), 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  async function call(method = 'GET', path = '/calendar', body, user = alice) {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/api${path}`, {
      method, headers: { 'Content-Type': 'application/json', 'x-user': user }, body: JSON.stringify(body),
    });
    return [response.status, await response.json()];
  }
  return { call, changes };
}

test('requires authentication and only accepts collection GET/POST and occurrence PUT/DELETE', async t => {
  const { call, changes } = await setup(t);
  for (const [method, path, body] of [['GET', '/calendar'], ['POST', '/calendar', batch], ['PUT', '/calendar/1', single], ['DELETE', '/calendar/1']]) {
    assert.deepEqual(await call(method, path, body, ''), [401, { error: 'Sign-in required' }]);
  }
  assert.deepEqual(await call('PUT'), [405, { error: 'Method not allowed' }]);
  assert.deepEqual(await call('GET', '/calendar/1'), [405, { error: 'Method not allowed' }]);
  assert.deepEqual(await call('POST', '/calendar/1/comments'), [404, { error: 'Not found' }]);
  assert.deepEqual(await call(), [200, { events: [] }]);
  assert.deepEqual(changes, []);
});

test('shares chronological occurrences, edits and deletes independently and signals once per change', async t => {
  const { call, changes } = await setup(t);
  const a = { id: 1, ...single };
  const b = { id: 2, ...fields, ...second };
  assert.deepEqual(await call('POST', '/calendar', { ...batch, title: ' Scrim ' }), [201, { events: [a, b] }]);
  assert.deepEqual(await call('GET', '/calendar', undefined, bob), [200, { events: [a, b] }]);
  const edit = { title: 'A', participants: [], type: 'Reuniones', start: second.end, end: '2030-03-31T19:00:00.000Z' };
  const event = { id: 1, ...edit };
  for (let i = 0; i < 2; i++) assert.deepEqual(await call('PUT', '/calendar/1', edit, bob), [200, { event }]);
  assert.deepEqual(await call(), [200, { events: [b, event] }]);
  assert.deepEqual(await call('DELETE', '/calendar/1'), [200, { deleted: true }]);
  assert.deepEqual(await call('DELETE', '/calendar/1'), [404, { error: 'Event not found' }]);
  assert.deepEqual(await call('PUT', '/calendar/1', edit), [404, { error: 'Event not found' }]);
  assert.deepEqual(await call(), [200, { events: [b] }]);
  assert.deepEqual(changes, [alice, bob, alice].map((actor, index) => ({
    id: index + 1, at, actor, scope: 'calendar', action: 'calendar_changed',
  })));
});

test('rejects invalid batches and replacements without partial writes, skipped ids or signals', async t => {
  const { call, changes } = await setup(t);
  const invalid = [400, { error: 'Invalid calendar event' }];
  for (const occurrences of [null, [], Array(261).fill(first)]) {
    assert.deepEqual(await call('POST', '/calendar', { ...batch, occurrences }), invalid);
  }
  const one = { ...batch, occurrences: [first] };
  assert.deepEqual(await call('POST', '/calendar', one), [201, { events: [{ id: 1, ...single }] }]);
  const badFields = [
    { title: ' ' }, { title: 'x'.repeat(121) }, { type: 'reuniones' },
    { participants: undefined }, { participants: [bob, bob] }, { participants: ['outsider@example.org'] },
  ];
  for (const patch of badFields) {
    assert.deepEqual(await call('POST', '/calendar', { ...batch, ...patch }), invalid);
    assert.deepEqual(await call('PUT', '/calendar/1', { ...single, ...patch }), invalid);
  }
  for (const time of [null, {}, { ...first, start: first.end }, { ...first, end: at },
    { ...first, start: '2030-02-30T12:00:00.000Z' }, { ...first, end: '2030-03-24T19:00:00Z' },
    { ...first, end: '2030-03-24T19:00:00.000+00:00' }]) {
    assert.deepEqual(await call('POST', '/calendar', { ...batch, occurrences: [first, time] }), invalid);
    assert.deepEqual(await call('PUT', '/calendar/1', { ...fields, ...time }), invalid);
  }
  assert.deepEqual(await call(), [200, { events: [{ id: 1, ...single }] }]);
  assert.equal(changes.length, 1);
  assert.deepEqual(await call('POST', '/calendar', one), [201, { events: [{ id: 2, ...single }] }]);
  assert.equal(changes[1].id, 2);
});

test('accepts all categories and 260 dates without raising the task body limit', async t => {
  const { call, changes } = await setup(t);
  const occurrences = Array.from({ length: 260 }, (_, index) => {
    const start = Date.parse(at) + index * 7 * 86400000;
    return { start: new Date(start).toISOString(), end: new Date(start + 3600000).toISOString() };
  });
  const data = { ...fields, title: 'x'.repeat(120), participants: [alice, bob] };
  const input = { ...data, occurrences };
  assert.deepEqual(await call('POST', '/tasks', input), [413, { error: 'Request body too large' }]);
  const events = occurrences.map((time, index) => ({ ...data, ...time, id: index + 1 }));
  assert.deepEqual(await call('POST', '/calendar', input), [201, { events }]);
  assert.deepEqual(await call(), [200, { events }]);
  assert.equal(changes.length, 1);
  for (const type of ['Partidos y torneos', 'Contenido y redes', 'Otros eventos']) {
    const edit = { ...single, type };
    assert.deepEqual(await call('PUT', '/calendar/1', edit), [200, { event: { id: 1, ...edit } }]);
  }
});
