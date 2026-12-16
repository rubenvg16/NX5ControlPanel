import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';
import { loadVapidKeys } from '../src/notifications.mjs';

// src/start.mjs passes a file URL (new URL('vapid.json', dataDir)), not a string path.
test('VAPID keys load from a file URL in a folder that does not exist yet, and are reused', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'lol-vapid-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const url = pathToFileURL(join(dir, 'data', 'vapid.json'));
  const first = loadVapidKeys(url);
  assert.deepEqual(JSON.parse(readFileSync(url, 'utf8')), first);
  assert.deepEqual(loadVapidKeys(url), first);
});
