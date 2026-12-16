import { randomBytes, timingSafeEqual } from 'node:crypto';

const limit = 1024;
const loopback = /^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/i;

// A TLS terminator preserves Host but the upstream socket can be plain HTTP.
function localHttp(request) {
  const { host, origin } = request.headers;
  return loopback.test(host) && !request.socket.encrypted &&
    request.headers['x-forwarded-proto'] !== 'https' && !origin?.startsWith('https:');
}

export function sameOrigin(request) {
  const { host, origin, 'sec-fetch-site': site } = request.headers;
  if (!host || (site !== undefined && site !== 'same-origin')) return false;
  if (origin === undefined) return true;
  return origin === `https://${host}` || (localHttp(request) && origin === `http://${host}`);
}

function setCookie(request, response, handle, value, age) {
  const secure = localHttp(request) ? '' : '; Secure';
  response.setHeader('Set-Cookie', `${handle}=${value}; Path=/api; HttpOnly; SameSite=Strict; Max-Age=${age}${secure}`);
}

export function createSessions(closeStreams) {
  const entries = new Map();
  function revoke(handle) {
    entries.delete(handle);
    closeStreams(handle);
  }

  function issue(request, response, user) {
    const now = Date.now();
    if (!Number.isFinite(user.expiresAt) || user.expiresAt <= now) return null;
    for (const [handle, entry] of entries) {
      if (entry.user.expiresAt <= now) entries.delete(handle);
    }
    if (entries.size >= limit) revoke(entries.keys().next().value);
    const handle = `nx5_${randomBytes(16).toString('hex')}`;
    const secret = randomBytes(32);
    entries.set(handle, { user, secret });
    setCookie(request, response, handle, secret.toString('hex'), Math.floor((user.expiresAt - now) / 1000));
    return handle;
  }

  function restore(request, handle) {
    const entry = entries.get(handle);
    if (!entry || entry.user.expiresAt <= Date.now()) return null;
    const cookies = request.headers.cookie?.split(/;\s*/).filter(pair => pair.startsWith(`${handle}=`));
    if (cookies?.length !== 1) return null;
    const value = cookies[0].slice(handle.length + 1);
    if (!/^[0-9a-f]{64}$/.test(value) || !timingSafeEqual(entry.secret, Buffer.from(value, 'hex'))) return null;
    return entry.user;
  }

  function logout(request, response, handle) {
    revoke(handle);
    setCookie(request, response, handle, '', 0);
  }
  return { issue, restore, logout, clear: () => entries.clear() };
}
