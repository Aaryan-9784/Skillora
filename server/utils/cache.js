const { getRedisClient } = require("../config/redis");
const logger = require("../utils/logger");

// In-memory TTL fallback when REDIS_URL is not configured or unavailable
const memoryStore = new Map();

const getFromMemory = (key) => {
  const entry = memoryStore.get(key);
  if (!entry) return null;
  if (entry.expiresAt && Date.now() > entry.expiresAt) {
    memoryStore.delete(key);
    return null;
  }
  return entry.value;
};

const setInMemory = (key, value, ttlSeconds = 60) => {
  const expiresAt = ttlSeconds > 0 ? Date.now() + ttlSeconds * 1000 : null;
  memoryStore.set(key, { value, expiresAt });
};

const get = async (key) => {
  const redis = getRedisClient();
  if (redis) {
    try {
      const raw = await redis.get(key);
      return raw ? JSON.parse(raw) : null;
    } catch (err) {
      logger.warn(`[Cache] Redis get failed for ${key}: ${err.message}`);
    }
  }
  return getFromMemory(key);
};

const set = async (key, value, ttlSeconds = 60) => {
  const redis = getRedisClient();
  if (redis) {
    try {
      const serialized = JSON.stringify(value);
      if (ttlSeconds > 0) {
        await redis.set(key, serialized, "EX", ttlSeconds);
      } else {
        await redis.set(key, serialized);
      }
      return;
    } catch (err) {
      logger.warn(`[Cache] Redis set failed for ${key}: ${err.message}`);
    }
  }
  setInMemory(key, value, ttlSeconds);
};

const del = async (key) => {
  memoryStore.delete(key);
  const redis = getRedisClient();
  if (redis) {
    try {
      await redis.del(key);
    } catch (err) {
      logger.warn(`[Cache] Redis del failed for ${key}: ${err.message}`);
    }
  }
};

const delByPrefix = async (prefix) => {
  for (const key of memoryStore.keys()) {
    if (key.startsWith(prefix)) memoryStore.delete(key);
  }
  const redis = getRedisClient();
  if (redis) {
    try {
      const keys = await redis.keys(`${prefix}*`);
      if (keys.length > 0) await redis.del(...keys);
    } catch (err) {
      logger.warn(`[Cache] Redis delByPrefix failed for ${prefix}: ${err.message}`);
    }
  }
};

/**
 * Cache-Aside pattern: return cached value or compute, store, and return.
 */
const getOrSet = async (key, ttlSeconds, fetcher) => {
  const cached = await get(key);
  if (cached !== null && cached !== undefined) {
    return cached;
  }
  const fresh = await fetcher();
  await set(key, fresh, ttlSeconds);
  return fresh;
};

const clearMemoryCache = () => memoryStore.clear();

module.exports = {
  get,
  set,
  del,
  delByPrefix,
  getOrSet,
  clearMemoryCache,
};
