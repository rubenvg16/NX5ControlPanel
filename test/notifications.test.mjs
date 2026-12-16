import assert from 'node:assert/strict';
import { once } from 'node:events';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import vm from 'node:vm';
import test from 'node:test';
import { createEventBus } from '../src/events.mjs';
import { createTaskServer } from '../src/tasks.mjs';

const alice = 'alice@gmail.com';
const bob = 'bob@gmail.com';
const carol = 'carol@gmail.com';
const keys = { p256dh: 'B'.repeat(87), auth: 'A'.repeat(22) };
const endpoint = user => `https://push.example.test/send/${user.split('@')[0]}`;
const allTypes = ['created', 'moved', 'edited', 'assigned', 'commented', 'checklist', 'links', 'archive', 'directory'];
const defaults = { created: true, moved: true, edited: false, assigned: true, commented: true, checklist: false, links: false, archive: false, directory: false };
const everything = Object.fromEntries(allTypes.map(type => [type, true]));
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const until = async check => {
  for (let i = 0; i < 100 && !check(); i++) await wait(10);
  assert.ok(check(), 'timed out waiting');
};

async function start(t, { send, vapidFile, dir, members = [alice, bob, carol] } = {}) {
  dir ??= await mkdtemp(join(tmpdir(), 'lol-notify-'));
  const bus = createEventBus();
  const calls = [];
  const sendNotification = send ?? (async (subscription, payload, options) => { calls.push({ subscription, payload: JSON.parse(payload), options }); });
  const logs = [];
  const authorize = request => request.headers['x-user'] ? { email: request.headers['x-user'], name: request.headers['x-name'] ?? null } : false;
  const server = createTaskServer({ filename: join(dir, 'tasks.sqlite'), authorize, members, bus, now: () => '2030-01-01T00:00:00.000Z', sendNotification, vapidFile: vapidFile ?? join(dir, 'vapid.json'), log: message => logs.push(message) });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}/api`;
  let closed = false;
  const close = () => closed ? Promise.resolve() : new Promise(resolve => { closed = true; server.close(resolve); });
  t.after(async () => { await close(); await rm(dir, { recursive: true, force: true }); });
  const call = async (path, method, body, user = alice, raw) => {
    const response = await fetch(`${base}${path}`, { method, headers: { 'User-Agent': 'Mozilla/5.0 (iPhone) Mobile', 'Content-Type': 'application/json', 'x-user': user, ...(user === alice ? { 'x-name': 'Alicia' } : {}) }, body: raw ?? (body === undefined ? undefined : JSON.stringify(body)) });
    return [response.status, await response.json(), response];
  };
  const subscribe = async user => assert.equal((await call('/push/subscriptions', 'POST', { mobile: true, endpoint: endpoint(user), keys }, user))[0], 201);
  const prefs = async (user, types) => assert.equal((await call('/settings/notifications', 'PUT', { types }, user))[0], 200);
  return { call, calls, logs, bus, subscribe, prefs, dir, close, base };
}

test('serves the defaults, a public key and round-trips preferences', async t => {
  const { call } = await start(t);
  const [status, body] = await call('/settings/notifications', 'GET');
  assert.equal(status, 200);
  assert.deepEqual(body.types, defaults);
  assert.match(body.publicKey, /^[A-Za-z0-9_-]{80,100}$/);
  const types = { ...defaults, edited: true, created: false };
  const [putStatus, put] = await call('/settings/notifications', 'PUT', { types });
  assert.equal(putStatus, 200);
  assert.deepEqual(put, { types, alerts: { calendar: false, eventMinutes: 0, taskMinutes: 0 }, publicKey: body.publicKey });
  assert.deepEqual((await call('/settings/notifications', 'GET'))[1].types, types);
  assert.deepEqual((await call('/settings/notifications', 'GET', undefined, bob))[1].types, defaults);
});

test('rejects invalid preferences and leaves them unchanged', async t => {
  const { call } = await start(t);
  const saved = { ...defaults, edited: true };
  await call('/settings/notifications', 'PUT', { types: saved });
  const bad = [
    { types: { ...saved, created: 'yes' } },
    { types: { ...saved, extra: true } },
    { types: Object.fromEntries(Object.entries(saved).filter(([key]) => key !== 'moved')) },
    { types: [] },
    { types: null },
    { types: saved, other: 1 },
    {},
  ];
  for (const body of bad) assert.deepEqual((await call('/settings/notifications', 'PUT', body)).slice(0, 2), [400, { error: 'Invalid settings' }]);
  assert.equal((await call('/settings/notifications', 'PUT', undefined, alice, '{nope')).at(0), 400);
  assert.deepEqual((await call('/settings/notifications', 'GET'))[1].types, saved);
});

test('requires sign-in and answers 405 with Allow', async t => {
  const { call, base } = await start(t);
  for (const [path, method] of [['/settings/notifications', 'GET'], ['/settings/notifications', 'PUT'], ['/push/subscriptions', 'POST'], ['/push/subscriptions', 'DELETE']]) {
    const response = await fetch(`${base}${path}`, { method, headers: { 'Content-Type': 'application/json' }, body: method === 'GET' ? undefined : '{}' });
    assert.equal(response.status, 401, `${method} ${path}`);
  }
  const settings = await call('/settings/notifications', 'POST', {});
  assert.deepEqual([settings[0], settings[2].headers.get('allow')], [405, 'GET, PUT']);
  const subscriptions = await call('/push/subscriptions', 'GET');
  assert.deepEqual([subscriptions[0], subscriptions[2].headers.get('allow')], [405, 'POST, DELETE']);
});

test('validates subscriptions and removes only your own', async t => {
  const { call, subscribe, calls } = await start(t);
  const good = { mobile: true, endpoint: endpoint(alice), keys };
  const bad = [
    { ...good, endpoint: 'http://push.example.test/x' },
    { ...good, endpoint: `https://push.example.test/${'x'.repeat(2048)}` },
    { ...good, endpoint: 'not a url' },
    { ...good, endpoint: 5 },
    { mobile: true, endpoint: good.endpoint },
    { ...good, keys: { p256dh: keys.p256dh } },
    { ...good, keys: { ...keys, auth: 'a b' } },
    { ...good, keys: { ...keys, p256dh: 'A' } },
    { ...good, keys: { ...keys, auth: 'A'.repeat(200) } },
    { ...good, keys: { ...keys, extra: 'AAAA' } },
    { ...good, extra: 1 },
  ];
  for (const body of bad) assert.deepEqual((await call('/push/subscriptions', 'POST', body)).slice(0, 2), [400, { error: 'Invalid subscription' }]);
  await call('/settings/notifications', 'PUT', { types: everything }, bob);
  await subscribe(bob);
  assert.equal((await call('/tasks', 'POST', { title: 'Uno', description: 'x' }, alice))[0], 201);
  await until(() => calls.length === 1);
  calls.length = 0;
  // Bad requests did not register alice: bob's action reaches nobody else.
  await call('/tasks', 'POST', { title: 'Dos', description: 'x' }, bob);
  await wait(50);
  assert.equal(calls.length, 0);
  assert.equal((await call('/push/subscriptions', 'POST', good))[0], 201);
  // Someone else's endpoint: 404, and it keeps working.
  assert.deepEqual((await call('/push/subscriptions', 'DELETE', { endpoint: endpoint(alice) }, bob)).slice(0, 2), [404, { error: 'Subscription not found' }]);
  assert.deepEqual((await call('/push/subscriptions', 'DELETE', { endpoint: 'https://push.example.test/unknown' })).slice(0, 2), [404, { error: 'Subscription not found' }]);
  assert.equal((await call('/push/subscriptions', 'DELETE', {}))[0], 400);
  await call('/tasks', 'POST', { title: 'Tres', description: 'x' }, bob);
  await until(() => calls.length === 1);
  assert.equal(calls[0].subscription.endpoint, endpoint(alice));
  assert.equal((await call('/push/subscriptions', 'DELETE', { endpoint: endpoint(alice) }))[0], 200);
  calls.length = 0;
  await call('/tasks', 'POST', { title: 'Cuatro', description: 'x' }, bob);
  await wait(50);
  assert.equal(calls.length, 0);
});

