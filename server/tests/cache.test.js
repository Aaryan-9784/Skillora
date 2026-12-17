const cache = require("../utils/cache");

describe("New Upgrade 4: Distributed Cache-Aside Layer", () => {
  beforeEach(() => {
    cache.clearMemoryCache();
  });

  test("set and get store and retrieve structured values", async () => {
    await cache.set("user:1:summary", { total: 42 }, 60);
    const hit = await cache.get("user:1:summary");
    expect(hit).toEqual({ total: 42 });
  });

  test("respects TTL expiration", async () => {
    await cache.set("temp:key", { ok: true }, 0.02);
    await new Promise((r) => setTimeout(r, 35));
    const expired = await cache.get("temp:key");
    expect(expired).toBeNull();
  });

  test("getOrSet avoids recomputing on cache hit and invalidates by prefix", async () => {
    const fetcher = jest.fn().mockResolvedValue([{ id: 1 }]);

    const first = await cache.getOrSet("marketplace:projects:all", 60, fetcher);
    const second = await cache.getOrSet("marketplace:projects:all", 60, fetcher);

    expect(first).toEqual([{ id: 1 }]);
    expect(second).toEqual([{ id: 1 }]);
    expect(fetcher).toHaveBeenCalledTimes(1);

    await cache.delByPrefix("marketplace:projects:");
    await cache.getOrSet("marketplace:projects:all", 60, fetcher);
    expect(fetcher).toHaveBeenCalledTimes(2);
  });
});
