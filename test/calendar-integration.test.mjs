import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createApp } from '../src/app.mjs';
import { describeChange } from '../public/live.js';

test('app serves calendar modules and styles with the panel asset protections', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'nx5-calendar-'));
  const app = createApp({ filename: join(dir, 'tasks.sqlite'), vapidFile: join(dir, 'vapid.json'),
    clientId: 'test.apps.googleusercontent.com', client: { verifyIdToken() { assert.fail('Unexpected Google verification'); } }, invitedEmails: ['member@gmail.com'] });
  app.listen(0, '127.0.0.1');
  await once(app, 'listening');
  t.after(async () => {
    await new Promise(resolve => app.close(resolve));
    await rm(dir, { recursive: true, force: true });
  });
  const get = path => fetch(`http://127.0.0.1:${app.address().port}/${path}`);
  const page = await get('');
  const html = await page.text();
  for (const file of ['calendar.js', 'calendar-dates.js', 'calendar.css']) {
    const response = await get(file);
    assert.equal(response.status, 200, file);
    assert.equal(response.headers.get('content-type'), `text/${file.endsWith('.js') ? 'javascript' : 'css'}; charset=utf-8`);
    for (const header of ['cache-control', 'content-security-policy', 'x-content-type-options']) {
      assert.equal(response.headers.get(header), page.headers.get(header));
    }
  }
  assert.ok(html.includes('<link rel="stylesheet" href="/calendar.css">'));
  assert.ok((await (await get('board.js')).text()).includes("import { createCalendar } from './calendar.js'"));
  assert.equal((await get('api/calendar')).status, 401);
});

test('calendar changes name the actor without inventing a task title', () => {
  const actor = 'member@gmail.com';
  assert.equal(describeChange({ actor, scope: 'calendar', action: 'calendar_changed' }, [{ email: actor, name: 'Leo' }]),
    'Leo actualizó el calendario');
});
