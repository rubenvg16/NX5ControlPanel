const madrid = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Europe/Madrid', hourCycle: 'h23',
  year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
});

// Represent the Madrid wall clock as UTC so we can subtract it from a local target.
function wallClock(instant) {
  const parts = Object.fromEntries(madrid.formatToParts(instant).map(({ type, value }) => [type, value]));
  return Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute);
}

function taskDeadline({ due, dueTime }) {
  const target = Date.parse(`${due}T${dueTime ?? '23:59'}:00Z`);
  if (!Number.isFinite(target)) return NaN;
  // Start with yesterday's offset: first occurrence in a fold, shift forward in a gap.
  const yesterday = target - 86400000;
  const candidate = target - (wallClock(yesterday) - yesterday);
  const correction = target - wallClock(candidate);
  if (!correction) return candidate;
  const adjusted = candidate + correction;
  return wallClock(adjusted) === target ? adjusted : candidate;
}

export function createReminderScanner(db, {
  tasks, events, mobileMembers, alertsFor, sendTo, now = () => new Date().toISOString(),
}) {
  db.exec(`CREATE TABLE IF NOT EXISTS reminder_deliveries (
    email TEXT NOT NULL,
    kind TEXT NOT NULL,
    item_id INTEGER NOT NULL,
    deadline INTEGER NOT NULL,
    PRIMARY KEY (email, kind, item_id, deadline)
  ) STRICT;
  CREATE INDEX IF NOT EXISTS reminder_expiry ON reminder_deliveries (deadline);`);
  const expire = db.prepare('DELETE FROM reminder_deliveries WHERE deadline <= ?');
  const claim = db.prepare(`INSERT INTO reminder_deliveries (email, kind, item_id, deadline)
    VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING`);

  return function scan() {
    const preferences = new Map(mobileMembers().map(email => [email, alertsFor(email)]));
    if (!preferences.size) return;
    const current = Date.parse(now());
    if (!Number.isFinite(current)) return;
    expire.run(current);

    function remind(kind, id, deadline, recipients, notice) {
      const remaining = deadline - current;
      if (!(remaining > 0)) return;
      for (const email of recipients) {
        const minutes = preferences.get(email)?.[`${kind}Minutes`];
        if (!(minutes > 0) || remaining > minutes * 60000) continue;
        // Claim before handing off to the asynchronous push sender, including across restarts.
        if (claim.run(email, kind, id, deadline).changes) {
          sendTo(email, notice, Math.floor(remaining / 1000));
        }
      }
    }

    for (const task of tasks()) {
      if (task.archived || task.state === 'done' || !task.due || !task.assignees.length) continue;
      remind('task', task.id, taskDeadline(task), task.assignees, {
        title: 'Tarea próxima a vencer', body: task.title, url: '/#tasks',
      });
    }
    for (const event of events()) {
      remind('event', event.id, Date.parse(event.start), event.participants, {
        title: 'Evento próximo', body: event.title, url: '/#calendar',
      });
    }
  };
}

/**
 * Unlike calendar ids, SQLite can reuse a deleted task id. Retire its claims
 * atomically so a replacement at the same deadline can notify. Persistent, so
 * it also holds on Durable Objects (call after the tasks and reminder tables exist).
 */
export function installTaskReminderRetirement(db) {
  db.exec(`CREATE TRIGGER IF NOT EXISTS retire_task_reminders AFTER DELETE ON tasks BEGIN
    DELETE FROM reminder_deliveries WHERE kind = 'task' AND item_id = OLD.id;
  END;`);
}
