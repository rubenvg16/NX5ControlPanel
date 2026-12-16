import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { isIP } from 'node:net';
import { fileURLToPath } from 'node:url';
import { columnsOf } from './db.mjs';
import { generateVAPIDKeys, sendNotification as webPushSend } from 'web-push';

export const notificationTypes = ['created', 'moved', 'edited', 'assigned', 'commented', 'checklist', 'links', 'archive', 'directory'];
export const defaultTypes = { created: true, moved: true, edited: false, assigned: true, commented: true, checklist: false, links: false, archive: false, directory: false };

const defaultAlerts = { calendar: false, eventMinutes: 0, taskMinutes: 0 };
const reminderMinutes = new Set([0, 5, 10, 15, 30, 60, 120, 1440]);
const maxSubscriptions = 10;
const base64url = /^[A-Za-z0-9_-]+$/;
const stateNames = { pending: 'Pendiente', in_progress: 'En curso', done: 'Hecha' };
const fieldNames = { title: 'título', description: 'descripción', priority: 'prioridad', labels: 'etiquetas', assignees: 'responsables', due: 'fecha límite', dueTime: 'hora límite' };
const typeOf = action => {
  if (['created', 'moved', 'edited', 'commented'].includes(action)) return action;
  if (action.startsWith('checklist_')) return 'checklist';
  if (action.startsWith('link_')) return 'links';
  if (['archived', 'restored', 'deleted'].includes(action)) return 'archive';
  if (action.startsWith('resource_')) return 'directory';
  return null; // reordered, comment_deleted and anything unknown never notify.
};

/** Loads the VAPID key pair from `file` (a path or file URL), generating and storing it (owner-only) the first time. */
export function loadVapidKeys(location) {
  if (!location) return generateVAPIDKeys();
  const file = location instanceof URL ? fileURLToPath(location) : location;
  if (existsSync(file)) {
    // Never echo the file contents: they hold the private key.
    const invalid = () => new Error(`Invalid VAPID key file: ${file}`);
    let stored;
    try {
      stored = JSON.parse(readFileSync(file, 'utf8'));
    } catch {
      throw invalid();
    }
    const { publicKey, privateKey } = stored ?? {};
    const sized = (key, bytes) => typeof key === 'string' && base64url.test(key) && Buffer.from(key, 'base64url').length === bytes && Buffer.from(key, 'base64url').toString('base64url') === key;
    if (!sized(publicKey, 65) || !sized(privateKey, 32)) throw invalid();
    return { publicKey, privateKey };
  }
  const keys = generateVAPIDKeys();
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(keys), { flag: 'wx', mode: 0o600 });
  return keys;
}

function validSubscription(input, userAgent) {
  if (input.mobile !== true || /\b(iPad|Tablet)\b/i.test(userAgent)) return null;
  if (!/\b(iPhone|iPod)\b/i.test(userAgent) && !/\bAndroid\b.*\bMobile\b/i.test(userAgent)) return null;
  const topKeys = Object.keys(input).filter(key => key !== 'expirationTime' && key !== 'mobile');
  const { endpoint, keys } = input;
  if (topKeys.sort().join() !== 'endpoint,keys' || typeof endpoint !== 'string' || endpoint.length > 2048) return null;
  if (!keys || typeof keys !== 'object' || Array.isArray(keys) || Object.keys(keys).sort().join() !== 'auth,p256dh') return null;
  const { p256dh, auth } = keys;
  if (typeof p256dh !== 'string' || typeof auth !== 'string' || !base64url.test(p256dh) || !base64url.test(auth)) return null;
  if (p256dh.length < 80 || p256dh.length > 100 || auth.length < 16 || auth.length > 32) return null;
  try {
    const url = new URL(endpoint);
    if (url.protocol !== 'https:' || url.username || url.password) return null;
    // Real push services use DNS names: refuse IP literals (loopback and private ranges included) and localhost.
    const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
    if (isIP(host) || host === 'localhost' || host.endsWith('.localhost')) return null;
  } catch {
    return null;
  }
  return { endpoint, p256dh, auth };
}

