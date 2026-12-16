process.env.MONGO_URI = process.env.MONGO_URI || "mongodb://127.0.0.1:27017/skillora_test";
process.env.JWT_ACCESS_SECRET = process.env.JWT_ACCESS_SECRET || "test_access_secret_key_123456";
process.env.JWT_REFRESH_SECRET = process.env.JWT_REFRESH_SECRET || "test_refresh_secret_key_123456";

const jwt = require("jsonwebtoken");
const request = require("supertest");

const {
  isProjectClient,
  isProjectFreelancer,
  isProjectParticipant,
  assertProjectClient,
  assertProjectFreelancer,
  assertProjectParticipant,
} = require("../utils/projectAccess");

const User = require("../models/User");
const Project = require("../models/Project");
const Escrow = require("../models/Escrow");
const Submission = require("../models/Submission");
const Config = require("../models/Config");
const app = require("../app");

const makeToken = (id) =>
  jwt.sign({ id, version: 0 }, process.env.JWT_ACCESS_SECRET, { expiresIn: "15m" });

describe("Upgrade 1: Project Ownership & Access Control", () => {
  const clientId = "64b000000000000000000001";
  const clientRefId = "64b000000000000000000010";
  const freelancerId = "64b000000000000000000002";
  const outsiderId = "64b000000000000000000003";
  const adminId = "64b000000000000000000004";
  const projectId = "64b000000000000000000100";
  const submissionId = "64b000000000000000000200";

  const clientUser = { _id: clientId, role: "client", clientRef: clientRefId, isActive: true, tokenVersion: 0 };
  const freelancerUser = { _id: freelancerId, role: "freelancer", isActive: true, tokenVersion: 0 };
  const outsiderUser = { _id: outsiderId, role: "freelancer", isActive: true, tokenVersion: 0 };
  const adminUser = { _id: adminId, role: "admin", isActive: true, tokenVersion: 0 };

  const sampleProject = {
    _id: projectId,
    title: "Test Project",
    owner: freelancerId,
    clientUser: clientId,
    clientId: clientRefId,
    assignedFreelancer: freelancerId,
    createdByRole: "freelancer",
    status: "active",
  };

  afterEach(() => {
    jest.restoreAllMocks();
  });

  describe("Unit tests: utils/projectAccess", () => {
    test("identifies client, freelancer, admin, and outsider accurately", () => {
      expect(isProjectClient(sampleProject, clientUser)).toBe(true);
      expect(isProjectClient(sampleProject, freelancerUser)).toBe(false);
      expect(isProjectClient(sampleProject, outsiderUser)).toBe(false);
      expect(isProjectClient(sampleProject, adminUser)).toBe(true);

      expect(isProjectFreelancer(sampleProject, freelancerUser)).toBe(true);
      expect(isProjectFreelancer(sampleProject, clientUser)).toBe(false);
      expect(isProjectFreelancer(sampleProject, outsiderUser)).toBe(false);
      expect(isProjectFreelancer(sampleProject, adminUser)).toBe(true);

      expect(isProjectParticipant(sampleProject, clientUser)).toBe(true);
      expect(isProjectParticipant(sampleProject, freelancerUser)).toBe(true);
      expect(isProjectParticipant(sampleProject, outsiderUser)).toBe(false);
      expect(isProjectParticipant(sampleProject, adminUser)).toBe(true);
    });

    test("assert helpers throw 403 ApiError for unauthorized users", () => {
      expect(() => assertProjectClient(sampleProject, outsiderUser)).toThrow();
      expect(() => assertProjectFreelancer(sampleProject, clientUser)).toThrow();
      expect(() => assertProjectParticipant(sampleProject, outsiderUser)).toThrow();
    });
  });

  describe("API integration tests: Escrow, Disputes & Submissions", () => {
    const mockAuthUser = (userObj) => {
      jest.spyOn(User, "findById").mockReturnValue({
        select: jest.fn().mockResolvedValue(userObj),
      });
    };

    test("blocks outsider from depositing escrow (403)", async () => {
      mockAuthUser(outsiderUser);
      jest.spyOn(Project, "findById").mockResolvedValue({ ...sampleProject, save: jest.fn() });

      const res = await request(app)
        .post("/api/escrow/deposit")
        .set("Authorization", `Bearer ${makeToken(outsiderId)}`)
        .send({ projectId, amount: 500 });

      expect(res.status).toBe(403);
    });

    test("allows project client to deposit escrow (200)", async () => {
      mockAuthUser(clientUser);
      jest.spyOn(Project, "findById").mockResolvedValue({ ...sampleProject, save: jest.fn() });
      jest.spyOn(Config, "findOne").mockResolvedValue({ defaultCommissionPercentage: 10 });
      jest.spyOn(Escrow, "findOne").mockResolvedValue(null);
      jest.spyOn(Escrow, "create").mockResolvedValue({
        _id: "64b000000000000000000300",
        project: projectId,
        amount: 500,
        status: "funded",
      });

      const res = await request(app)
        .post("/api/escrow/deposit")
        .set("Authorization", `Bearer ${makeToken(clientId)}`)
        .send({ projectId, amount: 500 });

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
    });

    test("blocks outsider from viewing project escrow (403)", async () => {
      mockAuthUser(outsiderUser);
      jest.spyOn(Project, "findById").mockResolvedValue(sampleProject);

      const res = await request(app)
        .get(`/api/escrow/project/${projectId}`)
        .set("Authorization", `Bearer ${makeToken(outsiderId)}`);

      expect(res.status).toBe(403);
    });

    test("blocks outsider from raising a dispute (403)", async () => {
      mockAuthUser(outsiderUser);
      jest.spyOn(Project, "findById").mockResolvedValue(sampleProject);

      const res = await request(app)
        .post("/api/disputes")
        .set("Authorization", `Bearer ${makeToken(outsiderId)}`)
        .send({ projectId, reason: "Test", description: "Unauthorized dispute" });

      expect(res.status).toBe(403);
    });

    test("blocks dispute seed endpoint in production (403)", async () => {
      const prevEnv = process.env.NODE_ENV;
      process.env.NODE_ENV = "production";
      mockAuthUser(adminUser);

      const res = await request(app)
        .post("/api/disputes/seed")
        .set("Authorization", `Bearer ${makeToken(adminId)}`);

      process.env.NODE_ENV = prevEnv;
      expect(res.status).toBe(403);
    });

    test("blocks non-freelancer from submitting deliverables (403)", async () => {
      mockAuthUser(outsiderUser);
      jest.spyOn(Project, "findById").mockResolvedValue(sampleProject);

      const res = await request(app)
        .post("/api/submissions")
        .set("Authorization", `Bearer ${makeToken(outsiderId)}`)
        .send({ projectId, title: "Final Build", description: "Done" });

      expect(res.status).toBe(403);
    });

    test("blocks non-client from approving submission (403)", async () => {
      mockAuthUser(outsiderUser);
      jest.spyOn(Submission, "findById").mockReturnValue({
        populate: jest.fn().mockResolvedValue({
          _id: submissionId,
          project: sampleProject,
          status: "submitted",
        }),
      });

      const res = await request(app)
        .patch(`/api/submissions/${submissionId}/approve`)
        .set("Authorization", `Bearer ${makeToken(outsiderId)}`)
        .send({ clientFeedback: "Looks good" });

      expect(res.status).toBe(403);
    });

    test("blocks outsider from viewing project submissions (403)", async () => {
      mockAuthUser(outsiderUser);
      jest.spyOn(Project, "findById").mockResolvedValue(sampleProject);

      const res = await request(app)
        .get(`/api/submissions/project/${projectId}`)
        .set("Authorization", `Bearer ${makeToken(outsiderId)}`);

      expect(res.status).toBe(403);
    });
  });
});
