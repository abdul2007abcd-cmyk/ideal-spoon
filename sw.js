// ═══════════════════════════════════════════════
// StudyVault Service Worker
// Strategy: Cache-First for app shell, 
//           Network-First for fonts/external,
//           Full offline support
// ═══════════════════════════════════════════════

const APP_VERSION = 'v1.0.0';
const CACHE_NAME = `studyvault-${APP_VERSION}`;
const FONT_CACHE = `studyvault-fonts-${APP_VERSION}`;

// App shell — files to cache on install
const APP_SHELL = [
  '/index.html',
  '/manifest.json',
  '/icons/icon-72.png',
  '/icons/icon-96.png',
  '/icons/icon-128.png',
  '/icons/icon-144.png',
  '/icons/icon-152.png',
  '/icons/icon-192.png',
  '/icons/icon-384.png',
  '/icons/icon-512.png',
];

// External resources to cache when first fetched
const CACHEABLE_ORIGINS = [
  'https://fonts.googleapis.com',
  'https://fonts.gstatic.com',
];

// ── INSTALL: pre-cache app shell ──────────────
self.addEventListener('install', event => {
  console.log('[SW] Installing StudyVault', APP_VERSION);
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then(cache => {
        // Cache each file individually so one failure doesn't break all
        return Promise.allSettled(
          APP_SHELL.map(url =>
            cache.add(url).catch(err =>
              console.warn('[SW] Failed to cache:', url, err)
            )
          )
        );
      })
      .then(() => {
        console.log('[SW] App shell cached');
        return self.skipWaiting(); // Activate immediately
      })
  );
});

// ── ACTIVATE: clean old caches ─────────────────
self.addEventListener('activate', event => {
  console.log('[SW] Activating StudyVault', APP_VERSION);
  event.waitUntil(
    caches.keys().then(cacheNames => {
      return Promise.all(
        cacheNames
          .filter(name =>
            name.startsWith('studyvault-') &&
            name !== CACHE_NAME &&
            name !== FONT_CACHE
          )
          .map(name => {
            console.log('[SW] Deleting old cache:', name);
            return caches.delete(name);
          })
      );
    }).then(() => {
      console.log('[SW] Old caches cleared');
      return self.clients.claim(); // Take control immediately
    })
  );
});

// ── FETCH: smart caching strategy ─────────────
self.addEventListener('fetch', event => {
  const { request } = event;
  const url = new URL(request.url);

  // Skip non-GET requests and chrome-extension URLs
  if (request.method !== 'GET') return;
  if (url.protocol === 'chrome-extension:') return;
  if (url.protocol === 'moz-extension:') return;

  // ── Fonts: Cache-First with long TTL ──
  if (
    url.hostname === 'fonts.googleapis.com' ||
    url.hostname === 'fonts.gstatic.com'
  ) {
    event.respondWith(fontCacheFirst(request));
    return;
  }

  // ── App shell & local assets: Cache-First ──
  if (url.origin === self.location.origin) {
    event.respondWith(appCacheFirst(request));
    return;
  }

  // ── Everything else: Network with cache fallback ──
  event.respondWith(networkWithCacheFallback(request));
});

// ─────────────────────────────────────────────
// STRATEGIES
// ─────────────────────────────────────────────

// Cache-First: return cached version, fallback to network then cache it
async function appCacheFirst(request) {
  const cache = await caches.open(CACHE_NAME);
  const cached = await cache.match(request);

  if (cached) {
    // Refresh cache in background for next visit (stale-while-revalidate)
    refreshInBackground(cache, request);
    return cached;
  }

  try {
    const response = await fetch(request);
    if (response.ok) {
      cache.put(request, response.clone());
    }
    return response;
  } catch (err) {
    // Offline fallback — return index.html for navigation requests
    if (request.mode === 'navigate') {
      const fallback = await cache.match('/index.html');
      if (fallback) return fallback;
    }
    return offlineResponse();
  }
}

// Font Cache-First: dedicate separate cache for fonts
async function fontCacheFirst(request) {
  const cache = await caches.open(FONT_CACHE);
  const cached = await cache.match(request);

  if (cached) return cached;

  try {
    const response = await fetch(request);
    if (response.ok) {
      cache.put(request, response.clone());
    }
    return response;
  } catch (err) {
    return offlineResponse();
  }
}

// Network-First: try network, fall back to cache
async function networkWithCacheFallback(request) {
  const cache = await caches.open(CACHE_NAME);

  try {
    const response = await fetch(request);
    if (response.ok) {
      cache.put(request, response.clone());
    }
    return response;
  } catch (err) {
    const cached = await cache.match(request);
    if (cached) return cached;
    return offlineResponse();
  }
}

// Stale-while-revalidate background refresh
function refreshInBackground(cache, request) {
  fetch(request)
    .then(response => {
      if (response.ok) cache.put(request, response);
    })
    .catch(() => {/* silently fail */});
}

// Generic offline response
function offlineResponse() {
  return new Response(
    JSON.stringify({ error: 'offline', message: 'StudyVault is offline. Your notes are still available.' }),
    {
      status: 503,
      statusText: 'Service Unavailable',
      headers: { 'Content-Type': 'application/json' }
    }
  );
}

// ── MESSAGE: handle skip-waiting from client ──
self.addEventListener('message', event => {
  if (event.data && event.data.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }
  if (event.data && event.data.type === 'GET_VERSION') {
    event.ports[0].postMessage({ version: APP_VERSION });
  }
});

// ── PUSH NOTIFICATIONS (future-ready) ─────────
self.addEventListener('push', event => {
  if (!event.data) return;
  const data = event.data.json();
  const options = {
    body: data.body || 'Time to study!',
    icon: '/icons/icon-192.png',
    badge: '/icons/icon-96.png',
    vibrate: [200, 100, 200],
    data: { url: data.url || '/' },
    actions: [
      { action: 'open', title: 'Open StudyVault' },
      { action: 'dismiss', title: 'Dismiss' }
    ]
  };
  event.waitUntil(
    self.registration.showNotification(data.title || 'StudyVault', options)
  );
});

self.addEventListener('notificationclick', event => {
  event.notification.close();
  if (event.action === 'dismiss') return;
  const url = event.notification.data?.url || '/';
  event.waitUntil(
    clients.matchAll({ type: 'window', includeUncontrolled: true })
      .then(windowClients => {
        for (const client of windowClients) {
          if (client.url.includes(self.location.origin) && 'focus' in client) {
            return client.focus();
          }
        }
        return clients.openWindow(url);
      })
  );
});

console.log('[SW] StudyVault Service Worker loaded', APP_VERSION);
