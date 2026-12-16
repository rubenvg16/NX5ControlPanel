import { mkdirSync } from 'node:fs';
import { OAuth2Client } from 'google-auth-library';
import { createApp } from './app.mjs';

const clientId = process.env.GOOGLE_CLIENT_ID?.trim();
const invitedEmails = (process.env.INVITED_EMAILS ?? '').split(',').map(email => email.trim()).filter(Boolean);
if (!clientId || !invitedEmails.length) {
  console.error('Set GOOGLE_CLIENT_ID and INVITED_EMAILS before starting. See README.md.');
  process.exit(1);
}
const port = Number(process.env.PORT ?? 3000);
if (!Number.isInteger(port) || port < 1 || port > 65535) {
  console.error('PORT must be an integer from 1 to 65535.');
  process.exit(1);
}
const dir = new URL('../data/', import.meta.url);
mkdirSync(dir, { recursive: true });
const app = createApp({ filename: new URL('tasks.sqlite', dir), client: new OAuth2Client(), clientId, invitedEmails, vapidFile: new URL('vapid.json', dir), vapidSubject: process.env.VAPID_SUBJECT?.trim() || undefined });
app.listen(port, '127.0.0.1', () => console.log(`Board: http://localhost:${port}`));