test('maps every action to one Spanish notification for the other members only', async t => {
  const { call, calls, bus, subscribe, prefs } = await start(t);
  await prefs(bob, everything);
  await subscribe(alice);
  await subscribe(bob);
  const received = async work => {
    calls.length = 0;
    await work();
    await wait(60);
    return calls.map(({ payload }) => payload);
  };
  const as = (path, method, body) => call(path, method, body, carol);
  const bodies = async work => (await received(work)).map(payload => payload.body);
  // carol is the actor and never subscribed; bob has everything on, alice the defaults.
  const task = await received(() => as('/tasks', 'POST', { title: 'Reservar sala', description: 'x' }));
  assert.deepEqual(task.map(payload => payload.body), ['carol creó la tarea «Reservar sala»', 'carol creó la tarea «Reservar sala»']);
  assert.deepEqual(task[0], { title: 'NX5', body: 'carol creó la tarea «Reservar sala»', tag: 'task-1', url: '/' });
  assert.deepEqual(await bodies(() => as('/tasks/1', 'PATCH', { state: 'done' })), ['carol movió «Reservar sala» a Hecha', 'carol movió «Reservar sala» a Hecha']);
  // Only bob (edited enabled) is told about edits.
  assert.deepEqual(await bodies(() => as('/tasks/1', 'PUT', { title: 'Reservar sala', description: 'otra', assignees: [] })), ['carol editó la tarea «Reservar sala» (descripción)']);
  assert.deepEqual(await bodies(() => as('/tasks/1/comments', 'POST', { body: 'hola' })), ['carol comentó la tarea «Reservar sala»', 'carol comentó la tarea «Reservar sala»']);
  assert.deepEqual(await bodies(() => as('/tasks/1/checklist', 'POST', { text: 'Llamar' })), ['carol añadió la subtarea «Llamar» en «Reservar sala»']);
  assert.deepEqual(await bodies(() => as('/tasks/1/links', 'POST', { title: 'Guía', url: 'https://example.com/g' })), ['carol añadió el enlace «Guía» en «Reservar sala»']);
  assert.deepEqual(await bodies(() => as('/tasks/1', 'PATCH', { archived: true })), ['carol archivó la tarea «Reservar sala»']);
  assert.deepEqual(await bodies(() => as('/tasks/1', 'PATCH', { archived: false })), ['carol restauró la tarea «Reservar sala»']);
  await as('/tasks/1', 'PATCH', { archived: true });
  assert.deepEqual(await bodies(() => as('/tasks/1', 'DELETE')), ['carol eliminó la tarea «Reservar sala»']);
  assert.deepEqual(await bodies(() => as('/resources', 'POST', { name: 'Drive', category: 'drive', description: 'Docs', url: 'https://example.com/d' })), ['carol añadió «Drive» al directorio']);
  assert.deepEqual(await bodies(() => as('/resources/1', 'PUT', { name: 'Drive 2', category: 'drive', description: 'Docs', url: 'https://example.com/d' })), ['carol editó «Drive 2» en el directorio']);
  // Types that never notify.
  const [, one] = await as('/tasks', 'POST', { title: 'A', description: 'x' });
  await as('/tasks', 'POST', { title: 'B', description: 'x' });
  const [, comment] = await as(`/tasks/${one.task.id}/comments`, 'POST', { body: 'x' });
  assert.deepEqual(await received(() => as(`/tasks/${one.task.id}/comments/${comment.comments.at(-1).id}`, 'DELETE')), []);
  assert.deepEqual(await received(() => as(`/tasks/${one.task.id}`, 'PATCH', { state: 'pending', index: 1 })), []);
  assert.deepEqual(await received(() => { bus.publish({ scope: 'tasks', taskId: 9, resourceId: null, action: 'reordered', actor: carol, title: 'Z', detail: { state: 'pending' }, state: 'pending', assignees: [], addedAssignees: [] }); }), []);
});

