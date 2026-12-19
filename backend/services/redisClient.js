import Redis from "ioredis";

const url = process.env.REDIS_URL;

// Never throws: if Redis is missing or down, every call behaves like a cache miss.
export const redis = url
  ? new Redis(url, {
      maxRetriesPerRequest: 1,
      enableOfflineQueue: false, // fail fast while disconnected
      connectTimeout: 10000,
      commandTimeout: 1500, // a slow cache must never slow the API
      tls: { servername: new URL(url).hostname },
      retryStrategy: (n) => Math.min(n * 500, 5000),
    })
  : null;

if (redis) {
  redis.on("ready", () => console.log("[redis] connected"));
  redis.on("error", (e) => console.warn("[redis]", e.message));
} else {
  console.warn("[redis] REDIS_URL not set, caching disabled");
}

export async function cacheGet(key) {
  if (!redis) return null;
  try {
    const v = await redis.get(key);
    return v ? JSON.parse(v) : null;
  } catch {
    return null;
  }
}

export async function cacheSet(key, value, ttlSeconds) {
  if (!redis) return;
  try {
    await redis.set(key, JSON.stringify(value), "EX", ttlSeconds);
  } catch {
    /* cache is an optimization, ignore failures */
  }
}