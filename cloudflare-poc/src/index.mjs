// Proof of concept: Google Sign-In verified with WebCrypto plus a D1 write, running on Cloudflare Workers Free.
import { createGoogleAuthorizer } from '../../src/google-auth.mjs';
import { createGoogleIdTokenVerifier } from '../../src/google-jwks.mjs';

const csp = ["default-src 'self'", "script-src 'self' https://accounts.google.com/gsi/client", "style-src 'self' https://accounts.google.com/gsi/style",
  "frame-src https://accounts.google.com/gsi/", "connect-src 'self' https://accounts.google.com/gsi/", "object-src 'none'", "base-uri 'none'",
  "frame-ancestors 'none'", "form-action 'none'"].join('; ');
const security = { 'content-security-policy': csp, 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer', 'cache-control': 'no-store' };

const page = `<!doctype html>
<html lang="es">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>LoL Team Panel · prueba Cloudflare</title></head>
<body>
<h1>Prueba de concepto en Cloudflare</h1>
<p>Entra con una cuenta invitada para comprobar Google Sign-In y D1.</p>
<div id="google-button"></div>
<p id="result" role="status"></p>
<script src="/poc.js" defer></script>
</body>
</html>`;

const script = `const result = document.getElementById('result');
fetch('/config.json').then(response => response.json()).then(({ clientId }) => {
  const gsi = document.createElement('script');
  gsi.src = 'https://accounts.google.com/gsi/client';
  gsi.onload = () => {
    google.accounts.id.initialize({ client_id: clientId, async callback({ credential }) {
      const response = await fetch('/api/poc/whoami', { method: 'POST', headers: { Authorization: 'Bearer ' + credential } });
      const body = await response.json();
      result.textContent = response.ok ? 'Hola ' + (body.name || body.email) + '. Visitas guardadas en D1: ' + body.visits : body.error;
    } });
    google.accounts.id.renderButton(document.getElementById('google-button'), { theme: 'outline', size: 'large', text: 'signin_with' });
  };
  document.head.append(gsi);
});
`;

const respond = (body, type, status = 200) => new Response(body, { status, headers: { 'content-type': type, ...security } });
const json = (value, status = 200) => respond(JSON.stringify(value), 'application/json; charset=utf-8', status);
const denied = () => json({ error: 'Not invited or session invalid' }, 401);

export function createWorker({ verifier }) {
  const authorizers = new Map();
  let schemaReady = false;

  const authorizerFor = env => {
    const key = `${env.GOOGLE_CLIENT_ID}\n${env.INVITED_EMAILS}`;
    if (!authorizers.has(key)) {
      authorizers.set(key, createGoogleAuthorizer({ client: verifier, clientId: env.GOOGLE_CLIENT_ID, invitedEmails: String(env.INVITED_EMAILS ?? '').split(',') }));
    }
    return authorizers.get(key);
  };

  async function whoami(request, env) {
    if (typeof env.GOOGLE_CLIENT_ID !== 'string' || !env.GOOGLE_CLIENT_ID.trim()) return denied();
    const identity = await authorizerFor(env)({ headers: { authorization: request.headers.get('authorization') ?? undefined } });
    if (!identity) return denied();
    if (!schemaReady) {
      await env.DB.exec('CREATE TABLE IF NOT EXISTS poc_visits (id INTEGER PRIMARY KEY, email TEXT NOT NULL, visited_at INTEGER NOT NULL)');
      schemaReady = true;
    }
    await env.DB.prepare('INSERT INTO poc_visits (email, visited_at) VALUES (?, ?)').bind(identity.email, Date.now()).run();
    const { visits } = await env.DB.prepare('SELECT COUNT(*) AS visits FROM poc_visits WHERE email = ?').bind(identity.email).first();
    return json({ email: identity.email, name: identity.name, visits });
  }

  return {
    async fetch(request, env) {
      const { pathname } = new URL(request.url);
      if (pathname === '/api/poc/whoami') return request.method === 'POST' ? whoami(request, env) : json({ error: 'Method not allowed' }, 405);
      if (request.method !== 'GET' && request.method !== 'HEAD') return json({ error: 'Method not allowed' }, 405);
      if (pathname === '/') return respond(page, 'text/html; charset=utf-8');
      if (pathname === '/poc.js') return respond(script, 'text/javascript; charset=utf-8');
      if (pathname === '/config.json') return json({ clientId: env.GOOGLE_CLIENT_ID ?? '' });
      return json({ error: 'Not found' }, 404);
    },
  };
}

export default createWorker({ verifier: createGoogleIdTokenVerifier() });