test('task time edits use the Spanish field label in phone notifications', async t => {
  const { call, calls, subscribe, prefs } = await start(t);
  assert.equal((await call('/tasks', 'POST', { title: 'Draft', due: '2030-01-02' }))[0], 201);
  await subscribe(bob);
  await prefs(bob, everything);
  assert.equal((await call('/tasks/1', 'PUT', { title: 'Draft', due: '2030-01-02', dueTime: '12:00' }))[0], 200);
  assert.deepEqual(calls.map(c => c.payload.body), ['Alicia editó la tarea «Draft» (hora límite)']);
});

test('task and directory broadcasts respect current invites after restart, including an empty team', async t => {
  const seed = await start(t);
  for (const user of [bob, carol]) {
    await seed.subscribe(user);
    await seed.prefs(user, everything);
  }
  await seed.close();
  for (const members of [[alice, carol], []]) {
    const { call, calls, close } = await start(t, { dir: seed.dir, members });
    assert.equal((await call('/tasks', 'POST', { title: 'Draft' }))[0], 201);
    assert.equal((await call('/resources', 'POST', { name: 'Drive', category: 'drive', description: 'Docs', url: `https://example.com/${members.length}` }))[0], 201);
    await close();
    assert.deepEqual(calls.map(c => [c.subscription.endpoint, c.payload.body]), members.length ? [
      [endpoint(carol), 'Alicia creó la tarea «Draft»'],
      [endpoint(carol), 'Alicia añadió «Drive» al directorio'],
    ] : []);
  }
});

