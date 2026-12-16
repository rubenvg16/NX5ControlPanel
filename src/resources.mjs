import { columnsOf } from './db.mjs';
const categories = new Set(['drive', 'contact', 'social']);
const fields = new Set(['name', 'category', 'description', 'url']);
const credentialKeys = new Set(['accesstoken', 'refreshtoken', 'idtoken', 'token', 'apikey', 'clientsecret', 'password', 'signature', 'xamzsignature', 'xgoogsignature']);
const hasCredential = params => [...params.keys()].some(key => credentialKeys.has(key.toLowerCase().replace(/[^a-z0-9]/g, '')));

function validate(input, known) {
  if (Object.keys(input).some(key => !fields.has(key))) return null;
  const { category } = input;
  const name = typeof input.name === 'string' ? input.name.trim() : '';
  const description = typeof input.description === 'string' ? input.description.trim() : '';
  if (typeof category !== 'string' || (!categories.has(category) && !known.get(category))) return null;
  if (!name || name.length > 100 || !description || description.length > 500) return null;
  const url = input.url ?? null;
  if (url === null) return category === 'contact' ? { name, category, description, url } : null;
  const href = safeHttpsUrl(url);
  return href ? { name, category, description, url: href } : null;
}

/** Returns the normalized HTTPS link, or null when it is unsafe to share (credentials, tokens or another scheme). */
export function safeHttpsUrl(url) {
  if (typeof url !== 'string' || url.length > 2048 || !/^https:\/\//i.test(url)) return null;
  try {
    const parsed = new URL(url);
    if (parsed.username || parsed.password || hasCredential(parsed.searchParams) || hasCredential(new URLSearchParams(parsed.hash.slice(1)))) return null;
    return parsed.href;
  } catch {
    return null;
  }
}

export function createResources(db, { publish = () => {}, now = () => new Date().toISOString() } = {}) {
  db.exec(`CREATE TABLE IF NOT EXISTS resources (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    category TEXT NOT NULL CHECK (category IN ('drive', 'contact', 'social')),
    description TEXT NOT NULL,
    url TEXT
  ) STRICT;
  CREATE TABLE IF NOT EXISTS directory_categories (
    name TEXT PRIMARY KEY, normalized TEXT NOT NULL UNIQUE
  ) STRICT;
  CREATE TABLE IF NOT EXISTS resource_favorites (
    email TEXT NOT NULL, resource_id INTEGER NOT NULL REFERENCES resources(id),
    PRIMARY KEY (email, resource_id)
  ) STRICT;`);

  // The original category CHECK cannot accept new names. Keep it intact and
  // overlay custom names on a valid link category, without rebuilding old rows.
  const columns = columnsOf(db, 'resources');
  if (!columns.has('custom_category')) db.exec('ALTER TABLE resources ADD COLUMN custom_category TEXT REFERENCES directory_categories(name)');
  if (!columns.has('archived')) db.exec('ALTER TABLE resources ADD COLUMN archived INTEGER NOT NULL DEFAULT 0 CHECK (archived IN (0, 1))');

  const projection = 'id, name, COALESCE(custom_category, category) AS category, description, url';
  const list = db.prepare(`SELECT ${projection} FROM resources WHERE archived = 0 ORDER BY id`);
  const all = db.prepare(`SELECT ${projection}, archived FROM resources ORDER BY id`);
  const current = db.prepare(`SELECT ${projection}, archived FROM resources WHERE id = ?`);
  const add = db.prepare(`INSERT INTO resources (name, category, custom_category, description, url) VALUES (?, ?, ?, ?, ?) RETURNING ${projection}`);
  const edit = db.prepare(`UPDATE resources SET name = ?, category = ?, custom_category = ?, description = ?, url = ? WHERE id = ? RETURNING ${projection}`);
  const archive = db.prepare('UPDATE resources SET archived = ? WHERE id = ?');
  const custom = db.prepare('SELECT name FROM directory_categories ORDER BY rowid');
  const known = db.prepare('SELECT 1 FROM directory_categories WHERE name = ?');
  const addCategory = db.prepare('INSERT INTO directory_categories VALUES (?, ?) ON CONFLICT DO NOTHING');
  const favorites = db.prepare('SELECT resource_id FROM resource_favorites WHERE email = ? ORDER BY resource_id');
  const mark = db.prepare('INSERT INTO resource_favorites VALUES (?, ?) ON CONFLICT DO NOTHING');
  const unmark = db.prepare('DELETE FROM resource_favorites WHERE email = ? AND resource_id = ?');

  function announce(actor, action, { id = null, name, category }) {
    publish({ scope: 'resources', taskId: null, resourceId: id, action, actor, title: name, detail: { category }, state: null, assignees: [], addedAssignees: [], at: now() });
  }

  return async function handle(request, response, id, { send, readJson, deny, actor, operation }) {
    const method = request.method;
    if (operation === 'directory') {
      if (method !== 'GET') return deny('GET');
      return send(response, 200, {
        resources: all.all().map(row => ({ ...row, archived: Boolean(row.archived) })),
        categories: custom.all().map(row => row.name),
        favorites: favorites.all(actor).map(row => row.resource_id),
      });
    }
    if (operation === 'directory/categories') {
      if (method !== 'POST') return deny('POST');
      const input = await readJson(request);
      const name = typeof input.name === 'string' ? input.name.trim().normalize() : '';
      const normalized = name.toLowerCase();
      if (Object.keys(input).length !== 1 || !name || name.length > 100 || name.includes('\0') ||
          categories.has(normalized) || !addCategory.run(name, normalized).changes) {
        return send(response, 400, { error: 'Invalid category' });
      }
      announce(actor, 'resource_category_added', { name, category: name });
      return send(response, 201, { category: name });
    }
    if (operation === 'favorite' || operation === 'archive') {
      if (method !== 'PUT') return deny('PUT');
      const input = await readJson(request);
      const field = operation === 'favorite' ? 'favorite' : 'archived';
      if (Object.keys(input).length !== 1 || typeof input[field] !== 'boolean') {
        return send(response, 400, { error: `Invalid ${field}` });
      }
      const resource = current.get(Number(id));
      if (!resource) return send(response, 404, { error: 'Resource not found' });
      if (operation === 'favorite') {
        (input.favorite ? mark : unmark).run(actor, resource.id);
      } else if (Boolean(resource.archived) !== input.archived) {
        archive.run(Number(input.archived), resource.id);
        announce(actor, input.archived ? 'resource_archived' : 'resource_restored', resource);
      }
      return send(response, 200, { [field]: input[field] });
    }
    if (method === 'GET' && !id) return send(response, 200, { resources: list.all() });
    if ((method === 'POST' && !id) || (method === 'PUT' && id)) {
      const data = validate(await readJson(request), known);
      if (!data) return send(response, 400, { error: 'Invalid resource' });
      const builtin = categories.has(data.category);
      const args = [data.name, builtin ? data.category : 'drive', builtin ? null : data.category, data.description, data.url];
      const before = id ? current.get(Number(id)) : null;
      const unchanged = before && Object.keys(data).every(key => before[key] === data[key]);
      const resource = unchanged ? { id: Number(id), ...data } : id ? edit.get(...args, Number(id)) : add.get(...args);
      if (!resource) return send(response, 404, { error: 'Resource not found' });
      if (!unchanged) announce(actor, id ? 'resource_edited' : 'resource_added', resource);
      return send(response, id ? 200 : 201, { resource });
    }
    return deny(id ? 'PUT' : 'GET, POST');
  };
}
