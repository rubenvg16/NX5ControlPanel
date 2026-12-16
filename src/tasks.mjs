import { createServer } from 'node:http';
import { DatabaseSync } from 'node:sqlite';
import { createSessions, sameOrigin } from './sessions.mjs';
import { defaultBus } from './events.mjs';
import { createCalendarAlerts } from './calendar-alerts.mjs';
import { createReminderScanner, installTaskReminderRetirement } from './reminders.mjs';
import { createCalendarStore } from './calendar-store.mjs';
import { createNotifications } from './notifications.mjs';
import { createResources } from './resources.mjs';
import { createTaskStore, StoreError } from './task-store.mjs';

const maxBacklog = 1024 * 1024;
const calendarRoute = /^\/api\/(calendar)(?:\/([1-9][0-9]{0,14}))?$/;
const directoryRoute = /^\/api\/(directory(?:\/categories)?|resources\/([1-9][0-9]{0,14})\/(favorite|archive))$/;
const settingsRoute = /^\/api\/(settings\/notifications|push\/subscriptions)$/;
const route = /^\/api\/(tasks|resources|members|events)(?:\/([1-9][0-9]{0,14})(?:\/(checklist|links|comments)(?:\/([1-9][0-9]{0,14}))?)?)?$/;

class RequestError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function send(response, status, data) {
  response.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  response.end(JSON.stringify(data));
}

async function readJson(request, maxBytes = 16384) {
  if (request.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json') {
    throw new RequestError(415, 'Expected application/json');
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > maxBytes) {
      request.resume();
      throw new RequestError(413, 'Request body too large');
    }
    chunks.push(chunk);
  }
  try {
    const data = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (data && typeof data === 'object' && !Array.isArray(data)) return data;
  } catch {
    // The public response does not expose parsing details.
  }
  throw new RequestError(400, 'Invalid JSON object');
}