test('uses member names, then the email local part', async t => {
  const { call, calls, subscribe } = await start(t);
  await subscribe(bob);
  await call('/tasks', 'POST', { title: 'Una', description: 'x' }, alice);
  await until(() => calls.length === 1);
  assert.equal(calls[0].payload.body, 'Alicia creó la tarea «Una»');
  await call('/tasks', 'POST', { title: 'Dos', description: 'x' }, carol);
  await until(() => calls.length === 2);
  assert.equal(calls[1].payload.body, 'carol creó la tarea «Dos»');
});

test('assigned takes precedence and respects each person\'s choice', async t => {
  const { call, calls, subscribe, prefs } = await start(t);
  await subscribe(alice);
  await subscribe(bob);
  await subscribe(carol);
  await prefs(bob, { ...everything });
  await prefs(carol, { ...defaults, assigned: false, created: true });
  const create = { title: 'Revisar', description: 'x', assignees: [bob, carol, alice] };
  await call('/tasks', 'POST', create, alice);
  await wait(80);
  // alice is the actor; bob gets exactly one «te asignó»; carol disabled assigned, so she falls back to «creó».
  assert.deepEqual(calls.map(({ payload, subscription }) => [subscription.endpoint, payload.body]), [
    [endpoint(bob), 'Alicia te asignó la tarea «Revisar»'],
    [endpoint(carol), 'Alicia creó la tarea «Revisar»'],
  ]);
  calls.length = 0;
  // A plain edit reaches only bob (the only one with «edited» on); carol and the actor get nothing.
  await call('/tasks/1', 'PUT', { ...create, title: 'Revisar 2' }, alice);
  await until(() => calls.length === 1);
  await wait(40);
  assert.deepEqual(calls.map(({ payload, subscription }) => [subscription.endpoint, payload.body]), [[endpoint(bob), 'Alicia editó la tarea «Revisar 2» (título)']]);
  calls.length = 0;
  // Newly assigned by an edit: bob has «edited» on too, but still receives exactly one «te asignó».
  await call('/tasks', 'POST', { title: 'Otra', description: 'x' }, alice);
  await until(() => calls.length >= 2);
  await wait(40);
  calls.length = 0;
  await call('/tasks/2', 'PUT', { title: 'Otra', description: 'x', assignees: [bob] }, alice);
  await until(() => calls.length === 1);
  await wait(40);
  assert.deepEqual(calls.map(({ payload, subscription }) => [subscription.endpoint, payload.body]), [[endpoint(bob), 'Alicia te asignó la tarea «Otra»']]);
});

test('does nothing for disabled types and sends with VAPID options', async t => {
  const { call, calls, subscribe, prefs } = await start(t);
  await subscribe(bob);
  await prefs(bob, { ...defaults, moved: false, created: false, commented: false, assigned: false });
  await call('/tasks', 'POST', { title: 'T', description: 'x', assignees: [bob] });
  await call('/tasks/1', 'PATCH', { state: 'done' });
  await wait(60);
  assert.equal(calls.length, 0);
  await prefs(bob, defaults);
  await call('/tasks/1', 'PATCH', { state: 'pending' });
  await until(() => calls.length === 1);
  assert.deepEqual(calls[0].subscription, { endpoint: endpoint(bob), keys });
  const { vapidDetails } = calls[0].options;
  assert.match(vapidDetails.subject, /^(mailto:|https:\/\/)/);
  assert.match(vapidDetails.publicKey, /^[A-Za-z0-9_-]+$/);
  assert.ok(vapidDetails.privateKey);
});

