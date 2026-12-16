import assert from 'node:assert/strict';
import test from 'node:test';
import { createLiveConnection, createSseParser, describeChange, shouldNotify, urlBase64ToUint8Array } from '../public/live.js';

const settle = async () => { for (let i = 0; i < 10; i++) await new Promise(resolve => setImmediate(resolve)); };
const encoder = new TextEncoder();

function parse(chunks) {
  const messages = [];
  const parser = createSseParser(message => messages.push(message));
  for (const chunk of chunks) parser.push(chunk);
  return messages;
}

test('parser reads ready and change events, ignores ping comments', () => {
  const wire = ': ping\n\nevent: ready\ndata: {"me":"ana@gmail.com"}\n\n: ping\n\nevent: change\ndata: {"id":1}\n\n';
  assert.deepEqual(parse([wire]), [{ event: 'ready', data: '{"me":"ana@gmail.com"}' }, { event: 'change', data: '{"id":1}' }]);
});

test('parser gives the same result when the stream is cut at every position', () => {
  const wire = 'retry: 10\r\n: ping\r\n\r\nevent: change\r\ndata: {"a":\r\ndata: 1}\r\n\r\nevent: expired\ndata: {}\n\n';
  const whole = parse([wire]);
  assert.equal(whole.length, 2);
  for (let cut = 0; cut <= wire.length; cut++) assert.deepEqual(parse([wire.slice(0, cut), wire.slice(cut)]), whole, `cut at ${cut}`);
  assert.deepEqual(parse([...wire]), whole, 'one character at a time');
});

test('parser joins multi-line data with newlines and defaults the event name to message', () => {
  assert.deepEqual(parse(['data: one\ndata: two\ndata\n\n']), [{ event: 'message', data: 'one\ntwo\n' }]);
  assert.deepEqual(parse(['event: change\n\n', 'data:no-space\n\n']), [{ event: 'message', data: 'no-space' }], 'a block without data is not dispatched and does not leak its event name');
  assert.deepEqual(parse(['event: change\ndata: x']), [], 'an unfinished message waits for its blank line');
});

function fakeStream() {
  let controller;
  const body = new ReadableStream({ start(c) { controller = c; } });
  return { body, send: text => controller.enqueue(encoder.encode(text)), end: () => controller.close(), fail: () => controller.error(new Error('reset')) };
}

function harness({ responses }) {
  const log = { requests: [], timers: [], statuses: [], events: [], unauthorized: 0, expired: 0 };
  let next = 0;
  let token = 'tok';
  const connection = createLiveConnection({
    fetch: async (url, options) => {
      log.requests.push({ url, options });
      const step = responses[Math.min(next++, responses.length - 1)];
      if (step instanceof Error) throw step;
      return step;
    },
    getToken: () => token,
    onEvent: (name, data, meta) => log.events.push([name, data, meta]),
    onStatus: status => log.statuses.push(status),
    onUnauthorized: () => { log.unauthorized++; },
    onExpired: () => { log.expired++; },
    setTimer: (fn, ms) => { log.timers.push({ fn, ms }); return log.timers.length; },
    clearTimer: id => { log.timers[id - 1].cleared = true; },
  });
  return { connection, log, setToken: value => { token = value; } };
}

const ok = stream => ({ status: 200, ok: true, body: stream.body });

test('connection opens /api/events with the bearer token, reports live and parses chunked events', async () => {
  const stream = fakeStream();
  const { connection, log } = harness({ responses: [ok(stream)] });
  connection.start();
  await settle();
  assert.equal(log.requests[0].url, '/api/events');
  assert.equal(log.requests[0].options.headers.Authorization, 'Bearer tok');
  assert.deepEqual(log.statuses, [], 'nothing is shown until the first ready or failure');
  stream.send('event: rea');
  stream.send('dy\ndata: {"me":"ana@gmail.com"}\n\n: ping\n\nevent: change\nda');
  stream.send('ta: {"id":3,"scope":"tasks"}\n\n');
  await settle();
  assert.deepEqual(log.statuses, ['live']);
  assert.deepEqual(log.events, [['ready', { me: 'ana@gmail.com' }, { reconnected: false }], ['change', { id: 3, scope: 'tasks' }, { reconnected: false }]]);
  connection.stop();
});

test('malformed JSON in an event is ignored without dropping the stream', async () => {
  const stream = fakeStream();
  const { connection, log } = harness({ responses: [ok(stream)] });
  connection.start();
  await settle();
  stream.send('event: change\ndata: {oops\n\nevent: change\ndata: {"id":1}\n\n');
  await settle();
  assert.deepEqual(log.events.map(item => item[1]), [{ id: 1 }]);
  assert.equal(log.timers.length, 0);
  connection.stop();
});

test('network errors and dropped streams reconnect with 1s, 2s, 4s … capped at 30s', async () => {
  const { connection, log } = harness({ responses: [new Error('offline')] });
  connection.start();
  await settle();
  const delays = [];
  for (let i = 0; i < 8; i++) {
    delays.push(log.timers.at(-1).ms);
    log.timers.at(-1).fn();
    await settle();
  }
  assert.deepEqual(delays, [1000, 2000, 4000, 8000, 16000, 30000, 30000, 30000]);
  assert.equal(log.requests.length, 9);
  assert.deepEqual([...new Set(log.statuses)], ['reconnecting']);
  assert.equal(log.unauthorized + log.expired, 0);
  connection.stop();
});

