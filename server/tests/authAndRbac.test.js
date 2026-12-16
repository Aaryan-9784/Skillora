process.env.MONGO_URI = process.env.MONGO_URI || "mongodb://127.0.0.1:27017/skillora_test";
process.env.JWT_ACCESS_SECRET = process.env.JWT_ACCESS_SECRET || "test_access_secret_key_123456";
process.env.JWT_REFRESH_SECRET = process.env.JWT_REFRESH_SECRET || "test_refresh_secret_key_123456";

const jwt = require("jsonwebtoken");
const request = require("supertest");

const User = require("../models/User");
const Dispute = require("../models/Dispute");
const app = require("../app");

const makeToken = (id, version = 0, expiresIn = "15m") =>
  jwt.sign({ id, version }, process.env.JWT_ACCESS_SECRET, { expiresIn });

describe("Upgrade 5A: Auth, Token Versioning & RBAC", () => {
  const freelancerId = "64b000000000000000000011";
  const adminId = "64b000000000000000000012";

  afterEach(() => {
    jest.restoreAllMocks();
  });

  test("rejects unauthenticated request to /api/auth/me (401)", async () => {
    const res = await request(app).get("/api/auth/me");
    expect(res.status).toBe(401);
  });

  test("rejects invalid JWT token (401)", async () => {
    const res = await request(app)
      .get("/api/auth/me")
      .set("Authorization", "Bearer invalid.jwt.token");
    expect(res.status).toBe(401);
  });

  test("rejects invalidated session when tokenVersion mismatches (logout-all)", async () => {
    jest.spyOn(User, "findById").mockReturnValue({
      select: jest.fn().mockResolvedValue({
        _id: freelancerId,
        role: "freelancer",
        isActive: true,
        tokenVersion: 2, // user logged out all sessions
      }),
    });

    const staleToken = makeToken(freelancerId, 1);
    const res = await request(app)
      .get("/api/auth/me")
      .set("Authorization", `Bearer ${staleToken}`);

    expect(res.status).toBe(401);
    expect(res.body.message).toMatch(/Session invalidated/i);
  });

  test("rejects deactivated user account (403)", async () => {
    jest.spyOn(User, "findById").mockReturnValue({
      select: jest.fn().mockResolvedValue({
        _id: freelancerId,
        role: "freelancer",
        isActive: false,
        tokenVersion: 0,
      }),
    });

    const res = await request(app)
      .get("/api/auth/me")
      .set("Authorization", `Bearer ${makeToken(freelancerId, 0)}`);

    expect(res.status).toBe(403);
  });

  test("blocks non-admin user from admin-only /api/disputes (403)", async () => {
    jest.spyOn(User, "findById").mockReturnValue({
      select: jest.fn().mockResolvedValue({
        _id: freelancerId,
        role: "freelancer",
        isActive: true,
        tokenVersion: 0,
      }),
    });

    const res = await request(app)
      .get("/api/disputes")
      .set("Authorization", `Bearer ${makeToken(freelancerId, 0)}`);

    expect(res.status).toBe(403);
  });

  test("allows admin user to access /api/disputes (200)", async () => {
    jest.spyOn(User, "findById").mockReturnValue({
      select: jest.fn().mockResolvedValue({
        _id: adminId,
        role: "admin",
        isActive: true,
        tokenVersion: 0,
      }),
    });
    jest.spyOn(Dispute, "find").mockReturnValue({
      populate: jest.fn().mockReturnThis(),
      sort: jest.fn().mockReturnThis(),
      lean: jest.fn().mockResolvedValue([]),
    });

    const res = await request(app)
      .get("/api/disputes")
      .set("Authorization", `Bearer ${makeToken(adminId, 0)}`);

    expect(res.status).toBe(200);
    expect(res.body.data.disputes).toEqual([]);
  });
});