test('deletes a subscription the push service reports gone and logs without secrets', async t => {
  const attempts = [];
  const send = async subscription => {
    attempts.push(subscription.endpoint);
    throw Object.assign(new Error(`failed ${subscription.endpoint} ${keys.auth}`), { statusCode: subscription.endpoint.endsWith('/bob') ? 410 : 500 });
  };
  const { call, subscribe, logs } = await start(t, { send });
  await subscribe(bob);
  await subscribe(carol);
  const [status] = await call('/tasks', 'POST', { title: 'T', description: 'x' });
  assert.equal(status, 201);
  await until(() => attempts.length === 2);
  await wait(40);
  // Gone: removed (so deleting now says 404); transient failure: kept.
  assert.equal((await call('/push/subscriptions', 'DELETE', { endpoint: endpoint(bob) }, bob))[0], 404);
  assert.equal((await call('/push/subscriptions', 'DELETE', { endpoint: endpoint(carol) }, carol))[0], 200);
  assert.ok(logs.length >= 1);
  const text = JSON.stringify(logs);
  for (const secret of [keys.auth, keys.p256dh, 'push.example.test']) assert.ok(!text.includes(secret), `log leaked ${secret}`);
});

test('a hanging or failing sender never blocks the request', async t => {
  const { call, subscribe, logs } = await start(t, { send: () => new Promise(() => {}) });
  await subscribe(bob);
  const started = Date.now();
  assert.equal((await call('/tasks', 'POST', { title: 'T', description: 'x' }))[0], 201);
  assert.ok(Date.now() - started < 2000);
  const throwing = await start(t, { send: () => { throw new Error('boom'); } });
  await throwing.subscribe(bob);
  assert.equal((await throwing.call('/tasks', 'POST', { title: 'T', description: 'x' }))[0], 201);
  await until(() => throwing.logs.length >= 1);
  assert.deepEqual(logs, []);
});

test('generates the VAPID keys once and reuses them', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'lol-vapid-'));
  const vapidFile = join(dir, 'nested', 'vapid.json');
  const first = await start(t, { dir, vapidFile });
  assert.ok(existsSync(vapidFile));
  const stored = JSON.parse(readFileSync(vapidFile, 'utf8'));
  assert.deepEqual(Object.keys(stored).sort(), ['privateKey', 'publicKey']);
  if (process.platform !== 'win32') assert.equal(statSync(vapidFile).mode & 0o077, 0);
  const { publicKey } = (await first.call('/settings/notifications', 'GET'))[1];
  assert.equal(publicKey, stored.publicKey);
  await first.close();
  const second = await start(t, { dir: await mkdtemp(join(tmpdir(), 'lol-vapid2-')), vapidFile });
  assert.equal((await second.call('/settings/notifications', 'GET'))[1].publicKey, stored.publicKey);
  assert.deepEqual(JSON.parse(readFileSync(vapidFile, 'utf8')), stored);
  await rm(dir, { recursive: true, force: true });
});

const goodKeys = { p256dh: `B${'A'.repeat(86)}`, auth: 'A'.repeat(22) };

test('a push result arriving after shutdown is ignored', async t => {
  const rejections = [];
  const onRejection = reason => rejections.push(reason);
  process.on('unhandledRejection', onRejection);
  t.after(() => process.off('unhandledRejection', onRejection));
  let reject;
  let started = false;
  const send = () => new Promise((_, fail) => { started = true; reject = fail; });
  const { call, subscribe, close, logs } = await start(t, { send });
  await subscribe(bob);
  assert.equal((await call('/tasks', 'POST', { title: 'T', description: 'x' }))[0], 201);
  await until(() => started);
  await close();
  reject(Object.assign(new Error('gone'), { statusCode: 410 }));
  await wait(100);
  assert.deepEqual(rejections, []);
  assert.deepEqual(logs, []);
});

