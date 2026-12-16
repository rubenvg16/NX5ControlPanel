import { readFileSync } from 'node:fs';
import { createGoogleAuthorizer } from './google-auth.mjs';
import { createTaskServer } from './tasks.mjs';

const csp = ["default-src 'self'", "script-src 'self' https://accounts.google.com/gsi/client", "style-src 'self' https://accounts.google.com/gsi/style", "frame-src https://accounts.google.com/gsi/", "worker-src 'self'", "manifest-src 'self'", "connect-src 'self' https://accounts.google.com/gsi/", "object-src 'none'", "base-uri 'none'", "frame-ancestors 'none'", "form-action 'none'"].join('; ');
const assets = [
  ['/', 'index.html', 'text/html; charset=utf-8'],
  ['/board.css', 'board.css', 'text/css; charset=utf-8'],
  ['/board.js', 'board.js', 'text/javascript; charset=utf-8'],
  ['/calendar.js', 'calendar.js', 'text/javascript; charset=utf-8'],
  ['/filter-bar.js', 'filter-bar.js', 'text/javascript; charset=utf-8'],
  ['/calendar-dates.js', 'calendar-dates.js', 'text/javascript; charset=utf-8'],
  ['/calendar.css', 'calendar.css', 'text/css; charset=utf-8'],
  ['/theme.js', 'theme.js', 'text/javascript; charset=utf-8'],
  ['/task-detail.js', 'task-detail.js', 'text/javascript; charset=utf-8'],
  ['/live.js', 'live.js', 'text/javascript; charset=utf-8'],
  ['/task-drag.js', 'task-drag.js', 'text/javascript; charset=utf-8'],
  ['/task-drag.css', 'task-drag.css', 'text/css; charset=utf-8'],
  ['/sw.js', 'sw.js', 'text/javascript; charset=utf-8', { 'Service-Worker-Allowed': '/' }],
  ['/manifest.webmanifest', 'manifest.webmanifest', 'application/manifest+json'],
  ['/brand/nx5.png', 'brand/nx5.png', 'image/png'],
  ['/brand/topography.jpg', 'brand/topography.jpg', 'image/jpeg'],
  ['/brand/manrope.woff2', 'brand/manrope.woff2', 'font/woff2'],
  ['/brand/space-grotesk.woff2', 'brand/space-grotesk.woff2', 'font/woff2'],
];

export function createApp({ filename, client, clientId, invitedEmails, vapidFile, vapidSubject }) {
  const authorize = createGoogleAuthorizer({ client, clientId, invitedEmails });
  const pages = new Map(assets.map(([route, path, type, headers = {}]) => [route, [type, readFileSync(new URL(`../public/${path}`, import.meta.url)), headers]]));
  pages.set('/config.json', ['application/json; charset=utf-8', JSON.stringify({ clientId }), {}]);
  return createTaskServer({ filename, authorize, enableSessions: true, members: invitedEmails, vapidFile, vapidSubject, serve(request, response) {
    const page = pages.get(request.url);
    if (!page || request.method !== 'GET') return false;
    const [type, data, extra] = page;
    response.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'strict-origin-when-cross-origin', 'Cross-Origin-Opener-Policy': 'same-origin-allow-popups', 'Content-Security-Policy': csp, ...extra });
    response.end(data);
    return true;
  } });
}
