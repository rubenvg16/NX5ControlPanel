import { columnsOf, enforceForeignKeys, recordSchemaVersion, transaction } from './db.mjs';
import { safeHttpsUrl } from './resources.mjs';

export const states = new Set(['pending', 'in_progress', 'done']);
export const priorities = new Set(['urgent', 'high', 'medium', 'low']);
const taskFields = ['title', 'description', 'priority', 'labels', 'assignees', 'due', 'dueTime'];
const limits = { title: 90, description: 2000, labels: 8, label: 24, checklist: 50, item: 200, links: 20, linkTitle: 100, comment: 2000 };

export class StoreError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function validDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const timestamp = Date.parse(`${value}T00:00:00Z`);
  return Number.isFinite(timestamp) && new Date(timestamp).toISOString().slice(0, 10) === value;
}

const text = (value, max, { optional = false } = {}) => {
  if (value === undefined && optional) return '';
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return (trimmed || optional) && trimmed.length <= max ? trimmed : null;
};

/**
 * Adds task details to the original board schema; existing tasks and resources are kept.
 * The schema level is read from the columns (PRAGMA user_version is not available on
 * Durable Objects): `description` marks version 1 and `due_time` version 2.
 */
function migrate(db) {
  enforceForeignKeys(db);
  db.exec(`CREATE TABLE IF NOT EXISTS tasks (
    id INTEGER PRIMARY KEY,
    title TEXT NOT NULL,
    owner TEXT NOT NULL,
    due TEXT,
    state TEXT NOT NULL CHECK (state IN ('pending', 'in_progress', 'done'))
  ) STRICT;`);
  const columns = columnsOf(db, 'tasks');
  if (columns.has('due_time')) return recordSchemaVersion(db, 2);
  transaction(db, () => {
    if (!columns.has('description')) db.exec(`
      ALTER TABLE tasks ADD COLUMN description TEXT NOT NULL DEFAULT '';
      ALTER TABLE tasks ADD COLUMN priority TEXT NOT NULL DEFAULT 'medium' CHECK (priority IN ('urgent', 'high', 'medium', 'low'));
      ALTER TABLE tasks ADD COLUMN labels TEXT NOT NULL DEFAULT '[]';
      ALTER TABLE tasks ADD COLUMN position INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE tasks ADD COLUMN archived INTEGER NOT NULL DEFAULT 0 CHECK (archived IN (0, 1));
      UPDATE tasks SET position = (SELECT COUNT(*) FROM tasks AS earlier WHERE earlier.state = tasks.state AND earlier.id < tasks.id);
      CREATE TABLE task_assignees (
        task_id INTEGER NOT NULL REFERENCES tasks (id) ON DELETE CASCADE,
        email TEXT NOT NULL,
        PRIMARY KEY (task_id, email)
      ) STRICT;
      CREATE TABLE checklist_items (
        id INTEGER PRIMARY KEY,
        task_id INTEGER NOT NULL REFERENCES tasks (id) ON DELETE CASCADE,
        text TEXT NOT NULL,
        done INTEGER NOT NULL DEFAULT 0 CHECK (done IN (0, 1))
      ) STRICT;
      CREATE TABLE task_links (
        id INTEGER PRIMARY KEY,
        task_id INTEGER NOT NULL REFERENCES tasks (id) ON DELETE CASCADE,
        title TEXT NOT NULL,
        url TEXT NOT NULL
      ) STRICT;
      CREATE TABLE comments (
        id INTEGER PRIMARY KEY,
        task_id INTEGER NOT NULL REFERENCES tasks (id) ON DELETE CASCADE,
        author TEXT NOT NULL,
        body TEXT NOT NULL,
        created_at TEXT NOT NULL
      ) STRICT;
      CREATE TABLE task_events (
        id INTEGER PRIMARY KEY,
        task_id INTEGER NOT NULL REFERENCES tasks (id) ON DELETE CASCADE,
        actor TEXT NOT NULL,
        action TEXT NOT NULL,
        detail TEXT NOT NULL,
        created_at TEXT NOT NULL
      ) STRICT;
    `);
    db.exec('ALTER TABLE tasks ADD COLUMN due_time TEXT');
  });
  recordSchemaVersion(db, 2);
}

