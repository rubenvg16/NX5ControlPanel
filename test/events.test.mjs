import assert from 'node:assert/strict';
import { once } from 'node:events';
import net from 'node:net';
import test from 'node:test';
import { createEventBus } from '../src/events.mjs';
import { createTaskServer } from '../src/tasks.mjs';

const AT = '2030-01-01T00:00:00.000Z';
const alice = 'alice@gmail.com';
const bob = 'bob@gmail.com';
const json = (method, body, user = alice) => ({ method, headers: { 'Content-Type': 'application/json', 'x-user': user }, body: body === undefined ? undefined : JSON.stringify(body) });

async function start(t, { expiresAt, heartbeatMs } = {}) {
  const bus = createEventBus();
  const authorize = request => {
    const email = request.headers['x-user'];
    return email ? { email, name: null, ...(expiresAt ? { expiresAt } : {}) } : false;
  };
  const server = createTaskServer({ filename: ':memory:', authorize, members: [alice, bob], bus, now: () => AT, heartbeatMs });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}/api`;
  let closed = false;
  const close = () => closed ? Promise.resolve() : new Promise(resolve => { closed = true; server.close(resolve); });
  t.after(close);
  return { base, bus, close };
}

/** Reads an SSE response into parsed messages: { event, data } or { comment }. */
function reader(response, controller) {
  const stream = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  return {
    async next() {
      for (;;) {
        const end = buffer.indexOf('\n\n');
        if (end >= 0) {
          const block = buffer.slice(0, end);
          buffer = buffer.slice(end + 2);
          if (block.startsWith(':')) return { comment: block.slice(1).trim() };
          const lines = block.split('\n');
          const field = name => lines.find(line => line.startsWith(`${name}: `))?.slice(name.length + 2);
          return { event: field('event'), data: JSON.parse(field('data')) };
        }
        const { done, value } = await stream.read();
        if (done) return null;
        buffer += decoder.decode(value, { stream: true });
      }
    },
    abort: () => controller.abort(),
  };
}

async function open(base, user = alice) {
  const controller = new AbortController();
  const response = await fetch(`${base}/events`, { headers: { 'x-user': user }, signal: controller.signal });
  assert.equal(response.status, 200);
  const stream = reader(response, controller);
  return { response, stream, ready: await stream.next() };
}

const call = async (base, path, method, body, user) => {
  const response = await fetch(`${base}${path}`, json(method, body, user));
  return [response.status, await response.json()];
};

const change = async stream => {
  const message = await stream.next();
  assert.equal(message.event, 'change');
  return message.data;
};

test('rejects unauthenticated clients and other methods', async t => {
  const { base } = await start(t);
  const denied = await fetch(`${base}/events`);
  assert.equal(denied.status, 401);
  assert.deepEqual(await denied.json(), { error: 'Sign-in required' });
  const post = await fetch(`${base}/events`, json('POST', {}));
  assert.equal(post.status, 405);
  assert.equal(post.headers.get('allow'), 'GET');
});

test('announces ready with headers for an authenticated client', async t => {
  const { base } = await start(t);
  const { response, stream, ready } = await open(base);
  assert.match(response.headers.get('content-type'), /^text\/event-stream/);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.deepEqual(ready, { event: 'ready', data: { me: alice } });
  stream.abort();
});

test('publishes exactly one exact event per task and sub-resource mutation', async t => {
  const { base } = await start(t);
  const { stream } = await open(base);
  const expected = [];
  const step = async (path, method, body, event, status) => {
    const [code] = await call(base, path, method, body);
    assert.equal(code, status);
    expected.push(event);
    const data = await change(stream);
    const { id, ...rest } = data;
    assert.ok(Number.isInteger(id) && id > 0);
    assert.deepEqual(rest, { taskId: 1, resourceId: null, scope: 'tasks', actor: alice, at: AT, ...event });
    return id;
  };
  const ids = [];
  ids.push(await step('/tasks', 'POST', { title: 'Scrim', assignees: [bob] }, { action: 'created', title: 'Scrim', detail: { title: 'Scrim' }, state: 'pending', assignees: [bob], addedAssignees: [bob] }, 201));
  ids.push(await step('/tasks/1', 'PUT', { title: 'Scrim 2', assignees: [alice, bob] }, { action: 'edited', title: 'Scrim 2', detail: { fields: ['title', 'assignees'] }, state: 'pending', assignees: [alice, bob], addedAssignees: [alice] }, 200));
  const same = { title: 'Scrim 2', state: 'pending', assignees: [alice, bob], addedAssignees: [] };
  ids.push(await step('/tasks/1/checklist', 'POST', { text: 'Sala' }, { ...same, action: 'checklist_added', detail: { text: 'Sala' } }, 201));
  ids.push(await step('/tasks/1/checklist/1', 'PATCH', { done: true }, { ...same, action: 'checklist_done', detail: { text: 'Sala' } }, 200));
  ids.push(await step('/tasks/1/checklist/1', 'PATCH', { text: 'Sala 2' }, { ...same, action: 'checklist_edited', detail: { text: 'Sala 2' } }, 200));
  ids.push(await step('/tasks/1/checklist/1', 'DELETE', undefined, { ...same, action: 'checklist_removed', detail: { text: 'Sala 2' } }, 200));
  ids.push(await step('/tasks/1/links', 'POST', { title: 'Doc', url: 'https://example.org/doc' }, { ...same, action: 'link_added', detail: { title: 'Doc' } }, 201));
  ids.push(await step('/tasks/1/links/1', 'DELETE', undefined, { ...same, action: 'link_removed', detail: { title: 'Doc' } }, 200));
  ids.push(await step('/tasks/1/comments', 'POST', { body: 'Hola' }, { ...same, action: 'commented', detail: {} }, 201));
  ids.push(await step('/tasks/1/comments/1', 'DELETE', undefined, { ...same, action: 'comment_deleted', detail: {} }, 200));
  ids.push(await step('/tasks/1', 'PATCH', { state: 'done' }, { ...same, action: 'moved', detail: { from: 'pending', to: 'done' }, state: 'done' }, 200));
  ids.push(await step('/tasks/1', 'PATCH', { archived: true }, { ...same, action: 'archived', detail: {}, state: 'done' }, 200));
  ids.push(await step('/tasks/1', 'PATCH', { archived: false }, { ...same, action: 'restored', detail: {}, state: 'done' }, 200));
  ids.push(await step('/tasks/1', 'PATCH', { archived: true }, { ...same, action: 'archived', detail: {}, state: 'done' }, 200));
  ids.push(await step('/tasks/1', 'DELETE', undefined, { ...same, action: 'deleted', detail: {}, state: 'done' }, 200));
  assert.deepEqual(ids, [...ids].sort((a, b) => a - b));
  assert.equal(new Set(ids).size, ids.length);
  stream.abort();
});

test('publishes resource added and edited events', async t => {
  const { base } = await start(t);
  const { stream } = await open(base);
  const resource = { name: 'Drive', category: 'drive', description: 'Docs', url: 'https://example.org/d' };
  assert.equal((await call(base, '/resources', 'POST', resource, bob))[0], 201);
  const added = await change(stream);
  assert.deepEqual({ ...added, id: undefined }, { id: undefined, scope: 'resources', taskId: null, resourceId: 1, action: 'resource_added', actor: bob, title: 'Drive', detail: { category: 'drive' }, state: null, assignees: [], addedAssignees: [], at: AT });
  assert.equal((await call(base, '/resources/1', 'PUT', { ...resource, name: 'Drive 2' }, bob))[0], 200);
  const edited = await change(stream);
  assert.deepEqual({ ...edited, id: undefined }, { id: undefined, scope: 'resources', taskId: null, resourceId: 1, action: 'resource_edited', actor: bob, title: 'Drive 2', detail: { category: 'drive' }, state: null, assignees: [], addedAssignees: [], at: AT });
  stream.abort();
});

test('rejected, failed and no-op mutations emit nothing', async t => {
  const { base } = await start(t);
  const { stream } = await open(base);
  assert.equal((await call(base, '/tasks', 'POST', { title: 'Scrim' }))[0], 201);
  const first = await change(stream);
  const resource = { name: 'Drive', category: 'drive', description: 'Docs', url: 'https://example.org/d' };
  assert.equal((await call(base, '/resources', 'POST', resource))[0], 201);
  const resourceEvent = await change(stream);
  const rejected = [
    ['/tasks', 'POST', { title: '' }, 400],
    ['/tasks/1', 'PUT', { title: 'Scrim' }, 200], // no-op edit
    ['/tasks/1', 'PUT', { title: 'x', assignees: ['stranger@gmail.com'] }, 400],
    ['/tasks/9', 'PUT', { title: 'x' }, 404],
    ['/tasks/1', 'PATCH', { state: 'pending' }, 200], // already there
    ['/tasks/1', 'PATCH', { state: 'nope' }, 400],
    ['/tasks/1', 'PATCH', { archived: false }, 200], // already restored
    ['/tasks/1', 'DELETE', undefined, 409], // not archived
    ['/tasks/1/checklist', 'POST', { text: '' }, 400],
    ['/tasks/1/checklist/5', 'PATCH', { done: true }, 404],
    ['/tasks/1/links', 'POST', { title: 'Doc', url: 'http://insecure.example' }, 400],
    ['/tasks/1/comments', 'POST', { body: ' ' }, 400],
    ['/tasks/1/comments/5', 'DELETE', undefined, 404],
    ['/resources', 'POST', { name: '' }, 400],
    ['/resources/1', 'PUT', resource, 200], // no-op edit
    ['/resources/9', 'PUT', resource, 404],
  ];
  for (const [path, method, body, status] of rejected) assert.equal((await call(base, path, method, body))[0], status, `${method} ${path}`);
  assert.equal((await call(base, '/tasks/1/comments', 'POST', { body: 'ok' }))[0], 201);
  const next = await change(stream);
  assert.equal(next.action, 'commented');
  assert.equal(next.id, resourceEvent.id + 1);
  assert.equal(resourceEvent.id, first.id + 1);
  // A comment of someone else cannot be deleted and emits nothing either.
  assert.equal((await call(base, '/tasks/1/comments/1', 'DELETE', undefined, bob))[0], 403);
  assert.equal((await call(base, '/tasks/1/checklist', 'POST', { text: 'last' }))[0], 201);
  assert.equal((await change(stream)).id, next.id + 1);
  stream.abort();
});

test('reordering inside a column changes the board and is announced', async t => {
  const { base } = await start(t);
  await call(base, '/tasks', 'POST', { title: 'A' });
  await call(base, '/tasks', 'POST', { title: 'B' });
  const { stream } = await open(base);
  assert.equal((await call(base, '/tasks/2', 'PATCH', { state: 'pending', index: 0 }))[0], 200);
  const event = await change(stream);
  assert.equal(event.taskId, 2);
  assert.equal(event.action, 'reordered');
  assert.equal(event.state, 'pending');
  stream.abort();
});

test('every connected client receives the same event', async t => {
  const { base } = await start(t);
  const first = await open(base);
  const second = await open(base, bob);
  assert.deepEqual(second.ready, { event: 'ready', data: { me: bob } });
  await call(base, '/tasks', 'POST', { title: 'Shared' });
  const [a, b] = await Promise.all([change(first.stream), change(second.stream)]);
  assert.deepEqual(a, b);
  assert.equal(a.action, 'created');
  first.stream.abort();
  second.stream.abort();
});

test('a disconnected client is unsubscribed', async t => {
  const { base, bus } = await start(t);
  assert.equal(bus.subscriberCount(), 0);
  const gone = async () => {
    for (let i = 0; i < 100 && bus.subscriberCount() > 0; i++) await new Promise(resolve => setTimeout(resolve, 20));
    assert.equal(bus.subscriberCount(), 0);
  };
  for (let round = 0; round < 3; round++) {
    const { stream } = await open(base);
    assert.equal(bus.subscriberCount(), 1);
    stream.abort();
    await gone();
  }
});

test('sends expired and ends the stream when the token expires', async t => {
  const { base, bus } = await start(t, { expiresAt: Date.now() + 300 });
  const { stream } = await open(base);
  assert.deepEqual(await stream.next(), { event: 'expired', data: {} });
  assert.equal(await stream.next(), null);
  for (let i = 0; i < 100 && bus.subscriberCount() > 0; i++) await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(bus.subscriberCount(), 0);
});

test('sends a ping heartbeat at the configured interval', async t => {
  const { base } = await start(t, { heartbeatMs: 40 });
  const { stream } = await open(base);
  assert.deepEqual(await stream.next(), { comment: 'ping' });
  assert.deepEqual(await stream.next(), { comment: 'ping' });
  stream.abort();
});

test('server.close() completes while streams are open', async t => {
  const { base, close, bus } = await start(t);
  const { stream } = await open(base);
  await open(base, bob);
  await Promise.race([close(), new Promise((_, reject) => setTimeout(() => reject(new Error('close hung')), 3000))]);
  assert.equal(await stream.next(), null);
  assert.equal(bus.subscriberCount(), 0);
});

/** A raw client that opens the event stream and then never reads. */
async function stalledClient(base, bus) {
  const port = Number(new URL(base).port);
  const socket = net.connect(port, '127.0.0.1');
  await once(socket, 'connect');
  socket.on('error', () => {});
  socket.write(`GET /api/events HTTP/1.1\r\nHost: 127.0.0.1\r\nx-user: ${alice}\r\n\r\n`);
  socket.pause();
  for (let i = 0; i < 100 && bus.subscriberCount() < 1; i++) await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(bus.subscriberCount(), 1);
  return socket;
}

test('server.close() resolves quickly with a paused open stream', async t => {
  const { base, close, bus } = await start(t);
  const socket = await stalledClient(base, bus);
  t.after(() => socket.destroy());
  await Promise.race([close(), new Promise((_, reject) => setTimeout(() => reject(new Error('close hung')), 2000))]);
  assert.equal(bus.subscriberCount(), 0);
});

test('a client that stops reading is dropped once its backlog exceeds 1 MiB', async t => {
  const { base, bus } = await start(t);
  const socket = await stalledClient(base, bus);
  t.after(() => socket.destroy());
  const big = 'x'.repeat(64 * 1024);
  let published = 0;
  while (bus.subscriberCount() > 0 && published < 4000) {
    bus.publish({ action: 'edited', taskId: 1, title: big });
    published++;
    if (published % 4 === 0) await new Promise(resolve => setImmediate(resolve));
  }
  assert.equal(bus.subscriberCount(), 0);
  // Well before the whole 256 MiB budget was queued.
  assert.ok(published < 4000);
  // Other clients are unaffected.
  const { stream } = await open(base, bob);
  assert.equal(bus.subscriberCount(), 1);
  stream.abort();
});
