import assert from 'node:assert/strict';
import test from 'node:test';
import { createGoogleAuthorizer } from '../src/google-auth.mjs';

const clientId = 'team.apps.googleusercontent.com';
const gmail = { email: 'player@gmail.com', email_verified: true, name: ' Player One ', exp: 1893456000 };
const workspace = { email: 'coach@example.org', email_verified: true, hd: 'example.org' };
const request = token => ({ headers: { authorization: token } });

function setup(invitedEmails = [' Player@Gmail.com ', 'coach@example.org', 'external@example.org']) {
  const calls = [];
  const payloads = { gmail, workspace, stranger: { ...gmail, email: 'stranger@gmail.com' },
    external: { ...gmail, email: 'external@example.org' }, unverified: { ...gmail, email_verified: false } };
  const client = { async verifyIdToken(options) {
    calls.push(options);
    if (!Object.hasOwn(payloads, options.idToken)) throw new Error('Rejected by Google verifier');
    return { getPayload: () => payloads[options.idToken] };
  } };
  return { calls, auth: createGoogleAuthorizer({ client, clientId, invitedEmails }) };
}

test('authorizes only invited authoritative Google emails using the configured audience', async () => {
  const { auth, calls } = setup();
  assert.deepEqual(await auth(request('Bearer gmail')), { email: 'player@gmail.com', name: 'Player One', expiresAt: 1893456000000 });
  assert.deepEqual(await auth(request('Bearer workspace')), { email: 'coach@example.org', name: null });
  for (const token of ['stranger', 'external', 'unverified', 'invalid']) assert.equal(await auth(request(`Bearer ${token}`)), false);
  assert.deepEqual(calls, ['gmail', 'workspace', 'stranger', 'external', 'unverified', 'invalid'].map(idToken => ({ idToken, audience: clientId })));
});

test('denies without a valid bearer header or when nobody is invited', async () => {
  const { auth, calls } = setup();
  for (const header of [undefined, 'Basic gmail', 'Bearer gmail workspace']) assert.equal(await auth(request(header)), false);
  assert.deepEqual(calls, []);
  const empty = setup([]);
  assert.equal(await empty.auth(request('Bearer gmail')), false);
  assert.deepEqual(empty.calls, []);
});
