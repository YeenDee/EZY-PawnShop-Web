// EZY Pawnshop 2006 Service Worker (Web Push Notifications)
self.addEventListener('install', () => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.map((key) => caches.delete(key))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('push', (event) => {
  let payload = {
    title: 'EZY Pawnshop 2006',
    body: 'มีการอัปเดตสถานะรายการใหม่',
    url: '/',
    tag: 'ezy-pawnshop-notify'
  };

  if (event.data) {
    try {
      const parsed = event.data.json();
      if (parsed && typeof parsed === 'object') {
        payload = { ...payload, ...parsed };
      }
    } catch (e) {
      try {
        const text = event.data.text();
        if (text) payload.body = text;
      } catch (e2) {}
    }
  }

  const badgeCount = Number(payload.unread_count || 1);
  const badgeTask = (self.navigator && typeof self.navigator.setAppBadge === 'function')
    ? self.navigator.setAppBadge(badgeCount > 0 ? badgeCount : 1).catch(() => {})
    : Promise.resolve();

  event.waitUntil(
    Promise.all([
      badgeTask,
      self.registration.showNotification(payload.title || 'EZY Pawnshop 2006', {
        body: payload.body || '',
        icon: '/icon-192.png',
        badge: '/icon-192.png',
        tag: payload.tag || 'ezy-pawnshop-notify',
        renotify: true,
        data: { url: payload.url || '/' }
      })
    ])
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const targetUrl = (event.notification.data && event.notification.data.url) || '/';

  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clientList) => {
      for (const client of clientList) {
        if ('focus' in client) {
          return client.focus();
        }
      }
      if (self.clients.openWindow) {
        return self.clients.openWindow(targetUrl);
      }
    })
  );
});
