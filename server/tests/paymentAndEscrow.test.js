process.env.MONGO_URI = process.env.MONGO_URI || "mongodb://127.0.0.1:27017/skillora_test";
process.env.JWT_ACCESS_SECRET = process.env.JWT_ACCESS_SECRET || "test_access_secret_key_123456";
process.env.JWT_REFRESH_SECRET = process.env.JWT_REFRESH_SECRET || "test_refresh_secret_key_123456";

const crypto = require("crypto");
const jwt = require("jsonwebtoken");
const mongoose = require("mongoose");
const request = require("supertest");

const User = require("../models/User");
const Client = require("../models/Client");
const Invoice = require("../models/Invoice");
const Payment = require("../models/Payment");
const Escrow = require("../models/Escrow");
const Project = require("../models/Project");
const paymentService = require("../services/payment.service");
const syncService = require("../services/sync.service");
const app = require("../app");

const makeToken = (id) =>
  jwt.sign({ id, version: 0 }, process.env.JWT_ACCESS_SECRET, { expiresIn: "15m" });

describe("Upgrade 4: Razorpay Webhook, Idempotency & Atomic Transactions", () => {
  const userId = "64b000000000000000000001";
  const freelancerId = "64b000000000000000000002";
  const clientDocId = "64b000000000000000000010";
  const invoiceId = "64b000000000000000000500";
  const projectId = "64b000000000000000000600";
  const escrowId = "64b000000000000000000700";

  beforeEach(() => {
    process.env.RAZORPAY_KEY_SECRET = "rzp_test_secret_123";
    process.env.RAZORPAY_WEBHOOK_SECRET = "rzp_webhook_secret_123";

    // Mock mongoose session so tests run without a live MongoDB replica set
    jest.spyOn(mongoose, "startSession").mockResolvedValue({
      withTransaction: async (fn) => fn(),
      endSession: async () => {},
    });
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  test("verifyRazorpayPayment rejects invalid signature", async () => {
    await expect(
      paymentService.verifyRazorpayPayment(userId, {
        razorpay_order_id: "order_123",
        razorpay_payment_id: "pay_123",
        razorpay_signature: "bad_sig",
        amount: 1000,
      })
    ).rejects.toThrow("Razorpay payment signature verification failed.");
  });

  test("verifyRazorpayPayment is idempotent on duplicate transactionId", async () => {
    const orderId = "order_dup_1";
    const paymentId = "pay_dup_1";
    const sig = crypto
      .createHmac("sha256", process.env.RAZORPAY_KEY_SECRET)
      .update(`${orderId}|${paymentId}`)
      .digest("hex");

    jest.spyOn(Payment, "findOne").mockResolvedValue({
      _id: "64b000000000000000000900",
      transactionId: paymentId,
      invoiceId: null,
    });
    const createSpy = jest.spyOn(Payment, "create");

    const result = await paymentService.verifyRazorpayPayment(userId, {
      razorpay_order_id: orderId,
      razorpay_payment_id: paymentId,
      razorpay_signature: sig,
      amount: 500,
    });

    expect(result.duplicate).toBe(true);
    expect(createSpy).not.toHaveBeenCalled();
  });

  test("POST /api/payments/razorpay/webhook rejects invalid signature (401)", async () => {
    const res = await request(app)
      .post("/api/payments/razorpay/webhook")
      .set("X-Razorpay-Signature", "invalid_signature")
      .send({ event: "payment.captured" });

    expect(res.status).toBe(401);
  });

  test("POST /api/payments/razorpay/webhook processes payment.captured without JWT", async () => {
    const payload = {
      event: "payment.captured",
      payload: {
        payment: {
          entity: {
            id: "pay_webhook_999",
            amount: 250000,
            currency: "INR",
            notes: { invoiceId, userId },
          },
        },
      },
    };
    const raw = JSON.stringify(payload);
    const sig = crypto
      .createHmac("sha256", process.env.RAZORPAY_WEBHOOK_SECRET)
      .update(raw)
      .digest("hex");

    const mockInvoice = {
      _id: invoiceId,
      owner: freelancerId,
      clientId: clientDocId,
      projectId,
      total: 2500,
      currency: "INR",
      status: "sent",
      save: jest.fn().mockResolvedValue(true),
    };

    jest.spyOn(Payment, "findOne").mockResolvedValue(null);
    jest.spyOn(Invoice, "findById").mockResolvedValue(mockInvoice);
    jest.spyOn(Client, "findByIdAndUpdate").mockResolvedValue({});
    jest.spyOn(syncService, "onInvoicePaid").mockResolvedValue();
    jest.spyOn(Payment, "create").mockResolvedValue([
      {
        _id: "64b000000000000000000901",
        transactionId: "pay_webhook_999",
        amount: 2500,
        status: "completed",
      },
    ]);

    const res = await request(app)
      .post("/api/payments/razorpay/webhook")
      .set("Content-Type", "application/json")
      .set("X-Razorpay-Signature", sig)
      .send(raw);

    expect(res.status).toBe(200);
    expect(res.body.data.processed).toBe(true);
    expect(mockInvoice.status).toBe("paid");
    expect(mockInvoice.save).toHaveBeenCalled();
  });

  test("POST /api/escrow/:escrowId/release updates escrow, freelancer earnings, and project atomically", async () => {
    const clientUser = { _id: userId, role: "client", isActive: true, tokenVersion: 0 };
    jest.spyOn(User, "findById").mockReturnValue({
      select: jest.fn().mockResolvedValue(clientUser),
    });

    const mockEscrow = {
      _id: escrowId,
      project: projectId,
      client: userId,
      freelancer: freelancerId,
      amount: 1000,
      netAmount: 900,
      status: "funded",
      save: jest.fn().mockResolvedValue(true),
    };
    jest.spyOn(Escrow, "findById").mockResolvedValue(mockEscrow);
    const userIncSpy = jest.spyOn(User, "findByIdAndUpdate").mockResolvedValue({});
    const projectUpdateSpy = jest.spyOn(Project, "findByIdAndUpdate").mockResolvedValue({});

    const res = await request(app)
      .post(`/api/escrow/${escrowId}/release`)
      .set("Authorization", `Bearer ${makeToken(userId)}`);

    expect(res.status).toBe(200);
    expect(mockEscrow.status).toBe("released");
    expect(userIncSpy).toHaveBeenCalledWith(
      freelancerId,
      { $inc: { totalEarnings: 900 } },
      expect.objectContaining({ session: expect.any(Object) })
    );
    expect(projectUpdateSpy).toHaveBeenCalledWith(
      projectId,
      { status: "completed" },
      expect.objectContaining({ session: expect.any(Object) })
    );
  });
});
