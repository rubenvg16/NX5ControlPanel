import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { createEventBus } from '../src/events.mjs';
import { createNotifications, defaultTypes } from '../src/notifications.mjs';

const alice = 'alice@example.test';
const bob = 'bob@example.test';
const phone = 'Mozilla/5.0 (Linux; Android 14) Mobile Safari/537.36';
const desktop = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)';
const settings = 'settings/notifications';
const push = 'push/subscriptions';
const off = { calendar: false, eventMinutes: 0, taskMinutes: 0 };
const endpoint = 'https://push.example.test/a';
const keys = { p256dh: 'B'.repeat(87), auth: 'A'.repeat(22) };
const sub = { endpoint, keys, mobile: true };
const notice = { title: 'NX5', body: 'Evento', url: '/#calendar' };

function setup(t, db = new DatabaseSync(':memory:')) {
  const calls = [];
  const bus = createEventBus();
  const notifications = createNotifications(db, {
    bus,
    sendNotification: async (target, payload, options) => calls.push([target.endpoint, JSON.parse(payload), options.TTL]),
  });
  t.after(() => { notifications.close(); db.close(); });
  const call = (path, method, body, email = alice, ua = phone) => notifications.handle(
    { method, headers: { 'user-agent': ua } }, {}, path,
    { user: { email }, readJson: async () => body, send: (_, status, json) => [status, json] },
  );
  return { ...notifications, calls, call, bus };
}

test('requires both explicit confirmation and a phone UA; desktop can still unsubscribe', async t => {
  const { call, mobileMembers } = setup(t);
  for (const [ua, body] of [
    [desktop, sub], ['', sub], ['iPad Mobile', sub], ['Android 14', sub], ['Android Tablet Mobile', sub],
    [phone, { endpoint, keys }], [phone, { ...sub, mobile: false }], [phone, { ...sub, mobile: 'true' }],
  ]) {
    assert.deepEqual(await call(push, 'POST', body, alice, ua), [400, { error: 'Invalid subscription' }]);
  }
  assert.deepEqual(mobileMembers(), []);
  for (const ua of [phone, 'Mozilla/5.0 (iPhone; CPU iPhone OS 17)', 'iPod touch']) {
    assert.deepEqual(await call(push, 'POST', sub, alice, ua), [201, { subscribed: true }]);
    assert.deepEqual(mobileMembers(), [alice]);
    assert.deepEqual(await call(push, 'DELETE', { endpoint }, alice, desktop), [200, { removed: true }]);
    assert.deepEqual(mobileMembers(), []);
  }
});

test('legacy devices stay silent on both paths until individually reconfirmed; types survive upgrade', async t => {
  const db = new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE notification_settings (email TEXT PRIMARY KEY, types TEXT NOT NULL) STRICT;
    CREATE TABLE push_subscriptions (endpoint TEXT PRIMARY KEY, email TEXT NOT NULL, p256dh TEXT NOT NULL, auth TEXT NOT NULL, created_at TEXT NOT NULL) STRICT;`);
  const types = { ...defaultTypes, directory: true };
  db.prepare('INSERT INTO notification_settings VALUES (?, ?)').run(alice, JSON.stringify(types));
  for (const url of [endpoint, `${endpoint}2`]) {
    db.prepare('INSERT INTO push_subscriptions VALUES (?, ?, ?, ?, ?)').run(url, alice, keys.p256dh, keys.auth, '2026-01-01');
  }
  const { call, mobileMembers, calls, bus, sendTo, publicKey } = setup(t, db);
  const publish = async () => {
    bus.publish({ action: 'resource_added', title: 'Guía', actor: bob });
    await Promise.resolve();
  };
  await publish();
  assert.deepEqual(calls, []);
  assert.deepEqual(await call(settings, 'GET'), [200, { types, alerts: off, publicKey }]);
  sendTo(alice, notice);
  assert.deepEqual(calls, []);
  assert.deepEqual(mobileMembers(), []);
  assert.equal((await call(push, 'POST', sub))[0], 201);
  await publish();
  sendTo(alice, notice);
  assert.deepEqual(calls.map(([url]) => url), [endpoint, endpoint]);
});

test('targeted push fans out immediately only to that member, with per-message TTL and shutdown guard', async t => {
  const { call, mobileMembers, calls, sendTo, close } = setup(t);
  for (const [suffix, user] of [['', alice], ['2', alice], ['3', bob]]) {
    assert.equal((await call(push, 'POST', { ...sub, endpoint: endpoint + suffix }, user))[0], 201);
  }
  assert.deepEqual(mobileMembers().sort(), [alice, bob]);
  const task = { ...notice, url: '/#tasks' };
  sendTo(alice, task, 42);
  sendTo(bob, notice);
  close();
  sendTo(bob, notice);
  assert.deepEqual(calls, [[endpoint, task, 42], [`${endpoint}2`, task, 42], [`${endpoint}3`, notice, 3600]]);
});

test('personal alert times vary independently and survive types-only updates', async t => {
  const { call, alertsFor, publicKey } = setup(t);
  const types = defaultTypes;
  const minutes = [0, 5, 10, 15, 30, 60, 120, 1440];
  for (const eventMinutes of minutes) {
    const taskMinutes = minutes.at(-1 - minutes.indexOf(eventMinutes));
    const alerts = { calendar: eventMinutes !== 0, eventMinutes, taskMinutes };
    assert.deepEqual(await call(settings, 'PUT', { types, alerts }), [200, { types, alerts, publicKey }]);
    assert.deepEqual(alertsFor(alice), alerts);
    assert.deepEqual(await call(settings, 'PUT', { types }), [200, { types, alerts, publicKey }]);
    assert.deepEqual(await call(settings, 'GET'), [200, { types, alerts, publicKey }]);
    assert.deepEqual(alertsFor(bob), off);
  }
});

test('invalid alerts reject the whole settings update', async t => {
  const { call, publicKey } = setup(t);
  const saved = { types: defaultTypes, alerts: { ...off, eventMinutes: 30 } };
  assert.equal((await call(settings, 'PUT', saved))[0], 200);
  for (const alerts of [null, [], {}, { ...off, other: 1 }, { ...off, calendar: 1 }, { ...off, taskMinutes: '60' },
    { ...off, eventMinutes: -1 }, { ...off, taskMinutes: 20 }, { ...off, eventMinutes: 1441 }]) {
    const types = { ...defaultTypes, created: false };
    assert.deepEqual(await call(settings, 'PUT', { types, alerts }), [400, { error: 'Invalid settings' }]);
    assert.deepEqual(await call(settings, 'GET'), [200, { ...saved, publicKey }]);
  }
});
