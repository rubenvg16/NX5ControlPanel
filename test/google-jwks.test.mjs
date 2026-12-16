import assert from 'node:assert/strict';
import test from 'node:test';
import { createGoogleAuthorizer } from '../src/google-auth.mjs';
import { createGoogleIdTokenVerifier } from '../src/google-jwks.mjs';

const audience = 'team.apps.googleusercontent.com';
const now = 1_800_000_000_000;
const encoder = new TextEncoder();
const base64url = value => Buffer.from(value).toString('base64url');

async function rsaKey(kid) {
  const pair = await crypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify']);
  const jwk = await crypto.subtle.exportKey('jwk', pair.publicKey);
  return { kid, privateKey: pair.privateKey, jwk: { kty: jwk.kty, n: jwk.n, e: jwk.e, alg: 'RS256', use: 'sig', kid } };
}

async function sign(key, claims, header = {}) {
  const head = base64url(JSON.stringify({ alg: 'RS256', typ: 'JWT', kid: key.kid, ...header }));
  const body = base64url(JSON.stringify(claims));
  const signature = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key.privateKey, encoder.encode(`${head}.${body}`));
  return `${head}.${body}.${base64url(new Uint8Array(signature))}`;
}

const valid = (overrides = {}) => ({ iss: 'https://accounts.google.com', aud: audience, sub: '1', email: 'player@gmail.com', email_verified: true, name: 'Player One', iat: now / 1000 - 60, exp: now / 1000 + 3600, ...overrides });

function jwksFetch(keySets, { maxAge = 3600 } = {}) {
  const calls = [];
  const fetch = async url => {
    calls.push(url);
    const keys = keySets[Math.min(calls.length - 1, keySets.length - 1)].map(key => key.jwk);
    return new Response(JSON.stringify({ keys }), { headers: { 'content-type': 'application/json', 'cache-control': `public, max-age=${maxAge}` } });
  };
  return { calls, fetch };
}

test('verifies a Google RS256 ID token and exposes its payload like google-auth-library', async () => {
  const key = await rsaKey('k1');
  const { fetch, calls } = jwksFetch([[key]]);
  const verifier = createGoogleIdTokenVerifier({ fetch, now: () => now });
  const ticket = await verifier.verifyIdToken({ idToken: await sign(key, valid()), audience });
  assert.deepEqual(ticket.getPayload(), valid());
  assert.deepEqual(calls, ['https://www.googleapis.com/oauth2/v3/certs']);
  const bareIssuer = await verifier.verifyIdToken({ idToken: await sign(key, valid({ iss: 'accounts.google.com' })), audience });
  assert.equal(bareIssuer.getPayload().iss, 'accounts.google.com');
  assert.equal(calls.length, 1, 'keys are cached while max-age holds');
});

test('rejects tokens with the wrong audience, issuer, expiry, issue time or signature', async () => {
  const key = await rsaKey('k1');
  const other = await rsaKey('k1');
  const verifier = createGoogleIdTokenVerifier({ fetch: jwksFetch([[key]]).fetch, now: () => now });
  const rejected = [
    await sign(key, valid({ aud: 'someone-else' })),
    await sign(key, valid({ aud: [audience] })),
    await sign(key, valid({ iss: 'https://evil.example' })),
    await sign(key, valid({ exp: now / 1000 - 301 })),
    await sign(key, valid({ exp: undefined })),
    await sign(key, valid({ iat: now / 1000 + 301 })),
    await sign(other, valid()),
  ];
  for (const idToken of rejected) await assert.rejects(verifier.verifyIdToken({ idToken, audience }));
  const skewed = await verifier.verifyIdToken({ idToken: await sign(key, valid({ exp: now / 1000 - 299 })), audience });
  assert.equal(skewed.getPayload().email, 'player@gmail.com');
});

test('rejects malformed tokens and algorithms other than RS256', async () => {
  const key = await rsaKey('k1');
  const verifier = createGoogleIdTokenVerifier({ fetch: jwksFetch([[key]]).fetch, now: () => now });
  const good = await sign(key, valid());
  const [head, body] = good.split('.');
  const none = `${base64url(JSON.stringify({ alg: 'none', kid: 'k1' }))}.${body}.`;
  const hs = await sign(key, valid(), { alg: 'HS256' });
  for (const idToken of ['', 'a.b', 'a.b.c.d', `${head}.${body}`, none, hs, `${head}.!!!.sig`, `${base64url('not json')}.${body}.sig`]) {
    await assert.rejects(verifier.verifyIdToken({ idToken, audience }));
  }
  await assert.rejects(verifier.verifyIdToken({ idToken: good, audience: '' }));
});

test('refetches the key set when Google rotates to an unknown key id, at most once a minute', async () => {
  const old = await rsaKey('old');
  const fresh = await rsaKey('new');
  let clock = now;
  const { fetch, calls } = jwksFetch([[old], [old, fresh]]);
  const verifier = createGoogleIdTokenVerifier({ fetch, now: () => clock });
  await verifier.verifyIdToken({ idToken: await sign(old, valid()), audience });
  clock += 61_000;
  const rotated = await verifier.verifyIdToken({ idToken: await sign(fresh, valid()), audience });
  assert.equal(rotated.getPayload().sub, '1');
  assert.equal(calls.length, 2);
  const ghost = await rsaKey('ghost');
  for (let i = 0; i < 5; i += 1) await assert.rejects(verifier.verifyIdToken({ idToken: await sign(ghost, valid()), audience }));
  assert.equal(calls.length, 2, 'unknown key ids inside the cooldown do not refetch');
});

