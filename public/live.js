/** Live updates: a Server-Sent Events parser, a reconnecting connection to `/api/events` and the notice wording. No DOM here. */
import { fieldNames } from './task-detail.js';

/**
 * Incremental SSE parser. `push(text)` accepts chunks split anywhere (inside a line, between CR and LF, inside a field name).
 * `onMessage({ event, data })` runs once per dispatched message; comment lines (`: ping`) are ignored.
 */
export function createSseParser(onMessage) {
  let buffer = '';
  let event = '';
  let data = [];
  const line = text => {
    if (text === '') {
      if (data.length) onMessage({ event: event || 'message', data: data.join('\n') });
      event = '';
      data = [];
      return;
    }
    if (text.startsWith(':')) return;
    const colon = text.indexOf(':');
    const field = colon < 0 ? text : text.slice(0, colon);
    let value = colon < 0 ? '' : text.slice(colon + 1);
    if (value.startsWith(' ')) value = value.slice(1);
    if (field === 'event') event = value;
    else if (field === 'data') data.push(value);
  };
  return {
    push(chunk) {
      buffer += chunk;
      for (;;) {
        const end = buffer.search(/[\r\n]/);
        if (end < 0) return;
        // A trailing CR may be the first half of CRLF: wait for the next chunk.
        if (buffer[end] === '\r' && end === buffer.length - 1) return;
        const text = buffer.slice(0, end);
        buffer = buffer.slice(end + (buffer[end] === '\r' && buffer[end + 1] === '\n' ? 2 : 1));
        line(text);
      }
    },
    reset() { buffer = ''; event = ''; data = []; },
  };
}

/**
 * Keeps `/api/events` open while started. Reconnects after network errors or a dropped stream with exponential backoff
 * (minDelay, doubling, capped at maxDelay; reset by a `ready` event). A 401 or an `expired` event stops it and calls
 * `onUnauthorized` / `onExpired`. `onEvent(name, data, { reconnected })` gets `ready` and `change` with parsed JSON.
 */
export function createLiveConnection({ fetch: request = globalThis.fetch.bind(globalThis), getToken, onEvent, onStatus = () => {}, onUnauthorized = () => {}, onExpired = () => {},
  setTimer = (fn, ms) => setTimeout(fn, ms), clearTimer = id => clearTimeout(id), minDelay = 1000, maxDelay = 30000, url = '/api/events' }) {
  let running = false;
  let attempts = 0;
  let timer = null;
  let controller = null;
  let everReady = false;
  let dropped = false;

  async function connect() {
    timer = null;
    const token = getToken();
    if (!running || !token) return;
    const mine = controller = new AbortController();
    let outcome = 'retry';
    const parser = createSseParser(({ event, data }) => {
      if (outcome !== 'retry') return;
      if (event === 'expired') { outcome = 'expired'; return; }
      if (event !== 'ready' && event !== 'change') return;
      let parsed;
      try { parsed = JSON.parse(data); } catch { return; }
      if (event === 'ready') {
        attempts = 0;
        const reconnected = everReady && dropped;
        everReady = true;
        dropped = false;
        onStatus('live');
        onEvent('ready', parsed, { reconnected });
      } else onEvent('change', parsed, { reconnected: false });
    });
    try {
      const response = await request(url, { headers: { Authorization: `Bearer ${token}` }, signal: mine.signal });
      if (response.status === 401) outcome = 'unauthorized';
      else if (response.ok && response.body) {
        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        try {
          while (running && mine === controller && outcome === 'retry') {
            const { done, value } = await reader.read();
            if (done) break;
            parser.push(decoder.decode(value, { stream: true }));
          }
        } finally {
          reader.cancel().catch(() => {});
        }
      }
    } catch {
      // Network error or abort: handled below.
    }
    if (!running || mine !== controller) return;
    if (outcome === 'unauthorized') { stop(); onUnauthorized(); return; }
    if (outcome === 'expired') { stop(); onExpired(); return; }
    dropped = true;
    onStatus('reconnecting');
    const delay = Math.min(maxDelay, minDelay * 2 ** attempts);
    attempts++;
    timer = setTimer(connect, delay);
  }

  function stop() {
    running = false;
    controller?.abort();
    controller = null;
    if (timer !== null) clearTimer(timer);
    timer = null;
  }

  return {
    start() {
      if (running) return;
      running = true;
      attempts = 0;
      everReady = false;
      dropped = false;
      connect();
    },
    stop,
    get running() { return running; },
  };
}

const stateNames = { pending: 'Pendiente', in_progress: 'En curso', done: 'Hecha' };

/** Spanish sentence for a change event, with the same wording as the history and the push notifications. */
export function describeChange(event, members, me) {
  const found = members.find(member => member.email === event.actor);
  const who = found?.name?.trim() || String(event.actor).split('@')[0];
  const detail = event.detail ?? {};
  const task = `«${event.title}»`;
  if (me && (event.addedAssignees ?? []).includes(me)) return `${who} te asignó la tarea ${task}`;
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
    case 'comment_deleted': return `${who} eliminó un comentario en ${task}`;
    case 'calendar_changed': return `${who} actualizó el calendario`;
    case 'resource_added': return `${who} añadió ${task} al directorio`;
    case 'resource_edited': return `${who} editó ${task} en el directorio`;
    default: return `${who} hizo un cambio en ${task}`;
  }
}

/** Whether another member's change deserves a brief notice (own changes and same-column reorders do not). */
export const shouldNotify = (event, me) => event.actor !== me && event.action !== 'reordered'
  && ((event.scope !== 'calendar' && event.action !== 'calendar_changed') || event.noticeForMe === true);

/** Decode a URL-safe base64 VAPID public key for `pushManager.subscribe`. */
export function urlBase64ToUint8Array(value) {
  const padded = value.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(value.length / 4) * 4, '=');
  return Uint8Array.from(atob(padded), char => char.charCodeAt(0));
}
