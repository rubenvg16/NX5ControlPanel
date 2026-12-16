import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import test from 'node:test';

function start({ stored = null, dark = false, readError = false, writeError = false } = {}) {
  const root = { dataset: {}, style: {} };
  const attributes = new Map();
  const buttonEvents = new Map();
  const documentEvents = new Map();
  const writes = [];
  const meta = { content: '' };
  const button = { setAttribute: (key, value) => attributes.set(key, value), addEventListener: (event, callback) => buttonEvents.set(event, callback) };
  let mediaChange;
  let ready = false;
  const document = {
    documentElement: root,
    readyState: 'loading',
    querySelector: selector => selector === 'meta[name="theme-color"]' ? meta : null,
    getElementById: id => ready && id === 'theme-toggle' ? button : null,
    addEventListener: (event, callback) => documentEvents.set(event, callback),
  };
  const localStorage = {
    getItem(key) { assert.equal(key, 'nx5-theme'); if (readError) throw new Error('Unavailable'); return stored; },
    setItem(key, value) { if (writeError) throw new Error('Unavailable'); writes.push([key, value]); },
  };
  const window = { localStorage, matchMedia(query) {
    assert.equal(query, '(prefers-color-scheme: dark)');
    return { matches: dark, addEventListener(event, callback) { assert.equal(event, 'change'); mediaChange = callback; } };
  } };
  vm.runInNewContext(readFileSync(new URL('../public/theme.js', import.meta.url), 'utf8'), { window, document });
  return { root, attributes, writes, meta,
    ready() { ready = true; document.readyState = 'interactive'; documentEvents.get('DOMContentLoaded')?.(); },
    click() { buttonEvents.get('click')(); },
    system(value) { mediaChange?.({ matches: value }); },
  };
}

test('defaults to dark before DOM ready even when the system prefers light, and synchronizes native colors and toggle state', () => {
  const app = start({ dark: false });
  assert.equal(app.root.dataset.theme, 'dark');
  assert.equal(app.root.style.colorScheme, 'dark');
  assert.equal(app.meta.content, '#2f2336');
  assert.equal(app.attributes.size, 0);
  app.ready();
  assert.equal(app.attributes.get('aria-pressed'), 'true');
  assert.equal(app.attributes.get('aria-label'), 'Modo oscuro');
  assert.deepEqual(app.writes, []);
});

test('restores either explicit theme instead of the system preference', () => {
  for (const stored of ['light', 'dark']) {
    const app = start({ stored, dark: stored === 'light' });
    app.ready();
    assert.equal(app.root.dataset.theme, stored);
    assert.equal(app.attributes.get('aria-pressed'), String(stored === 'dark'));
    app.system(stored !== 'dark');
    assert.equal(app.root.dataset.theme, stored);
  }
});

test('toggles twice, persists the explicit choices, and updates the accessible state', () => {
  const app = start();
  app.ready();
  app.click();
  assert.equal(app.root.dataset.theme, 'light');
  assert.equal(app.root.style.colorScheme, 'light');
  assert.equal(app.meta.content, '#ffffff');
  assert.equal(app.attributes.get('aria-pressed'), 'false');
  app.click();
  assert.equal(app.root.dataset.theme, 'dark');
  assert.equal(app.meta.content, '#2f2336');
  assert.equal(app.attributes.get('aria-pressed'), 'true');
  assert.deepEqual(app.writes, [['nx5-theme', 'light'], ['nx5-theme', 'dark']]);
});

test('treats an invalid stored value as no choice and ignores system changes', () => {
  const app = start({ stored: 'invalid', dark: true });
  app.ready();
  assert.equal(app.root.dataset.theme, 'dark');
  app.system(false);
  assert.equal(app.root.dataset.theme, 'dark');
  assert.equal(app.attributes.get('aria-pressed'), 'true');
  app.click();
  app.system(true);
  assert.equal(app.root.dataset.theme, 'light');
});

test('continues to render and toggle when storage is blocked', () => {
  const app = start({ dark: false, readError: true, writeError: true });
  app.ready();
  assert.equal(app.root.dataset.theme, 'dark');
  assert.doesNotThrow(() => app.click());
  assert.equal(app.root.dataset.theme, 'light');
  app.system(true);
  assert.equal(app.root.dataset.theme, 'light');
  assert.deepEqual(app.writes, []);
});

test('loads the theme initializer before CSS without inline script or framework dependencies', () => {
  const html = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
  const script = html.indexOf('<script src="/theme.js"></script>');
  assert.ok(script > 0);
  assert.ok(script < html.indexOf('<link rel="stylesheet"'));
  assert.match(html, /id="theme-toggle"[^>]*type="button"[^>]*aria-label="Modo oscuro"/);
});
