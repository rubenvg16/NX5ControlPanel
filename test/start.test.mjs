import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

function start(t, port) {
  const dir = mkdtempSync(join(tmpdir(), 'panel-start-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, 'src'));
  copyFileSync(new URL('../src/start.mjs', import.meta.url), join(dir, 'src', 'start.mjs'));
  symlinkSync(fileURLToPath(new URL('../node_modules', import.meta.url)), join(dir, 'node_modules'), 'junction');
  // Substitute the server at the entry point so the default port need not be free.
  writeFileSync(join(dir, 'src', 'app.mjs'), `export function createApp() {
    return { listen(port, host, ready) { console.log(host + ':' + port); ready(); } };
  }`);
  const env = { ...process.env, GOOGLE_CLIENT_ID: 'test-client', INVITED_EMAILS: 'test@example.com' };
  delete env.PORT;
  if (port !== undefined) env.PORT = port;
  const result = spawnSync(process.execPath, ['src/start.mjs'], { cwd: dir, env, encoding: 'utf8', timeout: 5000 });
  assert.ifError(result.error);
  return result;
}

test('starts on the configured loopback port', t => {
  const { status, stdout, stderr } = start(t, '3001');
  assert.equal(status, 0);
  assert.equal(stdout, '127.0.0.1:3001\nBoard: http://localhost:3001\n');
  assert.equal(stderr, '');
});

test('keeps localhost:3000 as the default', t => {
  const { status, stdout, stderr } = start(t);
  assert.equal(status, 0);
  assert.equal(stdout, '127.0.0.1:3000\nBoard: http://localhost:3000\n');
  assert.equal(stderr, '');
});

test('rejects an invalid port before starting', t => {
  const { status, stdout, stderr } = start(t, 'invalid');
  assert.equal(status, 1);
  assert.equal(stdout, '');
  assert.equal(stderr, 'PORT must be an integer from 1 to 65535.\n');
});
