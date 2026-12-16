import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { createCalendarStore } from '../src/calendar-store.mjs';
import { createDurableObjectDatabase } from '../src/do-sqlite.mjs';
import { createNotifications } from '../src/notifications.mjs';
import { createReminderScanner, installTaskReminderRetirement } from '../src/reminders.mjs';
import { createResources } from '../src/resources.mjs';
import { createTaskStore } from '../src/task-store.mjs';

const ana = 'ana@example.org';
const at = '2030-01-01T00:00:00.000Z';
// What Cloudflare refuses in sql.exec(): transaction control and PRAGMA statements.
const forbidden = /(^|;)\s*(BEGIN|COMMIT|ROLLBACK|SAVEPOINT|RELEASE|PRAGMA)\b/i;

/** A `ctx.storage` double on node:sqlite with the Durable Object restrictions that matter here. */
function fakeStorage(file = ':memory:') {
  const raw = new DatabaseSync(file);
  raw.exec('PRAGMA foreign_keys = ON');
  let depth = 0;
  const cursor = rows => ({ toArray: () => rows, one: () => rows[0], rowsWritten: 0 });
  return {
    raw,
    sql: {
      exec(query, ...bindings) {
        if (forbidden.test(query)) throw new Error(`not authorized: ${query.trim().slice(0, 40)}`);
        if (!bindings.length && query.trim().replace(/;$/, '').includes(';')) {
          raw.exec(query);
          return cursor([]);
        }
        return cursor(raw.prepare(query).all(...bindings).map(row => ({ ...row })));
      },
    },
    transactionSync(work) {
      const name = `sp${depth++}`;
      raw.exec(`SAVEPOINT ${name}`);
      try {
        const result = work();
        if (result instanceof Promise) throw new Error('transactionSync callback must be synchronous');
        raw.exec(`RELEASE ${name}`);
        return result;
      } catch (error) {
        raw.exec(`ROLLBACK TO ${name}; RELEASE ${name}`);
        throw error;
      } finally {
        depth--;
      }
    },
  };
}

const openDo = file => {
  const storage = fakeStorage(file);
  return { storage, db: createDurableObjectDatabase(storage) };
};

test('the adapter keeps run() changes/lastInsertRowid and get() semantics', () => {
  const { db } = openDo();
  db.exec('CREATE TABLE t (id INTEGER PRIMARY KEY, v TEXT) STRICT');
  assert.deepEqual(db.prepare('INSERT INTO t (v) VALUES (?)').run('a'), { changes: 1, lastInsertRowid: 1 });
  assert.deepEqual(db.prepare('INSERT INTO t (v) VALUES (?)').run('b'), { changes: 1, lastInsertRowid: 2 });
  assert.equal(db.prepare('UPDATE t SET v = ? WHERE id = 9').run('x').changes, 0);
  assert.equal(db.prepare('UPDATE t SET v = ?').run('x').changes, 2);
  assert.equal(db.prepare('SELECT * FROM t WHERE id = 9').get(), undefined);
  assert.deepEqual(db.prepare('SELECT v FROM t WHERE id = ?').get(1), { v: 'x' });
  assert.equal(db.prepare('SELECT * FROM t').all().length, 2);
});

test('tasks are created, edited, moved and deleted with transactions mapped to transactionSync', () => {
  const { db } = openDo();
  const published = [];
  const store = createTaskStore(db, { members: [ana], now: () => at, publish: event => published.push(event.action) });
  const { id } = store.create({ title: 'A', assignees: [ana] }, ana);
  store.create({ title: 'B' }, ana);
  assert.equal(store.update(id, { title: 'A2', labels: ['x'], assignees: [] }, ana).title, 'A2');
  assert.equal(store.patch(id, { state: 'done', index: 0 }, ana).state, 'done');
  store.patch(id, { archived: true }, ana);
  assert.deepEqual(store.remove(id, ana), { deleted: id });
  assert.deepEqual(store.list().map(task => task.title), ['B']);
  assert.deepEqual(published, ['created', 'created', 'edited', 'moved', 'archived', 'deleted']);
  // A failure inside the transaction rolls back and publishes nothing.
  assert.throws(() => store.addChecklistItem(999, { text: 'x' }, ana));
  assert.equal(published.length, 6);
});

test('a calendar batch is all-or-nothing', () => {
  const { db } = openDo();
  const calendar = createCalendarStore(db, { publish() {}, now: () => at });
  const occurrence = day => ({ start: `2030-03-${day}T18:00:00.000Z`, end: `2030-03-${day}T19:00:00.000Z` });
  const input = { title: 'Scrim', type: 'Reuniones', participants: [], occurrences: [occurrence(10), occurrence(11)] };
  assert.deepEqual(calendar.create(input, [], ana).map(event => event.id), [1, 2]);
  // A pre-existing row makes the second insert fail on a constraint: the first one must not survive.
  db.exec('CREATE TRIGGER fail_second BEFORE INSERT ON calendar_events WHEN NEW.start LIKE \'%-13T%\' BEGIN SELECT RAISE(ABORT, \'boom\'); END');
  assert.throws(() => calendar.create({ ...input, occurrences: [occurrence(12), occurrence(13)] }, [], ana), /boom/);
  assert.deepEqual(calendar.list().map(event => event.id), [1, 2]);
  assert.equal(calendar.update(1, { ...input, ...occurrence(14) }, [], ana).start, occurrence(14).start);
  assert.deepEqual(calendar.remove(2, ana), { deleted: true });
});