test('server errors back off too, and a successful ready resets the delay and flags the reconnection', async () => {
  const first = fakeStream();
  const second = fakeStream();
  const { connection, log } = harness({ responses: [{ status: 503, ok: false, body: null }, { status: 503, ok: false, body: null }, ok(first), ok(second)] });
  connection.start();
  await settle();
  assert.equal(log.timers.at(-1).ms, 1000);
  log.timers.at(-1).fn();
  await settle();
  assert.equal(log.timers.at(-1).ms, 2000);
  log.timers.at(-1).fn();
  await settle();
  first.send('event: ready\ndata: {"me":"a"}\n\n');
  await settle();
  assert.equal(log.statuses.at(-1), 'live');
  first.end();
  await settle();
  assert.equal(log.statuses.at(-1), 'reconnecting');
  assert.equal(log.timers.at(-1).ms, 1000, 'ready reset the backoff');
  log.timers.at(-1).fn();
  await settle();
  second.send('event: ready\ndata: {"me":"a"}\n\n');
  await settle();
  assert.deepEqual(log.events.map(item => item[2]), [{ reconnected: false }, { reconnected: true }]);
  connection.stop();
});

test('a stream error after ready reconnects', async () => {
  const stream = fakeStream();
  const { connection, log } = harness({ responses: [ok(stream), new Error('offline')] });
  connection.start();
  await settle();
  stream.send('event: ready\ndata: {}\n\n');
  await settle();
  stream.fail();
  await settle();
  assert.equal(log.statuses.at(-1), 'reconnecting');
  assert.equal(log.timers.at(-1).ms, 1000);
  connection.stop();
});

test('401 signs out once and never reconnects', async () => {
  const { connection, log } = harness({ responses: [{ status: 401, ok: false, body: null }] });
  connection.start();
  await settle();
  assert.equal(log.unauthorized, 1);
  assert.equal(log.expired, 0);
  assert.equal(log.timers.length, 0);
  assert.equal(connection.running, false);
});

test('an expired event signs out once, stops the stream and never reconnects', async () => {
  const stream = fakeStream();
  const { connection, log } = harness({ responses: [ok(stream)] });
  connection.start();
  await settle();
  stream.send('event: ready\ndata: {}\n\nevent: expired\ndata: {}\n\nevent: change\ndata: {"id":9}\n\n');
  await settle();
  assert.equal(log.expired, 1);
  assert.equal(log.unauthorized, 0);
  assert.equal(log.timers.length, 0);
  assert.equal(connection.running, false);
  assert.deepEqual(log.events.map(item => item[0]), ['ready'], 'nothing after expired is delivered');
});

test('stop aborts the request, cancels a pending retry and stays quiet', async () => {
  const stream = fakeStream();
  const { connection, log } = harness({ responses: [ok(stream), new Error('offline')] });
  connection.start();
  await settle();
  const signal = log.requests[0].options.signal;
  connection.stop();
  await settle();
  assert.equal(signal.aborted, true);
  assert.equal(log.timers.length, 0);
  const second = harness({ responses: [new Error('offline')] });
  second.connection.start();
  await settle();
  second.connection.stop();
  assert.equal(second.log.timers[0].cleared, true);
  second.log.timers[0].fn();
  await settle();
  assert.equal(second.log.requests.length, 1, 'a stopped connection does not reconnect');
});

test('start without a token does not open the stream', async () => {
  const { connection, log, setToken } = harness({ responses: [new Error('x')] });
  setToken('');
  connection.start();
  await settle();
  assert.equal(log.requests.length, 0);
});

test('notice wording matches the history and the push messages', () => {
  const members = [{ email: 'leo@gmail.com', name: 'Leo' }, { email: 'ana@gmail.com', name: '' }];
  const event = (action, extra = {}) => ({ actor: 'leo@gmail.com', title: 'Reservar sala', action, detail: {}, addedAssignees: [], ...extra });
  assert.equal(describeChange(event('moved', { detail: { from: 'pending', to: 'done' } }), members, 'ana@gmail.com'), 'Leo movió «Reservar sala» a Hecha');
  assert.equal(describeChange(event('created'), members, 'ana@gmail.com'), 'Leo creó la tarea «Reservar sala»');
  assert.equal(describeChange(event('edited', { detail: { fields: ['title', 'due'] } }), members, 'ana@gmail.com'), 'Leo editó la tarea «Reservar sala» (título, fecha límite)');
  assert.equal(describeChange(event('checklist_done', { detail: { text: 'Llamar' } }), members, 'ana@gmail.com'), 'Leo completó la subtarea «Llamar» en «Reservar sala»');
  assert.equal(describeChange(event('deleted'), members, 'ana@gmail.com'), 'Leo eliminó la tarea «Reservar sala»');
  assert.equal(describeChange(event('edited', { addedAssignees: ['ana@gmail.com'], detail: { fields: ['assignees'] } }), members, 'ana@gmail.com'), 'Leo te asignó la tarea «Reservar sala»');
  assert.equal(describeChange(event('resource_added', { title: 'Drive' }), members, 'ana@gmail.com'), 'Leo añadió «Drive» al directorio');
  assert.equal(describeChange({ ...event('commented'), actor: 'pau@gmail.com' }, members, 'ana@gmail.com'), 'pau comentó la tarea «Reservar sala»', 'falls back to the email local part');
});

test('only other members trigger a notice, and never for reordering', () => {
  assert.equal(shouldNotify({ actor: 'leo@gmail.com', action: 'moved' }, 'ana@gmail.com'), true);
  assert.equal(shouldNotify({ actor: 'ana@gmail.com', action: 'moved' }, 'ana@gmail.com'), false);
  assert.equal(shouldNotify({ actor: 'leo@gmail.com', action: 'reordered' }, 'ana@gmail.com'), false);
});

test('VAPID keys decode from URL-safe base64', () => {
  assert.deepEqual([...urlBase64ToUint8Array('-_8')], [251, 255]);
  assert.deepEqual([...urlBase64ToUint8Array('AQID')], [1, 2, 3]);
});
