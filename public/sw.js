// Mirror the panel and subscription API: never display system notices on a desktop or tablet.
function isPhone() {
  const ua = self.navigator?.userAgent ?? '';
  return !/\b(iPad|Tablet)\b/i.test(ua) && /\b(iPhone|iPod)\b|\bAndroid\b.*\bMobile\b/i.test(ua);
}

function panelPath(url) {
  if (typeof url !== 'string' || !url.startsWith('/') || /^\/[\\/]/.test(url) || /[\r\n\t]/.test(url)) return '/';
  return url;
}

self.addEventListener('push', event => {
  if (!isPhone()) return;
  let data = {};
  try {
    data = event.data?.json() ?? {};
  } catch {
    // Ignore malformed payloads and show a generic notice.
  }
  event.waitUntil(self.registration.showNotification(data.title || 'NX5', {
    body: data.body || '',
    icon: '/brand/nx5.png',
    tag: data.tag,
    data: { url: panelPath(data.url) },
  }));
});

self.addEventListener('notificationclick', event => {
  event.notification.close();
  if (!isPhone()) return;
  const url = panelPath(event.notification.data?.url);
  event.waitUntil((async () => {
    const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const open = windows.find(client => new URL(client.url).origin === self.location.origin);
    if (!open) return self.clients.openWindow(url);
    if (url === '/#calendar' || url === '/#tasks') await open.navigate(url);
    return open.focus();
  })());
});