test('resources and notification settings run through the adapter', async () => {
  const { db } = openDo();
  const published = [];
  const resources = createResources(db, { publish: event => published.push(event.action), now: () => at });
  const sent = [];
  const reply = (_, status, json) => [status, json];
  const call = (handler, request, ...args) => handler(request, {}, ...args);
  const category = await call(resources, { method: 'POST' }, undefined, { send: reply, deny: () => {}, readJson: async () => ({ name: 'Guides' }), actor: ana, operation: 'directory/categories' });
  assert.deepEqual(category, [201, { category: 'Guides' }]);
  const added = await call(resources, { method: 'POST' }, undefined, { send: reply, readJson: async () => ({ name: 'Doc', category: 'Guides', description: 'd', url: 'https://example.org/' }), actor: ana, operation: 'resources' });
  assert.equal(added[0], 201);
  assert.equal(added[1].resource.category, 'Guides');
  await call(resources, { method: 'PUT' }, added[1].resource.id, { send: reply, readJson: async () => ({ favorite: true }), actor: ana, operation: 'favorite' });
  const directory = await call(resources, { method: 'GET' }, undefined, { send: reply, actor: ana, operation: 'directory' });
  assert.deepEqual([directory[1].categories, directory[1].favorites], [['Guides'], [added[1].resource.id]]);

  const notifications = createNotifications(db, { sendNotification: async (...args) => sent.push(args), now: () => at, log() {} });
  const send = (_, status, json) => [status, json];
  const settings = { types: { created: true, moved: false, edited: false, assigned: true, commented: true, checklist: false, links: false, archive: false, directory: false } };
  const saved = await notifications.handle({ method: 'PUT' }, {}, 'settings/notifications', { send, readJson: async () => settings, user: { email: ana } });
  assert.equal(saved[0], 200);
  assert.deepEqual((await notifications.handle({ method: 'GET' }, {}, 'settings/notifications', { send, user: { email: ana } }))[1].types, settings.types);
  const phone = { method: 'POST', headers: { 'user-agent': 'Android 14 Mobile' } };
  const subscription = { endpoint: 'https://push.example.com/x', keys: { p256dh: 'B'.repeat(87), auth: 'A'.repeat(22) }, mobile: true };
  assert.equal((await notifications.handle(phone, {}, 'push/subscriptions', { send, readJson: async () => subscription, user: { email: ana } }))[0], 201);
  assert.deepEqual(notifications.mobileMembers(), [ana]);
  notifications.close();
});

test('reminders are claimed once, and deleting a task retires its claims through a persistent trigger', () => {
  const { db } = openDo();
  const store = createTaskStore(db, { members: [ana], now: () => at, publish() {} });
  const sent = [];
  const scan = createReminderScanner(db, {
    tasks: store.list, events: () => [], mobileMembers: () => [ana], now: () => '2030-01-05T09:45:00.000Z',
    alertsFor: () => ({ calendar: false, taskMinutes: 30, eventMinutes: 0 }), sendTo: (...args) => sent.push(args),
  });
  installTaskReminderRetirement(db);
  installTaskReminderRetirement(db);
  const { id } = store.create({ title: 'Review', due: '2030-01-05', dueTime: '11:00', assignees: [ana] }, ana);
  scan();
  scan();
  assert.equal(sent.length, 1);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM reminder_deliveries').get().n, 1);
  store.patch(id, { archived: true }, ana);
  store.remove(id, ana);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM reminder_deliveries').get().n, 0);
});

test('node schema version: heals a file migrated before a crash, never lowers a newer version, and a failed migration changes nothing', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'lol-do-version-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const open = (name, setup) => {
    const file = join(dir, name);
    const db = new DatabaseSync(file);
    db.exec(setup);
    return db;
  };
  const fresh = open('fresh.sqlite', '');
  createTaskStore(fresh, { members: [ana], now: () => at, publish() {} });
  fresh.exec('PRAGMA user_version = 0');
  createTaskStore(fresh, { members: [ana], now: () => at, publish() {} });
  assert.equal(fresh.prepare('PRAGMA user_version').get().user_version, 2, 'columns present but version lost: healed to 2');
  fresh.exec('PRAGMA user_version = 7');
  createTaskStore(fresh, { members: [ana], now: () => at, publish() {} });
  assert.equal(fresh.prepare('PRAGMA user_version').get().user_version, 7, 'a newer version is kept');
  fresh.close();
  const broken = open('broken.sqlite', `CREATE TABLE tasks (id INTEGER PRIMARY KEY, title TEXT NOT NULL, owner TEXT NOT NULL, due TEXT,
    state TEXT NOT NULL CHECK (state IN ('pending', 'in_progress', 'done'))) STRICT;
    INSERT INTO tasks (title, owner, state) VALUES ('Keep', '', 'pending');
    CREATE TABLE comments (clash INTEGER);`);
  assert.throws(() => createTaskStore(broken, { members: [ana], now: () => at, publish() {} }));
  assert.deepEqual(broken.prepare('SELECT name FROM pragma_table_info(?)').all('tasks').map(row => row.name), ['id', 'title', 'owner', 'due', 'state']);
  assert.equal(broken.prepare('PRAGMA user_version').get().user_version, 0);
  assert.equal(broken.prepare('SELECT title FROM tasks').get().title, 'Keep');
  broken.close();
});