/** authorize resolves to the signed-in identity ({ email, name }) or a falsy value. */
export function createTaskServer({ filename, authorize = () => false, enableSessions = false, members = [], serve = () => false, now, bus = defaultBus, heartbeatMs = 25000, vapidFile, vapidSubject, sendNotification, log = console.error, reminderIntervalMs = 30000 }) {
  const invited = [...new Set(members.map(email => String(email).trim().toLowerCase()).filter(Boolean))].sort();
  if (!Number.isInteger(reminderIntervalMs) || reminderIntervalMs < 1 || reminderIntervalMs > 2147483647) {
    throw new RangeError('Invalid reminder interval');
  }
  const db = new DatabaseSync(filename);
  const team = new Set(invited);
  let store, resources, notifications, calendar, calendarAlerts, scan;
  try {
    store = createTaskStore(db, { members, now, publish: bus.publish });
    resources = createResources(db, { publish: bus.publish, now });
    db.exec('CREATE TABLE IF NOT EXISTS members (email TEXT PRIMARY KEY, name TEXT NOT NULL) STRICT;');
    notifications = createNotifications(db, { bus, invited: team, vapidFile, vapidSubject, sendNotification, now, log });
    calendarAlerts = createCalendarAlerts({ bus, invited: team, notifications, log });
    calendar = createCalendarStore(db, { publish: calendarAlerts.publish, now });
    scan = createReminderScanner(db, {
      tasks: store.list, events: calendar.list, now,
      mobileMembers: () => notifications.mobileMembers().filter(email => team.has(email)),
      alertsFor: notifications.alertsFor, sendTo: notifications.sendTo,
    });
    installTaskReminderRetirement(db);
  } catch (error) {
    notifications?.close();
    db.close();
    throw error;
  }
  const memberNames = db.prepare('SELECT email, name FROM members');
  const rememberMember = db.prepare('INSERT INTO members (email, name) VALUES (?, ?) ON CONFLICT (email) DO UPDATE SET name = excluded.name WHERE name IS NOT excluded.name');
  const streams = new Set();
  const sessions = enableSessions && createSessions(handle => {
    for (const stream of streams) if (stream.handle === handle) stream.end();
  });
  const streamSockets = new Set();
  const server = createServer(async (request, response) => {
    const listMembers = () => {
      const known = new Map(memberNames.all().map(row => [row.email, row.name]));
      return invited.map(email => ({ email, name: known.get(email) ?? null }));
    };
    const deny = allow => {
      response.setHeader('Allow', allow);
      throw new RequestError(405, 'Method not allowed');
    };
    try {
      const match = directoryRoute.exec(request.url) ?? calendarRoute.exec(request.url) ?? route.exec(request.url);
      const settings = settingsRoute.exec(request.url);
      const sessionRoute = sessions && request.url === '/api/session';
      if (!match && !settings && !sessionRoute) {
        if (serve(request, response)) return;
        throw new RequestError(404, 'Not found');
      }
      const unauthorized = () => new RequestError(401, 'Sign-in required');
      const authorization = request.headers.authorization;
      // Reserve the entire prefix, including malformed handles, before calling Google.
      const handle = sessions && /^Bearer nx5_/i.test(authorization) ? authorization.slice(7) : null;
      if ((sessionRoute || handle) && !sameOrigin(request)) throw unauthorized();
      if (sessionRoute) {
        if (!['POST', 'DELETE'].includes(request.method)) return deny('POST, DELETE');
        if (request.headers['x-nx5-session'] !== '1' || (request.method === 'DELETE') !== Boolean(handle)) {
          throw unauthorized();
        }
      }
      const user = handle ? sessions.restore(request, handle) : await authorize(request);
      if (!user || typeof user !== 'object' || typeof user.email !== 'string' || !user.email) throw unauthorized();
      if (sessionRoute) {
        if (request.method === 'DELETE') {
          sessions.logout(request, response, handle);
          return send(response, 204);
        }
        const issued = sessions.issue(request, response, user);
        if (!issued) throw unauthorized();
        return send(response, 201, { handle: issued });
      }
      if (typeof user.name === 'string' && user.name) rememberMember.run(user.email, user.name);
      if (settings) return await notifications.handle(request, response, settings[1], { send, readJson, user });
      const [, collection, id, sub, subText] = match;
      if (collection === 'events') {
        if (id) throw new RequestError(404, 'Not found');
        if (request.method !== 'GET') return deny('GET');
        return openStream(request, response, user, handle);
      }
      if (collection === 'members') {
        if (request.method === 'GET' && !id) return send(response, 200, { me: user.email, members: listMembers() });
        response.setHeader('Allow', 'GET');
        throw new RequestError(405, 'Method not allowed');
      }
      if (collection === 'resources' && sub) throw new RequestError(404, 'Not found');
      if (collection.startsWith('resources') || collection.startsWith('directory')) {
        return await resources(request, response, id, { send, readJson, deny, actor: user.email, operation: sub ?? collection });
      }
      const actor = user.email;
      const method = request.method;
      if (collection === 'calendar') {
        if (!id) {
          if (method === 'GET') return send(response, 200, { events: calendar.list() });
          if (method !== 'POST') return deny('GET, POST');
          // A full 260-occurrence batch exceeds the normal 16 KiB limit.
          const input = await readJson(request, 64 * 1024);
          return send(response, 201, { events: calendar.create(input, listMembers(), actor) });
        }
        if (method === 'PUT') {
          const input = await readJson(request);
          return send(response, 200, { event: calendar.update(Number(id), input, listMembers(), actor) });
        }
        if (method === 'DELETE') return send(response, 200, calendar.remove(Number(id), actor));
        return deny('PUT, DELETE');
      }
      const taskId = id && Number(id);
      const subId = subText && Number(subText);
      const body = () => readJson(request);
      if (!id) {
        if (method === 'GET') return send(response, 200, { tasks: store.list() });
        if (method === 'POST') return send(response, 201, { task: store.create(await body(), actor) });
        return deny('GET, POST');
      }
      if (!sub) {
        if (method === 'GET') return send(response, 200, store.detail(taskId));
        if (method === 'PUT') return send(response, 200, { task: store.update(taskId, await body(), actor) });
        if (method === 'PATCH') return send(response, 200, { task: store.patch(taskId, await body(), actor) });
        if (method === 'DELETE') return send(response, 200, store.remove(taskId, actor));
        return deny('GET, PATCH, PUT, DELETE');
      }
      if (!subId) {
        if (method === 'POST') {
          const input = await body();
          const add = { checklist: 'addChecklistItem', links: 'addLink', comments: 'addComment' }[sub];
          return send(response, 201, store[add](taskId, input, actor));
        }
        return deny('POST');
      }
      if (method === 'DELETE') {
        const remove = { checklist: 'removeChecklistItem', links: 'removeLink', comments: 'removeComment' }[sub];
        return send(response, 200, store[remove](taskId, subId, actor));
      }
      if (method === 'PATCH' && sub === 'checklist') return send(response, 200, store.editChecklistItem(taskId, subId, await body(), actor));
      return deny(sub === 'checklist' ? 'PATCH, DELETE' : 'DELETE');
    } catch (error) {
      if (error instanceof RequestError || error instanceof StoreError) send(response, error.status, { error: error.message });
      else send(response, 500, { error: 'Task service unavailable' });
    }
  });
  function openStream(request, response, user, handle) {
    response.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      Connection: 'keep-alive',
    });
    // A client that stops reading must not make the server queue data without limit: drop it, it reconnects.
    const push = chunk => {
      if (response.writableEnded || response.destroyed) return;
      response.write(chunk);
      if (response.writableLength > maxBacklog) {
        stream.end();
        response.destroy();
      }
    };
    const write = (event, data) => push(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    let unsubscribe = () => {};
    let heartbeat, expiry;
    const stream = { handle, end() {
      unsubscribe();
      clearInterval(heartbeat);
      clearTimeout(expiry);
      streams.delete(stream);
      if (!response.writableEnded && !response.destroyed) response.end();
    } };
    streams.add(stream);
    const { socket } = request;
    streamSockets.add(socket);
    socket.once('close', () => streamSockets.delete(socket));
    response.on('close', stream.end);
    write('ready', { me: user.email });
    unsubscribe = bus.subscribe(event => calendarAlerts.forward(event, user.email, write));
    heartbeat = setInterval(() => push(': ping\n\n'), heartbeatMs);
    if (Number.isFinite(user.expiresAt)) {
      const wait = () => {
        const left = user.expiresAt - Date.now();
        if (left > 0) {
          expiry = setTimeout(wait, Math.min(left, 2 ** 30));
          return;
        }
        write('expired', {});
        stream.end();
      };
      wait();
    }
  }

  function runScan() {
    try {
      scan();
    } catch {
      log('Reminder scan failed');
    }
  }
  let reminderTimer;
  server.once('listening', () => {
    reminderTimer = setInterval(runScan, reminderIntervalMs);
    reminderTimer.unref();
    runScan();
  });

  // server.close() waits for open connections, so end the event streams first.
  const closeServer = server.close.bind(server);
  server.close = callback => {
    clearInterval(reminderTimer);
    if (sessions) sessions.clear();
    for (const stream of [...streams]) stream.end();
    const result = closeServer(callback);
    // A client that just went away can leave its connection half closed; never wait for it.
    for (const socket of streamSockets) socket.destroy();
    return result;
  };
  server.once('close', () => {
    notifications.close();
    db.close();
  });
  return server;
}