test('rejects endpoints whose host is an IP literal or localhost', async t => {
  const { call } = await start(t);
  const hosts = ['127.0.0.1', '10.0.0.5', '192.168.1.20', '8.8.8.8', '2130706433', '[::1]', '[fd00::1]', '[2001:db8::1]', '[::ffff:127.0.0.1]', 'localhost', 'LOCALHOST.', 'app.localhost'];
  for (const host of hosts) {
    assert.deepEqual((await call('/push/subscriptions', 'POST', { mobile: true, endpoint: `https://${host}/send/x`, keys })).slice(0, 2), [400, { error: 'Invalid subscription' }], host);
  }
  assert.equal((await call('/push/subscriptions', 'POST', { mobile: true, endpoint: 'https://fcm.googleapis.com:443/fcm/send/abc', keys }))[0], 201);
});

test('keeps at most 10 subscriptions per member, dropping the oldest', async t => {
  const { call, calls } = await start(t);
  await call('/settings/notifications', 'PUT', { types: defaults });
  const url = (user, n) => `https://push.example.test/${user}/${n}`;
  for (let n = 0; n < 11; n++) assert.equal((await call('/push/subscriptions', 'POST', { mobile: true, endpoint: url('a', n), keys }))[0], 201);
  assert.equal((await call('/push/subscriptions', 'POST', { mobile: true, endpoint: url('b', 0), keys }, bob))[0], 201);
  // Re-registering a known endpoint does not count as a new one.
  assert.equal((await call('/push/subscriptions', 'POST', { mobile: true, endpoint: url('a', 5), keys }))[0], 201);
  assert.equal((await call('/tasks', 'POST', { title: 'T', description: 'x' }, carol))[0], 201);
  await until(() => calls.length >= 11);
  await wait(50);
  const sent = calls.map(call => call.subscription.endpoint).sort();
  assert.deepEqual(sent, [...Array.from({ length: 10 }, (_, n) => url('a', n + 1)), url('b', 0)].sort());
  assert.equal((await call('/push/subscriptions', 'DELETE', { endpoint: url('a', 0) }))[0], 404);
  assert.equal((await call('/push/subscriptions', 'DELETE', { endpoint: url('a', 10) }))[0], 200);
});

test('the service worker only opens same-origin paths', async () => {
  const source = readFileSync(new URL('../public/sw.js', import.meta.url), 'utf8');
  const shown = [];
  const listeners = {};
  const self = { navigator: { userAgent: 'Mozilla/5.0 (Android 14; Mobile)' }, addEventListener: (name, listener) => { listeners[name] = listener; }, registration: { showNotification: async (title, options) => { shown.push(options.data.url); } } };
  vm.runInNewContext(source, { self, URL });
  for (const [url, expected] of [['/tasks/1', '/tasks/1'], ['//evil.example/x', '/'], ['/\\evil.example', '/'], ['https://evil.example/', '/'], ['evil', '/'], [5, '/']]) {
    shown.length = 0;
    let pending;
    listeners.push({ data: { json: () => ({ url, title: 'NX5' }) }, waitUntil: promise => { pending = promise; } });
    await pending;
    assert.deepEqual(shown, [expected], String(url));
  }
});

test('a corrupt or malformed VAPID file fails at startup without echoing its contents', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'lol-badvapid-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const { writeFileSync } = await import('node:fs');
  const file = join(dir, 'vapid.json');
  const valid = JSON.parse(readFileSync((await start(t)).dir + '/vapid.json', 'utf8'));
  const cases = [
    '{"privateKey":"TOPSECRETVALUE", broken',
    'null',
    JSON.stringify({ publicKey: valid.publicKey, privateKey: 'TOPSECRET+/=value' }),
    JSON.stringify({ publicKey: 'short', privateKey: valid.privateKey }),
    JSON.stringify({ publicKey: valid.publicKey, privateKey: `${valid.privateKey}AAAA` }),
    JSON.stringify({ publicKey: `${valid.publicKey}AAAA`, privateKey: valid.privateKey }),
  ];
  for (const content of cases) {
    writeFileSync(file, content);
    let error;
    try {
      createTaskServer({ filename: ':memory:', members: [alice], vapidFile: file });
    } catch (caught) {
      error = caught;
    }
    assert.ok(error, content);
    assert.equal(error.message, `Invalid VAPID key file: ${file}`);
    for (const secret of ['TOPSECRET', valid.privateKey]) assert.ok(!String(error.message).includes(secret));
  }
  writeFileSync(file, JSON.stringify(valid));
  const server = createTaskServer({ filename: ':memory:', members: [alice], vapidFile: file });
  server.close();
});

