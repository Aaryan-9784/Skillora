const Redis = require("ioredis");
const logger = require("../utils/logger");

let redisClient = null;
let redisReady = false;

const getRedisClient = () => {
  if (!process.env.REDIS_URL) return null;

  if (!redisClient) {
    redisClient = new Redis(process.env.REDIS_URL, {
      lazyConnect: true,
      maxRetriesPerRequest: 2,
      enableReadyCheck: true,
      retryStrategy: (times) => (times > 3 ? null : Math.min(times * 200, 1000)),
    });

    redisClient.on("ready", () => {
      redisReady = true;
      logger.info("[Redis] Connected and ready");
    });

    redisClient.on("error", (err) => {
      redisReady = false;
      logger.warn(`[Redis] Connection warning: ${err.message}`);
    });

    redisClient.on("close", () => {
      redisReady = false;
    });

    redisClient.connect().catch((err) => {
      logger.warn(`[Redis] Initial connect failed (using memory fallback): ${err.message}`);
    });
  }

  return redisReady ? redisClient : null;
};

const isRedisReady = () => redisReady;

module.exports = {
  getRedisClient,
  isRedisReady,
};