test('legacy databases at user_version 0, 1 and 2 upgrade on both backends without data loss', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'lol-do-migrate-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const v0 = `CREATE TABLE tasks (id INTEGER PRIMARY KEY, title TEXT NOT NULL, owner TEXT NOT NULL, due TEXT,
    state TEXT NOT NULL CHECK (state IN ('pending', 'in_progress', 'done'))) STRICT;
    INSERT INTO tasks (title, owner, due, state) VALUES ('Old A', 'Coach', '2026-05-01', 'in_progress'), ('Old B', '', NULL, 'in_progress');`;
  const v1 = `${v0}
    ALTER TABLE tasks ADD COLUMN description TEXT NOT NULL DEFAULT '';
    ALTER TABLE tasks ADD COLUMN priority TEXT NOT NULL DEFAULT 'medium' CHECK (priority IN ('urgent', 'high', 'medium', 'low'));
    ALTER TABLE tasks ADD COLUMN labels TEXT NOT NULL DEFAULT '[]';
    ALTER TABLE tasks ADD COLUMN position INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE tasks ADD COLUMN archived INTEGER NOT NULL DEFAULT 0 CHECK (archived IN (0, 1));
    UPDATE tasks SET position = id - 1;
    CREATE TABLE task_assignees (task_id INTEGER NOT NULL REFERENCES tasks (id) ON DELETE CASCADE, email TEXT NOT NULL, PRIMARY KEY (task_id, email)) STRICT;
    CREATE TABLE checklist_items (id INTEGER PRIMARY KEY, task_id INTEGER NOT NULL REFERENCES tasks (id) ON DELETE CASCADE, text TEXT NOT NULL, done INTEGER NOT NULL DEFAULT 0 CHECK (done IN (0, 1))) STRICT;
    CREATE TABLE task_links (id INTEGER PRIMARY KEY, task_id INTEGER NOT NULL REFERENCES tasks (id) ON DELETE CASCADE, title TEXT NOT NULL, url TEXT NOT NULL) STRICT;
    CREATE TABLE comments (id INTEGER PRIMARY KEY, task_id INTEGER NOT NULL REFERENCES tasks (id) ON DELETE CASCADE, author TEXT NOT NULL, body TEXT NOT NULL, created_at TEXT NOT NULL) STRICT;
    CREATE TABLE task_events (id INTEGER PRIMARY KEY, task_id INTEGER NOT NULL REFERENCES tasks (id) ON DELETE CASCADE, actor TEXT NOT NULL, action TEXT NOT NULL, detail TEXT NOT NULL, created_at TEXT NOT NULL) STRICT;
    INSERT INTO checklist_items (task_id, text) VALUES (1, 'kept item');`;
  const v2 = `${v1} ALTER TABLE tasks ADD COLUMN due_time TEXT; UPDATE tasks SET due_time = '09:30' WHERE id = 1;`;
  for (const [version, schema] of [[0, v0], [1, v1], [2, v2]]) {
    for (const backend of ['node', 'durable-object']) {
      const file = join(dir, `${backend}-${version}.sqlite`);
      const legacy = new DatabaseSync(file);
      legacy.exec(`${schema} PRAGMA user_version = ${version};`);
      legacy.close();
      const { storage, db } = backend === 'node' ? { db: new DatabaseSync(file) } : openDo(file);
      const store = createTaskStore(db, { members: [ana], now: () => at, publish() {} });
      const label = `${backend} v${version}`;
      assert.deepEqual(store.list().map(task => [task.id, task.title, task.state, task.due, task.dueTime ?? null]),
        [[1, 'Old A', 'in_progress', '2026-05-01', version === 2 ? '09:30' : null], [2, 'Old B', 'in_progress', null, null]], label);
      assert.equal(store.detail(1).task.checklist.length, version === 0 ? 0 : 1, label);
      // The upgraded schema accepts new-format writes, and a second start changes nothing.
      store.update(1, { title: 'Old A', due: '2026-05-01', dueTime: '10:00' }, ana);
      createTaskStore(db, { members: [ana], now: () => at, publish() {} });
      assert.equal(store.list()[0].dueTime, '10:00', label);
      // Node keeps writing user_version so an older build can still open an upgraded file.
      if (backend === 'node') assert.equal(db.prepare('PRAGMA user_version').get().user_version, 2, label);
      (storage?.raw ?? db).close();
    }
  }
});
