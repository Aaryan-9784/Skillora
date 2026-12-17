const CircuitBreaker = require("../utils/circuitBreaker");

describe("New Upgrade 3: Circuit Breaker & Timeout Resilience", () => {
  test("trips to OPEN after failureThreshold and fails fast with 503", async () => {
    const breaker = new CircuitBreaker({
      name: "test-gemini",
      failureThreshold: 2,
      resetTimeoutMs: 5000,
      timeoutMs: 1000,
    });

    const failingFn = jest.fn().mockRejectedValue(new Error("Upstream 500"));

    await expect(breaker.exec(failingFn)).rejects.toThrow("Upstream 500");
    expect(breaker.getState().state).toBe("CLOSED");

    await expect(breaker.exec(failingFn)).rejects.toThrow("Upstream 500");
    expect(breaker.getState().state).toBe("OPEN");

    // Subsequent call must fail fast without invoking failingFn
    await expect(breaker.exec(failingFn)).rejects.toThrow(/circuit open/i);
    expect(failingFn).toHaveBeenCalledTimes(2);
  });

  test("recovers via HALF_OPEN -> CLOSED after resetTimeoutMs", async () => {
    const breaker = new CircuitBreaker({
      name: "test-recover",
      failureThreshold: 1,
      resetTimeoutMs: 20,
      timeoutMs: 1000,
    });

    await expect(breaker.exec(() => Promise.reject(new Error("boom")))).rejects.toThrow("boom");
    expect(breaker.getState().state).toBe("OPEN");

    await new Promise((r) => setTimeout(r, 30));

    const res = await breaker.exec(() => Promise.resolve("ok"));
    expect(res).toBe("ok");
    expect(breaker.getState().state).toBe("CLOSED");
    expect(breaker.getState().failureCount).toBe(0);
  });

  test("enforces timeoutMs on hanging external calls", async () => {
    const breaker = new CircuitBreaker({
      name: "test-timeout",
      failureThreshold: 2,
      resetTimeoutMs: 1000,
      timeoutMs: 30,
    });

    const hangingFn = () => new Promise(() => {});
    await expect(breaker.exec(hangingFn)).rejects.toThrow(/timed out/i);
  });
});
