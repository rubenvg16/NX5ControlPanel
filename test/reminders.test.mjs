import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';

const ana = 'ana@example.org';
const leo = 'leo@example.org';
const other = 'other@example.org';
const task = { id: 1, title: 'Review', state: 'pending', archived: false, due: '2026-01-05', dueTime: '11:00', assignees: [ana] };
const event = { id: 1, title: 'Scrim', start: '2026-01-05T10:00:00.000Z', participants: [ana] };

async function fixture(t, filename = ':memory:') {
  const { createReminderScanner } = await import('../src/reminders.mjs');
  const data = {
    tasks: [], events: [], members: [ana, leo, other], sent: [],
    settings: new Map([ana, leo, other].map(email => [email, { calendar: false, taskMinutes: 30, eventMinutes: 60 }])),
  };
  let db, scan, clock;
  data.restart = () => {
    db?.close();
    db = new DatabaseSync(filename);
    scan = createReminderScanner(db, {
      tasks: () => data.tasks, events: () => data.events, mobileMembers: () => data.members,
      alertsFor: email => data.settings.get(email), now: () => clock,
      sendTo: (...args) => data.sent.push(args),
    });
  };
  data.at = time => {
    clock = time;
    scan();
    return data.sent.splice(0);
  };
  t.after(() => db?.close());
  data.restart();
  return data;
}

test('independent leads and recipients, late scan, persisted dedupe and changed deadlines', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'nx5-reminders-'));
  const data = await fixture(t, join(dir, 'test.sqlite'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  data.events = [{ ...event, participants: [ana, leo] }];
  data.tasks = [{ ...task, assignees: [ana, leo], state: 'in_progress' }];
  data.settings.set(leo, { calendar: true, eventMinutes: 0, taskMinutes: 10 });
  assert.deepEqual(data.at('2026-01-05T08:59:59Z'), []);
  const eventNotice = { title: 'Evento próximo', body: 'Scrim', url: '/#calendar' };
  const taskNotice = { title: 'Tarea próxima a vencer', body: 'Review', url: '/#tasks' };
  assert.deepEqual(data.at('2026-01-05T09:00:00Z'), [[ana, eventNotice, 3600]]);
  assert.deepEqual(data.at('2026-01-05T09:30:00Z'), [[ana, taskNotice, 1800]]);
  data.restart();
  assert.deepEqual(data.at('2026-01-05T09:59:50.200Z'), [[leo, taskNotice, 9]]);
  assert.deepEqual(data.at('2026-01-05T09:59:51Z'), []);
  data.events = [{ ...event, start: '2026-01-05T10:15:00.000Z' }];
  data.tasks = [{ ...task, dueTime: '11:15' }];
  assert.deepEqual(data.at('2026-01-05T10:00:00Z'), [[ana, taskNotice, 900], [ana, eventNotice, 900]]);
});

test('scan ignores ineligible, expired and removed records and rechecks preferences and membership', async t => {
  const data = await fixture(t);
  data.members = [ana, other];
  data.settings.get(ana).taskMinutes = 0;
  data.tasks = [{ ...task, assignees: [ana, leo] }];
  data.events = [{ ...event, participants: [leo] }];
  assert.deepEqual(data.at('2026-01-05T09:35:00Z'), []);
  data.tasks = [{ archived: true }, { state: 'done' }, { due: null }, { assignees: [] },
    { dueTime: '10:36' }, { dueTime: '10:35' }].map((fields, id) => ({ ...task, ...fields, id: id + 2 }));
  data.events = [{ ...event, id: 2, participants: [] }, { ...event, id: 3, start: '2026-01-05T09:36:00.000Z' }];
  data.members.push(leo);
  data.settings.get(ana).taskMinutes = 30;
  assert.deepEqual(data.at('2026-01-05T09:36:00Z'), []);
  data.tasks = [task];
  data.events = [event];
  assert.deepEqual(data.at('2026-01-05T09:37:00Z').map(([email, notice]) => [email, notice.url]),
    [[ana, '/#tasks'], [ana, '/#calendar']]);
});

test('Madrid local deadlines: summer default, spring gap shifts forward, autumn overlap uses first instant', async t => {
  const data = await fixture(t);
  for (const [due, dueTime, utc] of [
    ['2026-03-29', '02:30', '01:30'], ['2026-07-14', undefined, '21:59'], ['2026-10-25', '02:30', '00:30'],
  ]) {
    data.tasks = [{ ...task, due, dueTime }];
    const deadline = Date.parse(`${due}T${utc}:00Z`);
    assert.deepEqual(data.at(new Date(deadline - 1800001).toISOString()), []);
    assert.deepEqual(data.at(new Date(deadline - 1800000).toISOString()).map(args => args[2]), [1800]);
  }
});
