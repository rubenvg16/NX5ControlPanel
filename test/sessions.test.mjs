import assert from 'node:assert/strict';
import { once } from 'node:events';
import test from 'node:test';
import { createApp } from '../src/app.mjs';

const email = 'player@example.test';
const marker = { 'X-NX5-Session': '1' };
const bearer = token => ({ authorization: `Bearer ${token}` });
const login = { ...marker, ...bearer('valid') };

async function start(t) {
  const calls = [];
  const client = { async verifyIdToken({ idToken }) {
    calls.push(idToken);
    if (idToken === 'invalid') throw new Error('Rejected');
    const exp = { expired: 1, missing: undefined, infinite: Infinity };
    return { getPayload: () => ({
      email: idToken === 'outsider' ? 'other@example.test' : email,
      email_verified: true, hd: 'example.test', name: 'Player',
      exp: Object.hasOwn(exp, idToken) ? exp[idToken] : Date.now() / 1000 + 60,
    }) };
  } };
  const app = createApp({ filename: ':memory:', client, clientId: 'test', invitedEmails: [email] });
  app.listen(0, '127.0.0.1');
  await once(app, 'listening');
  t.after(() => new Promise(resolve => app.close(resolve)));
  const origin = `http://127.0.0.1:${app.address().port}`;
  const api = (path, headers, method = 'GET') => fetch(`${origin}/api/${path}`, {
    method, headers, signal: AbortSignal.timeout(5000),
  });
  async function exchange(headers = login) {
    const response = await api('session', headers, 'POST');
    assert.equal(response.status, 201);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    const data = await response.json();
    assert.deepEqual(Object.keys(data), ['handle']);
    assert.match(data.handle, /^nx5_[0-9a-f]{32}$/);
    const cookieHeader = response.headers.get('set-cookie');
    const [cookie, ...flags] = cookieHeader.split('; ');
    const [name, secret] = cookie.split('=');
    assert.ok(name.includes(data.handle));
    assert.ok(secret.length >= 32 && !secret.includes('valid') && secret !== data.handle);
    for (const flag of ['Path=/api', 'HttpOnly', 'SameSite=Strict']) assert.ok(flags.includes(flag));
    const age = Number(/Max-Age=(\d+)/.exec(cookieHeader)?.[1]);
    assert.ok(age > 0 && age <= 60);
    assert.equal(flags.includes('Secure'), headers.origin?.startsWith('https:') ?? false);
    return { ...bearer(data.handle), cookie };
  }
  return { api, calls, exchange, origin };
}

async function denied(request) {
  const response = await request;
  assert.equal(response.status, 401);
  assert.equal(response.headers.get('set-cookie'), null);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await response.json(), { error: 'Sign-in required' });
}

test('restores invited identity without re-verifying; direct Google bearer still works', async t => {
  const { api, calls, exchange, origin } = await start(t);
  const headers = await exchange({ ...login, origin, 'sec-fetch-site': 'same-origin' });
  assert.deepEqual(await (await api('tasks', headers)).json(), { tasks: [] });
  assert.deepEqual(await (await api('members', headers)).json(), { me: email, members: [{ email, name: 'Player' }] });
  assert.deepEqual(calls, ['valid']);
  assert.equal((await api('tasks', bearer('valid'))).status, 200);
  assert.deepEqual(calls, ['valid', 'valid']);
});

test('requires explicit exchange and verified invited identity with future expiry', async t => {
  const { api } = await start(t);
  for (const headers of [marker, bearer('valid'), { ...login, 'X-NX5-Session': '0' }]) {
    await denied(api('session', headers, 'POST'));
  }
  for (const token of ['invalid', 'outsider', 'expired', 'missing', 'infinite']) {
    await denied(api('session', { ...marker, ...bearer(token) }, 'POST'));
  }
});

test('never treats app handles as Google credentials, requires matching cookie and handle', async t => {
  const { api, calls, exchange } = await start(t);
  const first = await exchange();
  const second = await exchange();
  const { authorization, cookie } = first;
  for (const headers of [{ cookie }, { authorization }, { authorization, cookie: second.cookie },
    { authorization, cookie: cookie + 'a' }, bearer('nx5_bad'), bearer('nx5_' + '0'.repeat(32))]) {
    await denied(api('tasks', headers));
  }
  await denied(api('session', { ...marker, ...first }, 'POST'));
  await denied(api('session', login, 'DELETE'));
  await denied(api('session', first, 'DELETE'));
  assert.equal((await api('tasks', { authorization, cookie: `${second.cookie}; ${cookie}` })).status, 200);
  assert.deepEqual(calls, ['valid', 'valid']);
});

test('accepts same-origin HTTPS behind proxy but rejects cross-origin session operations', async t => {
  const { api, origin, exchange } = await start(t);
  const secure = { origin: origin.replace('http:', 'https:'), 'sec-fetch-site': 'same-origin' };
  const headers = await exchange({ ...login, ...secure });
  for (const bad of [{ origin: 'https://other.invalid' }, { origin: 'null' }, { origin: origin + '/extra' },
    { 'sec-fetch-site': 'cross-site' }, { 'sec-fetch-site': 'same-site' }]) {
    await denied(api('session', { ...login, ...secure, ...bad }, 'POST'));
    await denied(api('tasks', { ...headers, ...secure, ...bad }));
    await denied(api('session', { ...headers, ...marker, ...secure, ...bad }, 'DELETE'));
  }
  assert.equal((await api('tasks', { ...headers, ...secure })).status, 200);
});

test('session cannot outlive Google expiry even with cookie replay', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const { api, exchange, calls } = await start(t);
  const headers = await exchange();
  t.mock.timers.tick(60000);
  await denied(api('tasks', headers));
  await denied(api('events', headers));
  assert.deepEqual(calls, ['valid']);
});

test('logout clears only its cookie, closes its SSE and prevents replay', async t => {
  const { api, exchange, calls } = await start(t);
  const first = await exchange();
  const second = await exchange();
  const stream = await api('events', first);
  assert.equal(stream.status, 200);
  const logout = { ...first, ...marker };
  const response = await api('session', logout, 'DELETE');
  assert.equal(response.status, 204);
  assert.equal(await response.text(), '');
  assert.equal(response.headers.get('cache-control'), 'no-store');
  const cleared = response.headers.get('set-cookie');
  assert.ok(cleared.startsWith(first.cookie.split('=')[0] + '=;'));
  assert.ok(cleared.includes('Max-Age=0') && cleared.includes('Path=/api'));
  assert.equal(await stream.text(), `event: ready\ndata: {"me":"${email}"}\n\n`);
  await denied(api('tasks', first));
  await denied(api('session', logout, 'DELETE'));
  assert.equal((await api('tasks', second)).status, 200);
  assert.deepEqual(calls, ['valid', 'valid']);
});
