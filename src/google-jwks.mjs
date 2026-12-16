// Verifies Google Sign-In ID tokens with WebCrypto only, so it runs on Node and on Cloudflare Workers.
// It exposes the subset of google-auth-library's OAuth2Client used by createGoogleAuthorizer.
const certsUrl = 'https://www.googleapis.com/oauth2/v3/certs';
const issuers = new Set(['accounts.google.com', 'https://accounts.google.com']);
const skewSeconds = 300;
const maxLifetimeSeconds = 86_400;
const defaultMaxAgeMs = 3_600_000;
// Bounds how often unauthenticated traffic (unknown key ids, Google outages) can make us fetch the key set.
const refetchCooldownMs = 60_000;
const decoder = new TextDecoder();
const encoder = new TextEncoder();

function decodeSegment(segment) {
  if (!/^[A-Za-z0-9_-]+$/.test(segment)) throw new Error('Malformed token');
  const base64 = segment.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(segment.length / 4) * 4, '=');
  return Uint8Array.from(atob(base64), char => char.charCodeAt(0));
}

const decodeJson = segment => {
  const value = JSON.parse(decoder.decode(decodeSegment(segment)));
  if (value === null || typeof value !== 'object' || Array.isArray(value)) throw new Error('Malformed token');
  return value;
};

function maxAgeOf(response) {
  const match = /max-age=(\d+)/i.exec(response.headers.get('cache-control') ?? '');
  return match ? Number(match[1]) * 1000 : defaultMaxAgeMs;
}

export function createGoogleIdTokenVerifier({ fetch = globalThis.fetch, now = Date.now } = {}) {
  let cache = { keys: new Map(), expiresAt: 0 };
  let lastAttemptAt = -Infinity;
  let inflight = null;

  async function loadKeys() {
    lastAttemptAt = now();
    const response = await fetch(certsUrl);
    if (!response.ok) throw new Error('Google keys unavailable');
    const { keys } = await response.json();
    if (!Array.isArray(keys)) throw new Error('Google keys unavailable');
    const imported = new Map();
    for (const jwk of keys) {
      if (jwk?.kty !== 'RSA' || typeof jwk.kid !== 'string') continue;
      try {
        imported.set(jwk.kid, await crypto.subtle.importKey('jwk', { kty: 'RSA', n: jwk.n, e: jwk.e, alg: 'RS256', ext: true },
          { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']));
      } catch {
        // A key we cannot import cannot verify anything; keep the others usable.
      }
    }
    cache = { keys: imported, expiresAt: now() + Math.max(maxAgeOf(response), refetchCooldownMs) };
  }

  // One shared load at a time, and never more than one attempt per cooldown; failures leave the cache as it was.
  async function refresh() {
    if (!inflight) {
      if (now() - lastAttemptAt < refetchCooldownMs) return;
      inflight = loadKeys().catch(() => {}).finally(() => { inflight = null; });
    }
    await inflight;
  }

  async function keyFor(kid) {
    if (now() >= cache.expiresAt || !cache.keys.has(kid)) await refresh();
    if (now() >= cache.expiresAt) throw new Error('Google keys unavailable');
    const key = cache.keys.get(kid);
    if (!key) throw new Error('Unknown signing key');
    return key;
  }

  return {
    async verifyIdToken({ idToken, audience }) {
      if (typeof audience !== 'string' || !audience) throw new TypeError('An audience is required');
      const parts = typeof idToken === 'string' ? idToken.split('.') : [];
      if (parts.length !== 3 || parts.some(part => !part)) throw new Error('Malformed token');
      const [head, body, signature] = parts;
      const header = decodeJson(head);
      if (header.alg !== 'RS256' || typeof header.kid !== 'string') throw new Error('Unsupported token algorithm');
      const payload = decodeJson(body);
      const key = await keyFor(header.kid);
      const ok = await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, decodeSegment(signature), encoder.encode(`${head}.${body}`));
      if (!ok) throw new Error('Invalid token signature');
      const seconds = now() / 1000;
      if (!issuers.has(payload.iss)) throw new Error('Invalid token issuer');
      if (payload.aud !== audience) throw new Error('Invalid token audience');
      if (typeof payload.exp !== 'number' || payload.exp + skewSeconds < seconds) throw new Error('Token expired');
      if (payload.exp > seconds + maxLifetimeSeconds) throw new Error('Token lifetime too long');
      if (typeof payload.iat !== 'number' || payload.iat - skewSeconds > seconds) throw new Error('Invalid token issue time');
      return { getPayload: () => payload };
    },
  };
}
