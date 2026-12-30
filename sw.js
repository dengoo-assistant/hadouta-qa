/* غرفة حدوتة — service worker (إشعارات المنشن بس، مفيش كاش للصفحة) */
var SW_VER = 'hdqa2-sw-3';

self.addEventListener('install', function () { self.skipWaiting(); });
self.addEventListener('activate', function (e) { e.waitUntil(self.clients.claim()); });

self.addEventListener('message', function (e) {
  var d = (e && e.data) || {};
  if (d.type !== 'hdqa2:notify') return;
  e.waitUntil(show(d));
});

function show(d) {
  var opts = {
    body: d.body || '',
    tag: d.tag || 'hdqa2',
    dir: 'rtl',
    lang: 'ar',
    icon: d.icon || 'icon.svg',
    badge: d.badge || 'icon.svg',
    renotify: false,
    data: { url: d.url || './', note: d.note || '', item: d.item || '' }
  };
  return self.registration.showNotification(d.title || 'غرفة حدوتة', opts).then(function () {
    return self.clients.matchAll({ type: 'window', includeUncontrolled: true });
  }).then(function (list) {
    list.forEach(function (c) { c.postMessage({ type: 'hdqa2:notif-shown', tag: opts.tag }); });
  }).catch(function () { });
}

self.addEventListener('notificationclick', function (e) {
  e.notification.close();
  var data = (e.notification && e.notification.data) || {};
  var url = data.url || './';
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(function (list) {
    for (var i = 0; i < list.length; i++) {
      var c = list[i];
      if (c.url && c.url.indexOf(self.registration.scope) === 0) {
        var tell = function () {
          try { c.postMessage({ type: 'hdqa2:goto', note: data.note || '', item: data.item || '' }); } catch (err) { }
        };
        return Promise.resolve(c.focus()).catch(function () { }).then(tell);
      }
    }
    if (self.clients.openWindow) return self.clients.openWindow(url);
  }).catch(function () { }));
});
