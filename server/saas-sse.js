/**
 * Tenant-, branch-, session-, and tracking-token-scoped Server-Sent Events hub.
 * Customers can ONLY subscribe via an unguessable trackingToken or sessionToken.
 * Staff only receive events for restaurants (and optional branches) they belong to.
 */
export function createSaasSseHub() {
  const clients = new Set();

  const heartbeat = setInterval(() => {
    for (const c of clients) {
      try { c.res.write(': ping\n\n'); } catch { clients.delete(c); }
    }
  }, 25000);
  heartbeat.unref?.();

  function addClient({ res, restaurantIds = new Set(), branchId = null, isPlatformAdmin = false, trackingToken = '', sessionToken = '' }) {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no'
    });
    res.write(`event: connected\ndata: ${JSON.stringify({ ok: true, scoped: true })}\n\n`);
    const client = { res, restaurantIds, branchId, isPlatformAdmin, trackingToken, sessionToken };
    clients.add(client);
    res.on('close', () => clients.delete(client));
    return () => clients.delete(client);
  }

  function broadcast(event, payload = {}, scope = {}) {
    const msg = `event: ${event}\ndata: ${JSON.stringify({ event, ts: Date.now(), ...payload })}\n\n`;
    for (const c of clients) {
      let match = false;
      if (scope.platformOnly) {
        match = c.isPlatformAdmin;
      } else if (scope.trackingToken && c.trackingToken === scope.trackingToken) {
        match = true;
      } else if (scope.sessionToken && c.sessionToken === scope.sessionToken) {
        match = true;
      } else if (scope.restaurantId && (c.isPlatformAdmin || c.restaurantIds.has(scope.restaurantId))) {
        if (!c.branchId || !scope.branchId || c.branchId === scope.branchId) {
          match = true;
        }
      }
      if (!match) continue;
      try { c.res.write(msg); } catch { clients.delete(c); }
    }
  }

  function closeAll() {
    clearInterval(heartbeat);
    for (const c of clients) {
      try { c.res.end(); } catch {}
    }
    clients.clear();
  }

  return { addClient, broadcast, closeAll, size: () => clients.size };
}