function validAlerts(alerts) {
  return alerts && typeof alerts === 'object' && !Array.isArray(alerts) && Object.keys(alerts).length === 3
    && typeof alerts.calendar === 'boolean' && reminderMinutes.has(alerts.eventMinutes) && reminderMinutes.has(alerts.taskMinutes);
}

function validTypes(input) {
  if (Object.keys(input).some(key => key !== 'types' && key !== 'alerts')) return null;
  const { types } = input;
  if (!types || typeof types !== 'object' || Array.isArray(types)) return null;
  if (Object.keys(types).sort().join() !== [...notificationTypes].sort().join()) return null;
  return notificationTypes.every(type => typeof types[type] === 'boolean') ? Object.fromEntries(notificationTypes.map(type => [type, types[type]])) : null;
}

/**
 * Notification preferences, push subscriptions and the sender that turns bus events into Web Push messages.
 * `sendNotification(subscription, payload, options)` and `now` are injectable; sending never blocks or throws into the caller.
 */
export function createNotifications(db, { bus, invited, vapidFile, vapidSubject, sendNotification = webPushSend, now = () => new Date().toISOString(), log = message => console.error(message) } = {}) {
  db.exec(`CREATE TABLE IF NOT EXISTS notification_settings (email TEXT PRIMARY KEY, types TEXT NOT NULL) STRICT;
    CREATE TABLE IF NOT EXISTS push_subscriptions (endpoint TEXT PRIMARY KEY, email TEXT NOT NULL, p256dh TEXT NOT NULL, auth TEXT NOT NULL, created_at TEXT NOT NULL) STRICT;
    CREATE INDEX IF NOT EXISTS push_subscriptions_email ON push_subscriptions (email);`);
  db.exec('CREATE TABLE IF NOT EXISTS members (email TEXT PRIMARY KEY, name TEXT NOT NULL) STRICT;');
  // Existing endpoints have never confirmed a phone opt-in. Only a fresh POST can enable them.
  if (!columnsOf(db, 'push_subscriptions').has('mobile')) {
    db.exec('ALTER TABLE push_subscriptions ADD COLUMN mobile INTEGER NOT NULL DEFAULT 0 CHECK (mobile IN (0, 1))');
  }
  if (!columnsOf(db, 'notification_settings').has('alerts')) {
    db.exec('ALTER TABLE notification_settings ADD COLUMN alerts TEXT');
  }
  const vapid = loadVapidKeys(vapidFile);
  const subject = vapidSubject || 'mailto:nx5@example.com';
  const sql = {
    settings: db.prepare('SELECT types, alerts FROM notification_settings WHERE email = ?'),
    saveSettings: db.prepare(`INSERT INTO notification_settings (email, types, alerts) VALUES (?, ?, ?)
      ON CONFLICT (email) DO UPDATE SET types = excluded.types, alerts = excluded.alerts`),
    subscribe: db.prepare(`INSERT INTO push_subscriptions (endpoint, email, p256dh, auth, created_at, mobile) VALUES (?, ?, ?, ?, ?, 1)
      ON CONFLICT (endpoint) DO UPDATE SET email = excluded.email, p256dh = excluded.p256dh, auth = excluded.auth, mobile = 1`),
    unsubscribe: db.prepare('DELETE FROM push_subscriptions WHERE endpoint = ? AND email = ? RETURNING endpoint'),
    drop: db.prepare('DELETE FROM push_subscriptions WHERE endpoint = ?'),
    trim: db.prepare('DELETE FROM push_subscriptions WHERE email = ?1 AND rowid NOT IN (SELECT rowid FROM push_subscriptions WHERE email = ?1 ORDER BY created_at DESC, rowid DESC LIMIT ?2)'),
    subscriptions: db.prepare('SELECT endpoint, email, p256dh, auth FROM push_subscriptions WHERE mobile = 1 ORDER BY created_at, endpoint'),
    devices: db.prepare('SELECT endpoint, p256dh, auth FROM push_subscriptions WHERE mobile = 1 AND email = ? ORDER BY created_at, endpoint'),
    mobileMembers: db.prepare('SELECT DISTINCT email FROM push_subscriptions WHERE mobile = 1 ORDER BY email'),
    name: db.prepare('SELECT name FROM members WHERE email = ?'),
  };
  const typesFor = email => {
    const row = sql.settings.get(email);
    if (!row) return { ...defaultTypes };
    try {
      return { ...defaultTypes, ...JSON.parse(row.types) };
    } catch {
      return { ...defaultTypes };
    }
  };
  const mobileMembers = () => sql.mobileMembers.all().map(row => row.email);
  const alertsFor = email => {
    const stored = sql.settings.get(email)?.alerts;
    if (!stored) return { ...defaultAlerts };
    try {
      const alerts = JSON.parse(stored);
      if (validAlerts(alerts)) return alerts;
    } catch { /* Invalid preferences must not opt anyone in. */ }
    return { ...defaultAlerts };
  };
  const nameOf = email => sql.name.get(email)?.name || email.split('@')[0];

  function sentence(event, who, recipientAssigned) {
    const detail = event.detail ?? {};
    const task = `«${event.title}»`;
    if (recipientAssigned) return `${who} te asignó la tarea ${task}`;
    switch (event.action) {
      case 'created': return `${who} creó la tarea ${task}`;
      case 'edited': return `${who} editó la tarea ${task} (${(detail.fields ?? []).map(field => fieldNames[field] ?? field).join(', ')})`;
      case 'moved': return `${who} movió ${task} a ${stateNames[detail.to] ?? detail.to}`;
      case 'archived': return `${who} archivó la tarea ${task}`;
      case 'restored': return `${who} restauró la tarea ${task}`;
      case 'deleted': return `${who} eliminó la tarea ${task}`;
      case 'checklist_added': return `${who} añadió la subtarea «${detail.text}» en ${task}`;
      case 'checklist_edited': return `${who} editó la subtarea «${detail.text}» en ${task}`;
      case 'checklist_done': return `${who} completó la subtarea «${detail.text}» en ${task}`;
      case 'checklist_undone': return `${who} reabrió la subtarea «${detail.text}» en ${task}`;
      case 'checklist_removed': return `${who} eliminó la subtarea «${detail.text}» en ${task}`;
      case 'link_added': return `${who} añadió el enlace «${detail.title}» en ${task}`;
      case 'link_removed': return `${who} eliminó el enlace «${detail.title}» en ${task}`;
      case 'commented': return `${who} comentó la tarea ${task}`;
      case 'resource_added': return `${who} añadió ${task} al directorio`;
      case 'resource_edited': return `${who} editó ${task} en el directorio`;
      default: return `${who} hizo un cambio en ${task}`;
    }
  }

  let closed = false;
  async function deliver(subscription, payload, ttlSeconds = 3600) {
    try {
      await sendNotification({ endpoint: subscription.endpoint, keys: { p256dh: subscription.p256dh, auth: subscription.auth } }, payload, { vapidDetails: { subject, publicKey: vapid.publicKey, privateKey: vapid.privateKey }, TTL: ttlSeconds, timeout: 10000 });
    } catch (error) {
      if (closed) return; // The database is gone: a late result has nothing left to update.
      const status = Number(error?.statusCode);
      if (status === 404 || status === 410) {
        sql.drop.run(subscription.endpoint);
        sync();
      }
      // Never log the endpoint, keys or the error message (it may echo them).
      log(`Push notification failed${Number.isInteger(status) && status > 0 ? ` (status ${status})` : ''}`);
    }
  }

  // Calendar and reminder callers select the recipient and check their individual preferences.
  function sendTo(email, { title, body, url }, ttlSeconds = 3600) {
    if (closed) return;
    const payload = JSON.stringify({ title, body, url });
    for (const subscription of sql.devices.all(email)) deliver(subscription, payload, ttlSeconds);
  }

  function dispatch(event) {
    const baseType = typeOf(String(event.action));
    const added = new Set(event.addedAssignees ?? []);
    if (!baseType && !added.size) return;
    const who = nameOf(event.actor);
    const tag = event.taskId ? `task-${event.taskId}` : event.resourceId ? `resource-${event.resourceId}` : 'nx5';
    for (const subscription of sql.subscriptions.all()) {
      if (subscription.email === event.actor || (invited && !invited.has(subscription.email))) continue;
      const types = typesFor(subscription.email);
      // A new assignee gets the «assigned» wording; with that type off, they fall back to the event's own type.
      const assigned = added.has(subscription.email) && types.assigned;
      if (!assigned && !(baseType && types[baseType])) continue;
      // One message per person per event (sent to each of that person's devices).
      const payload = JSON.stringify({ title: 'NX5', body: sentence(event, who, assigned), tag, url: '/' });
      deliver(subscription, payload);
    }
  }

  // Listen on the bus only while somebody has a subscription, so an idle server adds no subscriber.
  const count = db.prepare('SELECT COUNT(*) AS total FROM push_subscriptions WHERE mobile = 1');
  let unsubscribe = null;
  const onEvent = event => {
    // Sending is detached from the mutation that caused the event.
    queueMicrotask(() => {
      if (closed) return;
      try {
        dispatch(event);
      } catch {
        log('Push notification failed');
      }
    });
  };
  const sync = () => {
    const wanted = Boolean(bus) && count.get().total > 0;
    if (wanted && !unsubscribe) unsubscribe = bus.subscribe(onEvent);
    else if (!wanted && unsubscribe) {
      unsubscribe();
      unsubscribe = null;
    }
  };
  sync();

  /** Handles /api/settings/notifications and /api/push/subscriptions for a signed-in user. */
  async function handle(request, response, path, { send, readJson, user }) {
    const email = user.email;
    const reject = (status, error) => send(response, status, { error });
    if (path === 'settings/notifications') {
      if (request.method === 'GET') return send(response, 200, { types: typesFor(email), alerts: alertsFor(email), publicKey: vapid.publicKey });
      if (request.method === 'PUT') {
        const input = await readJson(request);
        const types = validTypes(input);
        const alerts = input.alerts === undefined ? alertsFor(email) : input.alerts;
        if (!types || !validAlerts(alerts)) return reject(400, 'Invalid settings');
        sql.saveSettings.run(email, JSON.stringify(types), JSON.stringify(alerts));
        return send(response, 200, { types, alerts, publicKey: vapid.publicKey });
      }
      response.setHeader('Allow', 'GET, PUT');
      return reject(405, 'Method not allowed');
    }
    if (request.method === 'POST') {
      const subscription = validSubscription(await readJson(request), request.headers['user-agent']);
      if (!subscription) return reject(400, 'Invalid subscription');
      sql.subscribe.run(subscription.endpoint, email, subscription.p256dh, subscription.auth, now());
      sql.trim.run(email, maxSubscriptions);
      sync();
      return send(response, 201, { subscribed: true });
    }
    if (request.method === 'DELETE') {
      const input = await readJson(request);
      if (Object.keys(input).join() !== 'endpoint' || typeof input.endpoint !== 'string' || !input.endpoint || input.endpoint.length > 2048) return reject(400, 'Invalid subscription');
      if (!sql.unsubscribe.get(input.endpoint, email)) return reject(404, 'Subscription not found');
      sync();
      return send(response, 200, { removed: true });
    }
    response.setHeader('Allow', 'POST, DELETE');
    return reject(405, 'Method not allowed');
  }

  return { handle, mobileMembers, alertsFor, sendTo, close: () => { closed = true; unsubscribe?.(); unsubscribe = null; }, publicKey: vapid.publicKey };
}