test('shares one refetch among concurrent tokens with unknown key ids', async () => {
  const key = await rsaKey('k1');
  let clock = now;
  const { fetch, calls } = jwksFetch([[key]]);
  const verifier = createGoogleIdTokenVerifier({ fetch, now: () => clock });
  await verifier.verifyIdToken({ idToken: await sign(key, valid()), audience });
  clock += 61_000;
  const tokens = await Promise.all(Array.from({ length: 20 }, async (_, i) => sign(await rsaKey(`ghost-${i}`), valid())));
  const results = await Promise.allSettled(tokens.map(idToken => verifier.verifyIdToken({ idToken, audience })));
  assert.ok(results.every(result => result.status === 'rejected'));
  assert.equal(calls.length, 2);
});

test('keeps cached keys usable when a forced refetch fails, and does not retry a failure immediately', async () => {
  const key = await rsaKey('k1');
  let clock = now;
  let failing = false;
  const calls = [];
  const fetch = async url => {
    calls.push(url);
    if (failing) return new Response('down', { status: 500 });
    return new Response(JSON.stringify({ keys: [key.jwk] }), { headers: { 'cache-control': 'max-age=3600' } });
  };
  const verifier = createGoogleIdTokenVerifier({ fetch, now: () => clock });
  await verifier.verifyIdToken({ idToken: await sign(key, valid()), audience });
  failing = true;
  clock += 61_000;
  await assert.rejects(verifier.verifyIdToken({ idToken: await sign(await rsaKey('ghost'), valid()), audience }));
  assert.equal((await verifier.verifyIdToken({ idToken: await sign(key, valid()), audience })).getPayload().sub, '1');
  assert.equal(calls.length, 2);
  const down = createGoogleIdTokenVerifier({ fetch, now: () => clock });
  for (let i = 0; i < 3; i += 1) await assert.rejects(down.verifyIdToken({ idToken: await sign(key, valid()), audience }));
  assert.equal(calls.length, 3, 'a failed load is not retried within the cooldown');
});

test('treats a max-age of zero as the one-minute minimum', async () => {
  const key = await rsaKey('k1');
  const { fetch, calls } = jwksFetch([[key]], { maxAge: 0 });
  const verifier = createGoogleIdTokenVerifier({ fetch, now: () => now });
  for (let i = 0; i < 5; i += 1) await verifier.verifyIdToken({ idToken: await sign(key, valid()), audience });
  assert.equal(calls.length, 1);
});

test('skips keys that cannot be imported instead of rejecting the whole key set', async () => {
  const key = await rsaKey('k1');
  const fetch = async () => new Response(JSON.stringify({ keys: [{ kty: 'RSA', kid: 'broken', n: '!!', e: 'AQAB' }, key.jwk] }));
  const verifier = createGoogleIdTokenVerifier({ fetch, now: () => now });
  assert.equal((await verifier.verifyIdToken({ idToken: await sign(key, valid()), audience })).getPayload().sub, '1');
});

test('rejects header and payload tricks: odd kids, missing or non-numeric iat, far-future exp, __proto__ claims', async () => {
  const key = await rsaKey('k1');
  const verifier = createGoogleIdTokenVerifier({ fetch: jwksFetch([[key]]).fetch, now: () => now });
  const rejected = [
    await sign(key, valid(), { alg: 'rs256' }),
    await sign(key, valid(), { kid: '__proto__' }),
    await sign(key, valid(), { kid: 7 }),
    await sign(key, valid({ iat: undefined })),
    await sign(key, valid({ iat: '1' })),
    await sign(key, valid({ exp: now / 1000 + 86_401 })),
  ];
  for (const idToken of rejected) await assert.rejects(verifier.verifyIdToken({ idToken, audience }));
  const head = base64url(JSON.stringify({ alg: 'RS256', typ: 'JWT', kid: 'k1' }));
  const body = base64url(JSON.stringify(valid({ email: undefined })).replace(/^\{/, '{"__proto__":{"email":"player@gmail.com"},'));
  const signature = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key.privateKey, encoder.encode(`${head}.${body}`));
  const payload = (await verifier.verifyIdToken({ idToken: `${head}.${body}.${base64url(new Uint8Array(signature))}`, audience })).getPayload();
  assert.equal(Object.hasOwn(payload, 'email'), false);
  assert.equal(Object.getPrototypeOf(payload), Object.prototype);
  assert.equal({}.email, undefined);
});

test('refetches keys after max-age expires and fails closed when Google is unreachable', async () => {
  const key = await rsaKey('k1');
  let clock = now;
  const { fetch, calls } = jwksFetch([[key]], { maxAge: 60 });
  const verifier = createGoogleIdTokenVerifier({ fetch, now: () => clock });
  await verifier.verifyIdToken({ idToken: await sign(key, valid()), audience });
  clock += 61_000;
  await verifier.verifyIdToken({ idToken: await sign(key, valid()), audience });
  assert.equal(calls.length, 2);
  const down = createGoogleIdTokenVerifier({ fetch: async () => new Response('nope', { status: 503 }), now: () => now });
  await assert.rejects(down.verifyIdToken({ idToken: await sign(key, valid()), audience }));
});

test('works as the client of the existing Google authorizer', async () => {
  const key = await rsaKey('k1');
  const client = createGoogleIdTokenVerifier({ fetch: jwksFetch([[key]]).fetch, now: () => now });
  const auth = createGoogleAuthorizer({ client, clientId: audience, invitedEmails: ['player@gmail.com'] });
  const request = async claims => auth({ headers: { authorization: `Bearer ${await sign(key, claims)}` } });
  assert.deepEqual(await request(valid()), { email: 'player@gmail.com', name: 'Player One', expiresAt: now + 3_600_000 });
  assert.equal(await request(valid({ email: 'stranger@gmail.com' })), false);
  assert.equal(await request(valid({ aud: 'other' })), false);
});