test('no notification or subscription response or log contains the private key', async t => {
  const send = async () => { throw Object.assign(new Error('boom'), { statusCode: 500 }); };
  const { call, subscribe, logs, dir, base } = await start(t, { send });
  const { privateKey } = JSON.parse(readFileSync(join(dir, 'vapid.json'), 'utf8'));
  const bodies = [];
  const raw = async (path, method, body, user = alice, contentType = 'application/json') => {
    const response = await fetch(`${base}${path}`, { method, headers: { 'User-Agent': 'Mozilla/5.0 (iPhone) Mobile', 'Content-Type': contentType, ...(user ? { 'x-user': user } : {}) }, body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body) });
    bodies.push(`${[...response.headers].join()}\n${await response.text()}`);
  };
  await subscribe(bob);
  const sub = { mobile: true, endpoint: endpoint(alice), keys };
  for (const [path, method, body, user, type] of [
    ['/settings/notifications', 'GET'], ['/settings/notifications', 'PUT', { types: everything }], ['/settings/notifications', 'PUT', { types: 1 }],
    ['/settings/notifications', 'PUT', '{nope'], ['/settings/notifications', 'PUT', '{}', alice, 'text/plain'], ['/settings/notifications', 'POST', {}], ['/settings/notifications', 'GET', undefined, null],
    ['/push/subscriptions', 'POST', sub], ['/push/subscriptions', 'POST', { endpoint: 'x' }], ['/push/subscriptions', 'POST', '[]'],
    ['/push/subscriptions', 'GET'], ['/push/subscriptions', 'DELETE', { endpoint: sub.endpoint }, bob], ['/push/subscriptions', 'DELETE', { endpoint: sub.endpoint }],
    ['/push/subscriptions', 'DELETE', {}], ['/push/subscriptions', 'POST', sub, null],
  ]) await raw(path, method, body, user, type);
  await call('/tasks', 'POST', { title: 'T', description: 'x' });
  await until(() => logs.length >= 1);
  assert.ok(bodies.length > 10);
  for (const text of [...bodies, ...logs]) assert.ok(!text.includes(privateKey), 'private key leaked');
});

test('another member deleting your endpoint gets 404 and you keep receiving pushes', async t => {
  const { call, calls, subscribe } = await start(t);
  await subscribe(alice);
  assert.deepEqual((await call('/push/subscriptions', 'DELETE', { endpoint: endpoint(alice) }, bob)).slice(0, 2), [404, { error: 'Subscription not found' }]);
  assert.equal((await call('/tasks', 'POST', { title: 'T', description: 'x' }, bob))[0], 201);
  await until(() => calls.length === 1);
  assert.equal(calls[0].subscription.endpoint, endpoint(alice));
});

test('a failed commit answers 500 with no event and no push', async t => {
  const { call, calls, subscribe, bus, dir, logs } = await start(t);
  await subscribe(bob);
  const events = [];
  bus.subscribe(event => events.push(event));
  const db = new DatabaseSync(join(dir, 'tasks.sqlite'));
  db.exec(`CREATE TABLE bad_parent (id INTEGER PRIMARY KEY);
    CREATE TABLE bad_child (parent INTEGER REFERENCES bad_parent (id) DEFERRABLE INITIALLY DEFERRED);
    CREATE TRIGGER bad_commit AFTER INSERT ON task_events BEGIN INSERT INTO bad_child VALUES (999); END;`);
  db.close();
  const [status, body] = await call('/tasks', 'POST', { title: 'T', description: 'x' });
  assert.deepEqual([status, body], [500, { error: 'Task service unavailable' }]);
  await wait(80);
  assert.deepEqual(events, []);
  assert.deepEqual(calls, []);
  assert.deepEqual(logs, []);
  assert.deepEqual((await call('/tasks', 'GET'))[1], { tasks: [] });
});
