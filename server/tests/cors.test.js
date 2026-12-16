process.env.MONGO_URI = process.env.MONGO_URI || "mongodb://127.0.0.1:27017/skillora_test";
process.env.JWT_ACCESS_SECRET = process.env.JWT_ACCESS_SECRET || "test_access_secret_key_123456";
process.env.JWT_REFRESH_SECRET = process.env.JWT_REFRESH_SECRET || "test_refresh_secret_key_123456";

const request = require("supertest");
const { isOriginAllowed } = require("../config/cors");
const app = require("../app");

describe("Upgrade 2: CORS Origin Lockdown", () => {
  const origClientUrl = process.env.CLIENT_URL;
  const origCorsOrigins = process.env.CORS_ORIGINS;

  afterEach(() => {
    process.env.CLIENT_URL = origClientUrl;
    process.env.CORS_ORIGINS = origCorsOrigins;
  });

  test("allows configured, local, and Vercel preview origins", () => {
    process.env.CLIENT_URL = "https://app.skillora.dev/";
    process.env.CORS_ORIGINS = "https://staging.skillora.dev, https://admin.skillora.dev";

    expect(isOriginAllowed(undefined)).toBe(true);
    expect(isOriginAllowed("http://localhost:5173")).toBe(true);
    expect(isOriginAllowed("https://skillora-gamma.vercel.app")).toBe(true);
    expect(isOriginAllowed("https://skillora-kjvtvxfrq-aryan-e7c5.vercel.app")).toBe(true);
    expect(isOriginAllowed("https://app.skillora.dev")).toBe(true);
    expect(isOriginAllowed("https://staging.skillora.dev")).toBe(true);
  });

  test("rejects untrusted external origins", () => {
    expect(isOriginAllowed("https://evil.com")).toBe(false);
    expect(isOriginAllowed("http://attacker.localhost:5173")).toBe(false);
    expect(isOriginAllowed("https://not-skillora.vercel.app")).toBe(false);
  });

  test("Express CORS headers are set for allowed origin and omitted for blocked origin", async () => {
    const allowedRes = await request(app)
      .get("/health")
      .set("Origin", "http://localhost:5173");

    expect(allowedRes.status).toBe(200);
    expect(allowedRes.headers["access-control-allow-origin"]).toBe("http://localhost:5173");
    expect(allowedRes.headers["access-control-allow-credentials"]).toBe("true");

    const blockedRes = await request(app)
      .get("/health")
      .set("Origin", "https://evil.com");

    expect(blockedRes.status).toBe(200);
    expect(blockedRes.headers["access-control-allow-origin"]).toBeUndefined();
  });
});
