process.env.MONGO_URI = process.env.MONGO_URI || "mongodb://127.0.0.1:27017/skillora_test";
process.env.JWT_ACCESS_SECRET = process.env.JWT_ACCESS_SECRET || "test_access_secret_key_123456";
process.env.JWT_REFRESH_SECRET = process.env.JWT_REFRESH_SECRET || "test_refresh_secret_key_123456";

const request = require("supertest");
const app = require("../app");

describe("New Upgrade 2: Correlation ID Request Tracing", () => {
  test("generates X-Request-ID response header when none is sent", async () => {
    const res = await request(app).get("/health");
    expect(res.status).toBe(200);
    expect(res.headers["x-request-id"]).toBeTruthy();
    expect(res.headers["x-request-id"].length).toBeGreaterThanOrEqual(8);
  });

  test("preserves valid incoming X-Request-ID header and includes it in error responses", async () => {
    const traceId = "trace-skillora-9988";
    const res = await request(app)
      .get("/api/auth/me")
      .set("X-Request-ID", traceId);

    expect(res.status).toBe(401);
    expect(res.headers["x-request-id"]).toBe(traceId);
    expect(res.body.requestId).toBe(traceId);
  });

  test("replaces unsafe or malformed incoming X-Request-ID header", async () => {
    const unsafe = "bad id with spaces\nand newlines!";
    const res = await request(app)
      .get("/health")
      .set("X-Request-ID", "bad id with spaces");

    expect(res.status).toBe(200);
    expect(res.headers["x-request-id"]).toBeTruthy();
    expect(res.headers["x-request-id"]).not.toBe(unsafe);
    expect(res.headers["x-request-id"]).not.toBe("bad id with spaces");
  });
});
