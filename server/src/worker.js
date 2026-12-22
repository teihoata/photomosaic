/** Cloudflare Worker entry point. See ../wrangler.toml. */
import { createHandler, parseOrigins, DEFAULT_LIMITS } from "./handler.js";
import { createMemoryLimiter } from "./rate-limit.js";

/** Cloudflare's own rate limiter when bound, else a per-isolate counter. */
function limiterFor(binding, limit) {
  if (!binding) return createMemoryLimiter({ limit });
  return {
    async take(key) {
      const { success } = await binding.limit({ key });
      return { ok: success, retryAfter: 60 };
    },
  };
}

let handler;

export default {
  async fetch(request, env) {
    handler ??= createHandler({
      allowedOrigins: parseOrigins(env.ALLOWED_ORIGINS),
      limiters: {
        album: limiterFor(env.ALBUM_LIMITER, DEFAULT_LIMITS.album),
        image: limiterFor(env.IMAGE_LIMITER, DEFAULT_LIMITS.image),
      },
      log: (line) => console.log(JSON.stringify(line)),
    });
    return handler(request, request.headers.get("cf-connecting-ip") || "unknown");
  },
};
