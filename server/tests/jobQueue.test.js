const { JobQueue } = require("../utils/jobQueue");

const waitUntil = async (predicate, timeoutMs = 1500) => {
  const start = Date.now();
  while (!predicate()) {
    if (Date.now() - start > timeoutMs) {
      throw new Error("Timed out waiting for job queue condition");
    }
    await new Promise((r) => setTimeout(r, 15));
  }
};

describe("New Upgrade 5: Retryable Background Job Queue & DLQ", () => {
  test("retries transient failures with backoff and completes", async () => {
    const q = new JobQueue();
    let attempts = 0;

    q.enqueue(
      "email:receipt",
      async () => {
        attempts += 1;
        if (attempts < 3) throw new Error("SMTP timeout");
      },
      { maxAttempts: 3, baseDelayMs: 15 }
    );

    await waitUntil(() => q.getStats().completed === 1);

    const stats = q.getStats();
    expect(attempts).toBe(3);
    expect(stats.completed).toBe(1);
    expect(stats.deadLetterCount).toBe(0);
  });

  test("moves permanently failing jobs to Dead Letter Queue after maxAttempts", async () => {
    const q = new JobQueue();

    q.enqueue(
      "email:broken",
      async () => {
        throw new Error("Invalid SMTP credentials");
      },
      { maxAttempts: 2, baseDelayMs: 10 }
    );

    await waitUntil(() => q.getStats().deadLetterCount === 1);

    const stats = q.getStats();
    const dlq = q.getDeadLetterJobs();

    expect(stats.completed).toBe(0);
    expect(stats.deadLetterCount).toBe(1);
    expect(dlq[0].name).toBe("email:broken");
    expect(dlq[0].attempts).toBe(2);
    expect(dlq[0].error).toBe("Invalid SMTP credentials");
  });
});
