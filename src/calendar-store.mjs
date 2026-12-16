import { transaction } from './db.mjs';
import { StoreError } from './task-store.mjs';

const types = new Set([
  'Entrenamientos y scrims', 'Partidos y torneos', 'Reuniones', 'Contenido y redes', 'Otros eventos',
]);

function canonical(value) {
  if (typeof value !== 'string' || value.length !== 24) return false;
  const date = new Date(value);
  return Number.isFinite(date.getTime()) && date.toISOString() === value;
}

function validate(input, members, occurrences) {
  const title = typeof input.title === 'string' ? input.title.trim() : '';
  const { type, participants } = input;
  const invited = new Set(members.map(member => member.email));
  if (!title || title.length > 120 || title.includes('\0') || !title.isWellFormed() || !types.has(type)
    || !Array.isArray(participants) || new Set(participants).size !== participants.length
    || !participants.every(email => invited.has(email))
    || !Array.isArray(occurrences) || !occurrences.length || occurrences.length > 260
    || !occurrences.every(time => canonical(time?.start) && canonical(time.end) && time.end > time.start)) {
    throw new StoreError(400, 'Invalid calendar event');
  }
  return { title, type, participants };
}

export function createCalendarStore(db, { publish, now }) {
  db.exec(`CREATE TABLE IF NOT EXISTS calendar_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    title TEXT NOT NULL,
    type TEXT NOT NULL,
    participants TEXT NOT NULL,
    start TEXT NOT NULL,
    end TEXT NOT NULL CHECK (end > start)
  ) STRICT;`);
  const list = db.prepare('SELECT * FROM calendar_events ORDER BY start, id');
  const insert = db.prepare('INSERT INTO calendar_events (title, type, participants, start, end) VALUES (?, ?, ?, ?, ?)');
  const update = db.prepare(`UPDATE calendar_events SET title = ?1, type = ?2,
    participants = ?3, start = ?4, end = ?5 WHERE id = ?6 AND
    (title, type, participants, start, end) <> (?1, ?2, ?3, ?4, ?5)`);
  const exists = db.prepare('SELECT 1 FROM calendar_events WHERE id = ?');
  const remove = db.prepare('DELETE FROM calendar_events WHERE id = ? RETURNING title, participants');

  function announce(actor, operation, fields) {
    publish({ scope: 'calendar', action: 'calendar_changed', actor, at: now?.() }, operation, fields);
  }

  return {
    list() {
      return list.all().map(row => ({ ...row, participants: JSON.parse(row.participants) }));
    },
    create(input, members, actor) {
      const fields = validate(input, members, input.occurrences);
      const participants = JSON.stringify(fields.participants);
      const events = [];
      transaction(db, () => {
        for (const { start, end } of input.occurrences) {
          const { lastInsertRowid: id } = insert.run(fields.title, fields.type, participants, start, end);
          events.push({ id, ...fields, start, end });
        }
      });
      announce(actor, 'created', fields);
      return events;
    },
    update(id, input, members, actor) {
      const fields = validate(input, members, [input]);
      const event = { id, ...fields, start: input.start, end: input.end };
      const result = update.run(fields.title, fields.type, JSON.stringify(fields.participants), input.start, input.end, id);
      if (result.changes) announce(actor, 'updated', fields);
      else if (!exists.get(id)) throw new StoreError(404, 'Event not found');
      return event;
    },
    remove(id, actor) {
      const removed = remove.get(id);
      if (!removed) throw new StoreError(404, 'Event not found');
      announce(actor, 'cancelled', { title: removed.title, participants: JSON.parse(removed.participants) });
      return { deleted: true };
    },
  };
}
