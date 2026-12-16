import assert from 'node:assert/strict';
import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { createWorker } from '../src/index.mjs';

// Minimal D1 stand-in backed by node:sqlite, covering the calls the worker makes.
function fakeD1() {
  const db = new DatabaseSync(':memory:');
  const statement = (sql, params = []) => ({
    bind: (...values) => statement(sql, values),
    run: async () => { db.prepare(sql).run(...params); return { success: true }; },
    first: async () => db.prepare(sql).get(...params) ?? null,
  });
  return { db, prepare: sql => statement(sql), exec: async sql => { db.exec(sql); } };
}

const clientId = 'team.apps.googleusercontent.com';
const tokens = { player: { email: 'player@gmail.com', email_verified: true, name: 'Player One', exp: 1893456000 }, stranger: { email: 'stranger@gmail.com', email_verified: true } };
const verifier = { async verifyIdToken({ idToken, audience }) {
  assert.equal(audience, clientId);
  if (!Object.hasOwn(tokens, idToken)) throw new Error('rejected');
  return { getPayload: () => tokens[idToken] };
} };

function setup() {
  const DB = fakeD1();
  const env = { DB, GOOGLE_CLIENT_ID: clientId, INVITED_EMAILS: 'Player@gmail.com, coach@example.org' };
  const worker = createWorker({ verifier });
  const call = (path, init) => worker.fetch(new Request(`https://poc.example${path}`, init), env);
  return { DB, call };
}

const whoami = token => ({ method: 'POST', headers: token ? { authorization: `Bearer ${token}` } : {} });

test('serves the sign-in page, its script and the public client id with a strict CSP', async () => {
  const { call } = setup();
  const page = await call('/');
  assert.equal(page.status, 200);
  assert.match(page.headers.get('content-type'), /text\/html/);
  assert.match(page.headers.get('content-security-policy'), /default-src 'self'/);
  assert.match(await page.text(), /<script src="\/poc\.js"/);
  const script = await call('/poc.js');
  assert.match(script.headers.get('content-type'), /javascript/);
  assert.match(await script.text(), /google\.accounts\.id\.initialize/);
  assert.deepEqual(await (await call('/config.json')).json(), { clientId });
  assert.equal((await call('/nope')).status, 404);
});

test('records a D1 visit for an invited Google account and counts them', async () => {
  const { call, DB } = setup();
  const first = await call('/api/poc/whoami', whoami('player'));
  assert.equal(first.status, 200);
  assert.deepEqual(await first.json(), { email: 'player@gmail.com', name: 'Player One', visits: 1 });
  assert.deepEqual(await (await call('/api/poc/whoami', whoami('player'))).json(), { email: 'player@gmail.com', name: 'Player One', visits: 2 });
  assert.equal(DB.db.prepare('SELECT COUNT(*) AS n FROM poc_visits').get().n, 2);
});

test('rejects missing, invalid and non-invited tokens without writing to D1', async () => {
  const { call, DB } = setup();
  for (const token of [undefined, 'forged', 'stranger']) {
    const response = await call('/api/poc/whoami', whoami(token));
    assert.equal(response.status, 401);
    assert.deepEqual(await response.json(), { error: 'Not invited or session invalid' });
  }
  assert.equal(DB.db.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE name = 'poc_visits'").get().n === 0
    || DB.db.prepare('SELECT COUNT(*) AS n FROM poc_visits').get().n === 0, true);
  assert.equal((await call('/api/poc/whoami', { method: 'GET' })).status, 405);
});

test('fails closed without touching D1 when the Worker is not configured or the request is rejected', async () => {
  const worker = createWorker({ verifier });
  const touched = [];
  const DB = { prepare: sql => { touched.push(sql); throw new Error('D1 must not be used'); }, exec: async sql => { touched.push(sql); } };
  const cases = [
    [{ GOOGLE_CLIENT_ID: clientId }, 'player'],
    [{ GOOGLE_CLIENT_ID: clientId, INVITED_EMAILS: '' }, 'player'],
    [{ GOOGLE_CLIENT_ID: clientId, INVITED_EMAILS: ' , ,' }, 'player'],
    [{ GOOGLE_CLIENT_ID: '  ', INVITED_EMAILS: 'player@gmail.com' }, 'player'],
    [{ INVITED_EMAILS: 'player@gmail.com' }, 'player'],
    [{ GOOGLE_CLIENT_ID: clientId, INVITED_EMAILS: 'player@gmail.com' }, 'stranger'],
  ];
  for (const [env, token] of cases) {
    const response = await worker.fetch(new Request('https://poc.example/api/poc/whoami', whoami(token)), { DB, ...env });
    assert.equal(response.status, 401);
  }
  const basic = await worker.fetch(new Request('https://poc.example/api/poc/whoami', { method: 'POST', headers: { authorization: 'Basic player' } }), { DB, GOOGLE_CLIENT_ID: clientId, INVITED_EMAILS: 'player@gmail.com' });
  assert.equal(basic.status, 401);
  assert.deepEqual(touched, []);
});
