// Shows the console's push notifications (convex/push.ts). Registered from /console only; it caches nothing.
self.addEventListener('push', (e) => {
	const d = e.data ? e.data.json() : { title: 'learnsubs', body: '' };
	e.waitUntil(self.registration.showNotification(d.title, { body: d.body, tag: d.tag, data: { url: d.url ?? '/console' } }));
});

self.addEventListener('notificationclick', (e) => {
	e.notification.close();
	const url = new URL(e.notification.data.url, self.location.origin).href;
	e.waitUntil(
		clients.matchAll({ type: 'window', includeUncontrolled: true }).then((ws) => {
			const w = ws.find((w) => w.url === url);
			return w ? w.focus() : clients.openWindow(url);
		})
	);
});
