/**
 * Fixed-window limiter held in memory. Nothing but a counter per client is
 * kept, and it is dropped when its window ends.
 */
export function createMemoryLimiter({ limit, windowMs = 60000, maxClients = 10000, now = Date.now }) {
  const clients = new Map();
  return {
    async take(key) {
      const t = now();
      let entry = clients.get(key);
      if (!entry || entry.resetAt <= t) {
        if (clients.size >= maxClients) {
          for (const [k, v] of clients) if (v.resetAt <= t) clients.delete(k);
          // Still full: drop the oldest so memory stays bounded.
          if (clients.size >= maxClients) clients.delete(clients.keys().next().value);
        }
        entry = { count: 0, resetAt: t + windowMs };
        clients.delete(key);
        clients.set(key, entry);
      }
      entry.count++;
      return { ok: entry.count <= limit, retryAfter: Math.max(1, Math.ceil((entry.resetAt - t) / 1000)) };
    },
  };
}
