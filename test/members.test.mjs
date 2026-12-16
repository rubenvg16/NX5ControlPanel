import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createApp } from '../src/app.mjs';

const names = { alpha: 'Alpha Coach', beta: undefined };

test('invited members are listed with the names Google reports after they sign in', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'lol-members-'));
  const options = {
    filename: join(dir, 'team.sqlite'), clientId: 'synthetic.apps.googleusercontent.com',
    invitedEmails: ['Alpha@gmail.com', 'beta@gmail.com', 'gamma@gmail.com'],
    client: { async verifyIdToken({ idToken }) {
      return { getPayload: () => ({ email: `${idToken}@gmail.com`, email_verified: true, name: names[idToken] }) };
    } },
  };
  let app, base;
  const stop = () => app?.listening ? new Promise((resolve, reject) => app.close(error => error ? reject(error) : resolve())) : Promise.resolve();
  const start = async () => {
    app = createApp(options);
    await once(app.listen(0, '127.0.0.1'), 'listening');
    base = `http://127.0.0.1:${app.address().port}/api/members`;
  };
  t.after(async () => { await stop(); await rm(dir, { recursive: true, force: true }); });
  const get = async user => {
    const response = await fetch(base, { headers: { Authorization: `Bearer ${user}` } });
    return [response.status, await response.json()];
  };
  await start();
  assert.deepEqual(await get('outsider'), [401, { error: 'Sign-in required' }]);
  assert.deepEqual(await get('beta'), [200, { me: 'beta@gmail.com', members: [
    { email: 'alpha@gmail.com', name: null },
    { email: 'beta@gmail.com', name: null },
    { email: 'gamma@gmail.com', name: null },
  ] }]);
  assert.deepEqual(await get('alpha'), [200, { me: 'alpha@gmail.com', members: [
    { email: 'alpha@gmail.com', name: 'Alpha Coach' },
    { email: 'beta@gmail.com', name: null },
    { email: 'gamma@gmail.com', name: null },
  ] }]);
  const post = await fetch(base, { method: 'POST', headers: { Authorization: 'Bearer alpha', 'Content-Type': 'application/json' }, body: '{}' });
  assert.equal(post.status, 405);
  assert.equal(post.headers.get('allow'), 'GET');
  await stop();
  await start();
  assert.deepEqual((await get('beta'))[1].members[0], { email: 'alpha@gmail.com', name: 'Alpha Coach' });
});
