import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createEventBus } from '../src/events.mjs';
import { createTaskServer } from '../src/tasks.mjs';

const [actor, bob, cara, off, panel] = ['a', 'b', 'c', 'd', 'e'].map(name => `${name}@example.org`);
const team = [actor, bob, cara, off, panel];
const at = '2030-01-01T10:00:00.000Z';
const time = { start: '2030-01-01T10:30:00.000Z', end: '2030-01-01T11:00:00.000Z' };
const batch = participants => ({ title: 'Scrim', type: 'Reuniones', participants, occurrences: [time] });
const endpoint = email => `https://push.example.org/${email}`;

async function start(t, { filename = ':memory:', members = team, now = () => at, fail = false } = {}) {
  const bus = createEventBus();
  const changes = [], pushes = [];
  bus.subscribe(event => changes.push(event));
  const server = createTaskServer({
    filename, members, bus, now, reminderIntervalMs: 1000,
    authorize: request => ({ email: request.headers['x-user'] }),
    log() {},
    async sendNotification({ endpoint }, payload, { TTL }) {
      pushes.push({ endpoint, ...JSON.parse(payload), TTL });
      if (fail) throw new Error('offline');
    },
  });
  await once(server.listen(0, '127.0.0.1'), 'listening');
  const close = () => new Promise(resolve => server.close(resolve));
  t.after(() => server.listening && close());
  const base = `http://127.0.0.1:${server.address().port}/api/`;
  async function call(path, method, body, email = actor) {
    const response = await fetch(base + path, { method, body: JSON.stringify(body), headers: {
      'x-user': email, 'content-type': 'application/json', 'user-agent': 'iPhone',
    } });
    const data = await response.json();
    assert.equal(response.status, method === 'POST' ? 201 : 200, JSON.stringify(data));
    return data;
  }
  async function optIn(email, calendar = true) {
    const { types } = await call('settings/notifications', 'GET', undefined, email);
    await call('settings/notifications', 'PUT', {
      types: { ...types, created: false, assigned: false }, alerts: { calendar, eventMinutes: 30, taskMinutes: 60 },
    }, email);
    if (email !== panel) await call('push/subscriptions', 'POST', {
      mobile: true, endpoint: endpoint(email), keys: { p256dh: 'a'.repeat(87), auth: 'b'.repeat(22) },
    }, email);
  }
  async function stream(email) {
    const response = await fetch(base + 'events', { headers: { 'x-user': email }, signal: AbortSignal.timeout(5000) });
    const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
    let buffer = '';
    async function next() {
      while (!buffer.includes('\n\n')) {
        const { done, value } = await reader.read();
        assert.equal(done, false);
        buffer += value;
      }
      const end = buffer.indexOf('\n\n');
      const message = buffer.slice(0, end);
      buffer = buffer.slice(end + 2);
      return JSON.parse(message.split('data: ')[1]);
    }
    assert.deepEqual(await next(), { me: email });
    return next;
  }
  return { call, optIn, stream, close, pushes, changes };
}

test('calendar refresh stays public and only opted-in participants get private changes, even when push fails', async t => {
  const { call, optIn, stream, changes, pushes } = await start(t, { fail: true });
  for (const email of team) await optIn(email, email !== off);
  const readers = await Promise.all(team.map(stream));
  async function check(id, eligible, title, body) {
    const generic = { id, scope: 'calendar', action: 'calendar_changed', actor, at };
    assert.equal(changes.length, id);
    assert.deepEqual(changes.at(-1), generic);
    assert.deepEqual(await Promise.all(readers.map(next => next())), team.map(email =>
      eligible.includes(email) ? { ...generic, noticeForMe: true } : generic));
    assert.deepEqual(pushes.splice(0), [{ endpoint: endpoint(eligible[0]), title, body, url: '/#calendar', TTL: 3600 }]);
  }
  await call('calendar', 'POST', batch([actor, bob, off, panel]));
  await check(1, [bob, panel], 'Evento creado', 'Scrim');
  const edit = { ...time, title: 'Final', type: 'Reuniones', participants: [cara, actor, off] };
  await call('calendar/1', 'PUT', edit);
  await check(2, [cara], 'Evento actualizado', 'Final');
  await call('calendar/1', 'PUT', edit);
  await call('calendar/1', 'DELETE');
  await check(3, [cara], 'Evento cancelado', 'Final');
  assert.deepEqual(await call('calendar', 'GET'), { events: [] });
});

test('startup and periodic scans use current invites, independent windows, durable claims and fresh task identities', async t => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const dir = await mkdtemp(join(tmpdir(), 'mobile-reminders-'));
  const filename = join(dir, 'test.sqlite');
  let instant = '2030-01-01T08:00:00.000Z';
  let clockReads = 0;
  const now = () => {
    clockReads++;
    return instant;
  };
  const seed = await start(t, { filename, now });
  try {
    for (const email of [actor, bob, cara]) await seed.optIn(email);
    await seed.call('calendar', 'POST', batch([actor, bob]));
    const task = { title: 'Draft', due: '2030-01-01', dueTime: '12:00', assignees: [actor, bob] };
    await seed.call('tasks', 'POST', task);
    await seed.close();
    instant = at;
    const options = { filename, members: [actor, cara], now };
    const live = await start(t, options);
    const reminder = { endpoint: endpoint(actor), title: 'Tarea próxima a vencer', body: 'Draft', url: '/#tasks', TTL: 3600 };
    assert.deepEqual(live.pushes.splice(0), [reminder,
      { endpoint: endpoint(actor), title: 'Evento próximo', body: 'Scrim', url: '/#calendar', TTL: 1800 }]);
    await live.call('calendar/1', 'DELETE');
    await live.call('tasks/1', 'PATCH', { archived: true });
    await live.call('tasks/1', 'DELETE');
    await live.call('tasks', 'POST', { ...task, assignees: [actor] });
    await live.call('tasks', 'POST', { title: 'Night', due: task.due, assignees: [cara] });
    t.mock.timers.tick(1000);
    assert.deepEqual(live.pushes.splice(0), [reminder]);
    await live.close();
    const restart = await start(t, options);
    assert.deepEqual(restart.pushes, []);
    instant = '2030-01-01T22:29:00.000Z';
    t.mock.timers.tick(1000);
    assert.deepEqual(restart.pushes, [{ ...reminder, endpoint: endpoint(cara), body: 'Night', TTL: 1800 }]);
    await restart.close();
    const readsOnClose = clockReads;
    t.mock.timers.tick(1000);
    assert.equal(clockReads, readsOnClose);
    assert.deepEqual(seed.pushes.map(push => push.title), ['Evento creado']);
  } finally {
    t.after(() => rm(dir, { recursive: true, force: true }));
  }
});