export function createTaskStore(db, { members = [], now = () => new Date().toISOString(), publish = () => {} } = {}) {
  migrate(db);
  const invited = new Set(members.map(email => String(email).trim().toLowerCase()).filter(Boolean));
  const q = sql => db.prepare(sql);
  const sql = {
    tasks: q('SELECT * FROM tasks ORDER BY position, id'),
    task: q('SELECT * FROM tasks WHERE id = ?'),
    assignees: q('SELECT task_id, email FROM task_assignees ORDER BY email'),
    checklist: q('SELECT id, task_id, text, done FROM checklist_items ORDER BY id'),
    links: q('SELECT id, task_id, title, url FROM task_links ORDER BY id'),
    commentCounts: q('SELECT task_id, COUNT(*) AS count FROM comments GROUP BY task_id'),
    insert: q("INSERT INTO tasks (title, owner, description, priority, labels, due, due_time, state, position) VALUES (?, '', ?, ?, ?, ?, ?, 'pending', (SELECT COALESCE(MAX(position) + 1, 0) FROM tasks WHERE state = 'pending' AND archived = 0)) RETURNING id"),
    update: q('UPDATE tasks SET title = ?, description = ?, priority = ?, labels = ?, due = ?, due_time = ? WHERE id = ?'),
    clearAssignees: q('DELETE FROM task_assignees WHERE task_id = ?'),
    addAssignee: q('INSERT INTO task_assignees (task_id, email) VALUES (?, ?)'),
    column: q('SELECT id FROM tasks WHERE state = ? AND archived = 0 AND id != ? ORDER BY position, id'),
    place: q('UPDATE tasks SET state = ?, position = ? WHERE id = ?'),
    archive: q('UPDATE tasks SET archived = ? WHERE id = ?'),
    remove: q('DELETE FROM tasks WHERE id = ?'),
    item: q('SELECT * FROM checklist_items WHERE id = ? AND task_id = ?'),
    itemCount: q('SELECT COUNT(*) AS count FROM checklist_items WHERE task_id = ?'),
    addItem: q('INSERT INTO checklist_items (task_id, text) VALUES (?, ?)'),
    editItem: q('UPDATE checklist_items SET text = ?, done = ? WHERE id = ?'),
    removeItem: q('DELETE FROM checklist_items WHERE id = ?'),
    link: q('SELECT * FROM task_links WHERE id = ? AND task_id = ?'),
    linkCount: q('SELECT COUNT(*) AS count FROM task_links WHERE task_id = ?'),
    addLink: q('INSERT INTO task_links (task_id, title, url) VALUES (?, ?, ?)'),
    removeLink: q('DELETE FROM task_links WHERE id = ?'),
    comments: q('SELECT id, author, body, created_at FROM comments WHERE task_id = ? ORDER BY id'),
    comment: q('SELECT * FROM comments WHERE id = ? AND task_id = ?'),
    addComment: q('INSERT INTO comments (task_id, author, body, created_at) VALUES (?, ?, ?, ?)'),
    removeComment: q('DELETE FROM comments WHERE id = ?'),
    events: q('SELECT id, actor, action, detail, created_at FROM task_events WHERE task_id = ? ORDER BY id'),
    addEvent: q('INSERT INTO task_events (task_id, actor, action, detail, created_at) VALUES (?, ?, ?, ?, ?)'),
  };

  // Events are queued while a transaction runs and published only after it commits.
  let queued = [];

  function atomically(work) {
    queued = [];
    let result;
    try {
      result = transaction(db, work);
    } catch (error) {
      queued = [];
      throw error;
    }
    const events = queued;
    queued = [];
    for (const event of events) publish(event);
    return result;
  }

  /** Stores the history row and queues the matching change event with the task as it is now. */
  function record(taskId, actor, action, detail = {}, at = now(), { addedAssignees = [], snapshot } = {}) {
    sql.addEvent.run(taskId, actor, action, JSON.stringify(detail), at);
    announce(taskId, actor, action, detail, at, { addedAssignees, snapshot });
  }

  function announce(taskId, actor, action, detail, at, { addedAssignees = [], snapshot } = {}) {
    const task = snapshot ?? get(taskId);
    queued.push({ scope: 'tasks', taskId, resourceId: null, action, actor, title: task.title, detail, state: task.state, assignees: task.assignees, addedAssignees, at });
  }
  const group = rows => {
    const map = new Map();
    for (const row of rows) map.set(row.task_id, [...(map.get(row.task_id) ?? []), row]);
    return map;
  };

  function hydrate(rows) {
    const assignees = group(sql.assignees.all());
    const checklist = group(sql.checklist.all());
    const links = group(sql.links.all());
    const comments = new Map(sql.commentCounts.all().map(row => [row.task_id, row.count]));
    return rows.map(row => ({
      id: row.id,
      title: row.title,
      description: row.description,
      priority: row.priority,
      labels: JSON.parse(row.labels),
      assignees: (assignees.get(row.id) ?? []).map(entry => entry.email),
      due: row.due,
      ...(row.due_time !== null && { dueTime: row.due_time }),
      state: row.state,
      position: row.position,
      archived: row.archived === 1,
      legacyOwner: row.owner || null,
      checklist: (checklist.get(row.id) ?? []).map(item => ({ id: item.id, text: item.text, done: item.done === 1 })),
      links: (links.get(row.id) ?? []).map(link => ({ id: link.id, title: link.title, url: link.url })),
      commentCount: comments.get(row.id) ?? 0,
    }));
  }

  function existing(id) {
    const row = sql.task.get(id);
    if (!row) throw new StoreError(404, 'Task not found');
    return row;
  }

  const get = id => hydrate([existing(id)])[0];

  function detail(id) {
    const task = get(id);
    return {
      task,
      comments: sql.comments.all(id).map(row => ({ id: row.id, author: row.author, body: row.body, createdAt: row.created_at })),
      history: sql.events.all(id).map(row => ({ id: row.id, actor: row.actor, action: row.action, detail: JSON.parse(row.detail), createdAt: row.created_at })),
    };
  }

  function readTask(input) {
    const invalid = () => new StoreError(400, 'Invalid task');
    if (Object.keys(input).some(key => !taskFields.includes(key))) throw invalid();
    const title = text(input.title, limits.title);
    const description = text(input.description, limits.description, { optional: true });
    const priority = input.priority ?? 'medium';
    const labels = input.labels ?? [];
    const assignees = input.assignees ?? [];
    const due = input.due ?? null;
    const dueTime = input.dueTime ?? undefined;
    if (dueTime !== undefined && (!due || typeof dueTime !== 'string' || !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(dueTime))) throw invalid();
    if (title === null || description === null || !priorities.has(priority) || (due !== null && !validDate(due))) throw invalid();
    if (!Array.isArray(labels) || labels.length > limits.labels || !Array.isArray(assignees) || assignees.length > 50) throw invalid();
    const cleanLabels = [];
    for (const label of labels) {
      const value = text(label, limits.label);
      if (value === null) throw invalid();
      if (!cleanLabels.some(kept => kept.toLocaleLowerCase('es') === value.toLocaleLowerCase('es'))) cleanLabels.push(value);
    }
    const cleanAssignees = new Set();
    for (const email of assignees) {
      const value = typeof email === 'string' ? email.trim().toLowerCase() : '';
      if (!invited.has(value)) throw invalid();
      cleanAssignees.add(value);
    }
    return { title, description, priority, labels: cleanLabels, assignees: [...cleanAssignees].sort(), due, dueTime };
  }

  function assign(id, assignees) {
    sql.clearAssignees.run(id);
    for (const email of assignees) sql.addAssignee.run(id, email);
  }

  function place(id, state, index) {
    const order = sql.column.all(state, id).map(row => row.id);
    order.splice(index === undefined ? order.length : Math.min(index, order.length), 0, id);
    order.forEach((taskId, position) => sql.place.run(state, position, taskId));
  }

  return {
    list: () => hydrate(sql.tasks.all()),
    detail,

    create(input, actor) {
      const data = readTask(input);
      return atomically(() => {
        const { id } = sql.insert.get(data.title, data.description, data.priority, JSON.stringify(data.labels), data.due, data.dueTime ?? null);
        assign(id, data.assignees);
        record(id, actor, 'created', { title: data.title }, now(), { addedAssignees: data.assignees });
        return get(id);
      });
    },

    update(id, input, actor) {
      const data = readTask(input);
      return atomically(() => {
        const before = get(id);
        // Older clients replace the dated task without knowing its time.
        if (data.due && input.dueTime === undefined) data.dueTime = before.dueTime;
        const fields = taskFields.filter(field => JSON.stringify(before[field]) !== JSON.stringify(data[field]));
        if (!fields.length) return before;
        sql.update.run(data.title, data.description, data.priority, JSON.stringify(data.labels), data.due, data.dueTime ?? null, id);
        assign(id, data.assignees);
        record(id, actor, 'edited', { fields }, now(), { addedAssignees: data.assignees.filter(email => !before.assignees.includes(email)) });
        return get(id);
      });
    },

    /** Accepts { state, index? } to move or reorder, or { archived } to archive and restore. */
    patch(id, input, actor) {
      const keys = Object.keys(input).sort().join();
      const moving = (keys === 'state' || keys === 'index,state') && states.has(input.state) &&
        (input.index === undefined || (Number.isInteger(input.index) && input.index >= 0));
      const archiving = keys === 'archived' && typeof input.archived === 'boolean';
      if (!moving && !archiving) throw new StoreError(400, 'Invalid move');
      return atomically(() => {
        const task = existing(id);
        if (archiving) {
          if ((task.archived === 1) === input.archived) return get(id);
          sql.archive.run(input.archived ? 1 : 0, id);
          if (!input.archived) place(id, task.state);
          record(id, actor, input.archived ? 'archived' : 'restored');
          return get(id);
        }
        if (task.archived === 1) throw new StoreError(409, 'Restore the task before moving it');
        if (input.state === task.state && input.index === undefined) return get(id);
        place(id, input.state, input.index);
        if (input.state !== task.state) record(id, actor, 'moved', { from: task.state, to: input.state });
        else if (sql.task.get(id).position !== task.position) announce(id, actor, 'reordered', { state: input.state }, now());
        return get(id);
      });
    },

    remove(id, actor) {
      return atomically(() => {
        if (existing(id).archived !== 1) throw new StoreError(409, 'Archive the task before deleting it');
        const snapshot = get(id);
        sql.remove.run(id);
        announce(id, actor, 'deleted', {}, now(), { snapshot });
        return { deleted: id };
      });
    },

    addChecklistItem(id, input, actor) {
      const value = Object.keys(input).join() === 'text' ? text(input.text, limits.item) : null;
      return atomically(() => {
        existing(id);
        if (value === null) throw new StoreError(400, 'Invalid checklist item');
        if (sql.itemCount.get(id).count >= limits.checklist) throw new StoreError(409, 'Checklist is full');
        sql.addItem.run(id, value);
        record(id, actor, 'checklist_added', { text: value });
        return detail(id);
      });
    },

    editChecklistItem(id, itemId, input, actor) {
      const keys = Object.keys(input);
      const valid = keys.length > 0 && keys.every(key => key === 'text' || key === 'done') &&
        (input.done === undefined || typeof input.done === 'boolean') && (input.text === undefined || text(input.text, limits.item) !== null);
      return atomically(() => {
        existing(id);
        const item = sql.item.get(itemId, id);
        if (!item) throw new StoreError(404, 'Checklist item not found');
        if (!valid) throw new StoreError(400, 'Invalid checklist item');
        const nextText = input.text === undefined ? item.text : text(input.text, limits.item);
        const nextDone = input.done === undefined ? item.done === 1 : input.done;
        sql.editItem.run(nextText, nextDone ? 1 : 0, itemId);
        if (nextText !== item.text) record(id, actor, 'checklist_edited', { text: nextText });
        if (nextDone !== (item.done === 1)) record(id, actor, nextDone ? 'checklist_done' : 'checklist_undone', { text: nextText });
        return detail(id);
      });
    },

    removeChecklistItem(id, itemId, actor) {
      return atomically(() => {
        existing(id);
        const item = sql.item.get(itemId, id);
        if (!item) throw new StoreError(404, 'Checklist item not found');
        sql.removeItem.run(itemId);
        record(id, actor, 'checklist_removed', { text: item.text });
        return detail(id);
      });
    },

    addLink(id, input, actor) {
      const keys = Object.keys(input).sort().join();
      const title = keys === 'title,url' ? text(input.title, limits.linkTitle) : null;
      const url = keys === 'title,url' ? safeHttpsUrl(input.url) : null;
      return atomically(() => {
        existing(id);
        if (title === null || url === null) throw new StoreError(400, 'Invalid link');
        if (sql.linkCount.get(id).count >= limits.links) throw new StoreError(409, 'Too many links');
        sql.addLink.run(id, title, url);
        record(id, actor, 'link_added', { title });
        return detail(id);
      });
    },

    removeLink(id, linkId, actor) {
      return atomically(() => {
        existing(id);
        const link = sql.link.get(linkId, id);
        if (!link) throw new StoreError(404, 'Link not found');
        sql.removeLink.run(linkId);
        record(id, actor, 'link_removed', { title: link.title });
        return detail(id);
      });
    },

    addComment(id, input, actor) {
      const body = Object.keys(input).join() === 'body' ? text(input.body, limits.comment) : null;
      return atomically(() => {
        existing(id);
        if (body === null) throw new StoreError(400, 'Invalid comment');
        const at = now();
        sql.addComment.run(id, actor, body, at);
        record(id, actor, 'commented', {}, at);
        return detail(id);
      });
    },

    removeComment(id, commentId, actor) {
      return atomically(() => {
        existing(id);
        const comment = sql.comment.get(commentId, id);
        if (!comment) throw new StoreError(404, 'Comment not found');
        if (comment.author !== actor) throw new StoreError(403, 'Only the author can delete this comment');
        sql.removeComment.run(commentId);
        record(id, actor, 'comment_deleted');
        return detail(id);
      });
    },
  };
}
