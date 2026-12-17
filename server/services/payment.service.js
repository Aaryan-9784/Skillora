const mongoose   = require("mongoose");
const Razorpay   = require("razorpay");
const crypto     = require("crypto");
const Payment    = require("../models/Payment");
const Invoice    = require("../models/Invoice");
const User       = require("../models/User");
const Client     = require("../models/Client");
const ApiError   = require("../utils/ApiError");
const QueryBuilder = require("../utils/queryBuilder");
const notify     = require("../utils/notify");
const withTransaction = require("../utils/withTransaction");
const jobQueue   = require("../utils/jobQueue");
const { sendPaymentReceipt } = require("./email.service");

const getRazorpayInstance = () => {
  const key_id     = process.env.RAZORPAY_KEY_ID;
  const key_secret = process.env.RAZORPAY_KEY_SECRET;
  if (!key_id || !key_secret) {
    throw ApiError.badRequest("Razorpay credentials (RAZORPAY_KEY_ID / RAZORPAY_KEY_SECRET) not configured in server environment.");
  }
  return new Razorpay({ key_id, key_secret });
};

const createRazorpayOrder = async (userId, { amount, currency = "INR", invoiceId, notes = {} }) => {
  const razorpay = getRazorpayInstance();

  let finalAmount = Number(amount);
  if (invoiceId) {
    const inv = await Invoice.findById(invoiceId);
    if (inv) {
      if (inv.status === "paid") {
        throw ApiError.badRequest("This invoice has already been paid.");
      }
      finalAmount = inv.total;
      currency    = inv.currency || "INR";
    }
  }

  if (!finalAmount || finalAmount <= 0) {
    throw ApiError.badRequest("Invalid payment amount for Razorpay order");
  }

  // Razorpay expects amount in paise / cents
  const amountInPaise = Math.round(finalAmount * 100);

  const options = {
    amount:   amountInPaise,
    currency: currency.toUpperCase() === "USD" ? "USD" : "INR",
    receipt:  `rcpt_${invoiceId || Date.now()}`,
    notes:    { invoiceId: invoiceId || "", userId: userId.toString(), ...notes },
  };

  const order = await razorpay.orders.create(options);
  return {
    keyId:    process.env.RAZORPAY_KEY_ID,
    orderId:  order.id,
    amount:   order.amount,
    currency: order.currency,
  };
};

const verifyRazorpayPayment = async (userId, { razorpay_order_id, razorpay_payment_id, razorpay_signature, invoiceId, amount, currency = "INR" }) => {
  if (!razorpay_order_id || !razorpay_payment_id || !razorpay_signature) {
    throw ApiError.badRequest("Missing required Razorpay payment verification parameters.");
  }

  const expectedSignature = crypto
    .createHmac("sha256", process.env.RAZORPAY_KEY_SECRET)
    .update(`${razorpay_order_id}|${razorpay_payment_id}`)
    .digest("hex");

  if (expectedSignature !== razorpay_signature) {
    throw ApiError.badRequest("Razorpay payment signature verification failed.");
  }

  // Idempotency: return existing payment if already processed
  const existingPayment = await Payment.findOne({ transactionId: razorpay_payment_id });
  if (existingPayment) {
    const existingInvoice = existingPayment.invoiceId
      ? await Invoice.findById(existingPayment.invoiceId)
      : null;
    return { payment: existingPayment, invoice: existingInvoice, duplicate: true };
  }

  const { paymentObj, inv } = await withTransaction(async (session) => {
    const sessionOpts = session ? { session } : {};
    let invoiceDoc = null;

    if (invoiceId) {
      invoiceDoc = await Invoice.findById(invoiceId, null, sessionOpts);
      if (invoiceDoc && invoiceDoc.status !== "paid") {
        invoiceDoc.status = "paid";
        invoiceDoc.paidAt = new Date();
        await invoiceDoc.save(sessionOpts);

        if (invoiceDoc.clientId) {
          await Client.findByIdAndUpdate(
            invoiceDoc.clientId,
            { $inc: { "stats.totalPaid": invoiceDoc.total } },
            sessionOpts
          ).catch(() => {});
        }
      }
    }

    const recipientUserId = invoiceDoc ? invoiceDoc.owner : userId;
    const created = await Payment.create(
      [
        {
          owner:         recipientUserId,
          clientId:      invoiceDoc ? invoiceDoc.clientId : undefined,
          projectId:     invoiceDoc ? invoiceDoc.projectId : undefined,
          invoiceId:     invoiceId || undefined,
          amount:        invoiceDoc ? invoiceDoc.total : Number(amount),
          currency:      invoiceDoc ? invoiceDoc.currency : currency,
          status:        "completed",
          paymentMethod: "razorpay",
          transactionId: razorpay_payment_id,
          paidAt:        new Date(),
        },
      ],
      sessionOpts
    );

    return { paymentObj: created[0], inv: invoiceDoc };
  });

  const recipientUserId = inv ? inv.owner : userId;

  await notify({
    recipient: recipientUserId,
    type:      "payment_received",
    title:     "Razorpay Payment Verified 🎉",
    message:   `Razorpay payment of ${paymentObj.currency} ${paymentObj.amount} was verified successfully. Txn ID: ${razorpay_payment_id}`,
    refModel:  "Payment",
    refId:     paymentObj._id,
  });

  // Enqueue Payment Receipt Email with automatic retries
  const recipientUser = await User.findById(recipientUserId).select("name email");
  if (recipientUser) {
    jobQueue.enqueue(
      "email:payment_receipt",
      () => sendPaymentReceipt(recipientUser, paymentObj),
      { maxAttempts: 3, baseDelayMs: 1000 }
    );
  }

  try {
    const syncService = require("./sync.service");
    if (inv) {
      await syncService.onInvoicePaid(inv, inv.owner);
    }
  } catch {
    // Fallback socket broadcast
    try {
      const { emitToUser } = require("../config/socket");
      if (inv) {
        emitToUser(inv.owner, "invoice:updated", { invoiceId: inv._id, status: "paid" });
        emitToUser(inv.owner, "dashboard:refresh", {});
        emitToUser(userId, "invoice:updated", { invoiceId: inv._id, status: "paid" });
        emitToUser(userId, "dashboard:refresh", {});
      }
    } catch {}
  }

  return { payment: paymentObj, invoice: inv };
};

const createPayment = async (ownerId, data) => {
  const payment = await Payment.create({
    ...data,
    owner:  ownerId,
    paidAt: data.status === "completed" ? new Date() : undefined,
  });

  if (payment.status === "completed") {
    await notify({
      recipient: ownerId,
      type:      "payment_received",
      title:     "Payment received",
      message:   `Payment of ${payment.currency} ${payment.amount} received.`,
      refModel:  "Payment",
      refId:     payment._id,
    });
  }

  return payment;
};

const getPayments = async (ownerId, reqQuery = {}) => {
  const baseQuery = Payment.find({ owner: ownerId });
  return new QueryBuilder(baseQuery, reqQuery)
    .filter()
    .sort("-createdAt")
    .paginate(20)
    .lean()
    .populate("clientId",  "name email company")
    .populate("projectId", "title")
    .populate("invoiceId", "invoiceNumber total")
    .exec();
};

const getPaymentById = async (paymentId, ownerId) => {
  const payment = await Payment.findOne({ _id: paymentId, owner: ownerId })
    .populate("clientId",  "name email company")
    .populate("projectId", "title")
    .populate("invoiceId", "invoiceNumber total")
    .lean();
  if (!payment) throw ApiError.notFound("Payment not found");
  return payment;
};

const updatePayment = async (paymentId, ownerId, updates) => {
  const payment = await Payment.findOneAndUpdate(
    { _id: paymentId, owner: ownerId },
    updates,
    { new: true, runValidators: true }
  );
  if (!payment) throw ApiError.notFound("Payment not found");
  return payment;
};

const getEarningsSummary = async (ownerId) => {
  const ownerObjId = new mongoose.Types.ObjectId(ownerId);
  return Payment.aggregate([
    { $match: { owner: ownerObjId, status: "completed", isDeleted: { $ne: true } } },
    {
      $group: {
        _id:          "$currency",
        totalEarned:  { $sum: "$amount" },
        paymentCount: { $sum: 1 },
      },
    },
    { $sort: { totalEarned: -1 } },
  ]);
};

const handleRazorpayWebhook = async (rawBody, signature) => {
  const webhookSecret = process.env.RAZORPAY_WEBHOOK_SECRET;
  if (!webhookSecret) {
    throw ApiError.badRequest("RAZORPAY_WEBHOOK_SECRET is not configured.");
  }
  if (!signature || !rawBody) {
    throw ApiError.badRequest("Missing Razorpay webhook signature or payload.");
  }

  const bodyStr = Buffer.isBuffer(rawBody) ? rawBody.toString("utf8") : JSON.stringify(rawBody);
  const expectedSignature = crypto
    .createHmac("sha256", webhookSecret)
    .update(bodyStr)
    .digest("hex");

  if (expectedSignature !== signature) {
    throw ApiError.unauthorized("Invalid Razorpay webhook signature.");
  }

  const event = typeof rawBody === "string" ? JSON.parse(rawBody) : Buffer.isBuffer(rawBody) ? JSON.parse(bodyStr) : rawBody;
  const eventType = event?.event;

  if (!["payment.captured", "order.paid"].includes(eventType)) {
    return { ignored: true, event: eventType };
  }

  const paymentEntity = event?.payload?.payment?.entity;
  if (!paymentEntity?.id) {
    return { ignored: true, reason: "Missing payment entity" };
  }

  const existing = await Payment.findOne({ transactionId: paymentEntity.id });
  if (existing) {
    return { duplicate: true, payment: existing };
  }

  const notes = paymentEntity.notes || {};
  const invoiceId = notes.invoiceId || null;
  const fallbackUserId = notes.userId || null;
  const paidAmount = Number(paymentEntity.amount || 0) / 100;
  const paidCurrency = (paymentEntity.currency || "INR").toUpperCase();

  const { paymentObj, inv } = await withTransaction(async (session) => {
    const sessionOpts = session ? { session } : {};
    let invoiceDoc = null;

    if (invoiceId) {
      invoiceDoc = await Invoice.findById(invoiceId, null, sessionOpts);
      if (invoiceDoc && invoiceDoc.status !== "paid") {
        invoiceDoc.status = "paid";
        invoiceDoc.paidAt = new Date();
        await invoiceDoc.save(sessionOpts);

        if (invoiceDoc.clientId) {
          await Client.findByIdAndUpdate(
            invoiceDoc.clientId,
            { $inc: { "stats.totalPaid": invoiceDoc.total } },
            sessionOpts
          ).catch(() => {});
        }
      }
    }

    const ownerId = invoiceDoc ? invoiceDoc.owner : fallbackUserId;
    if (!ownerId) {
      return { paymentObj: null, inv: invoiceDoc };
    }

    const created = await Payment.create(
      [
        {
          owner:         ownerId,
          clientId:      invoiceDoc ? invoiceDoc.clientId : undefined,
          projectId:     invoiceDoc ? invoiceDoc.projectId : undefined,
          invoiceId:     invoiceId || undefined,
          amount:        invoiceDoc ? invoiceDoc.total : paidAmount,
          currency:      invoiceDoc ? invoiceDoc.currency : paidCurrency,
          status:        "completed",
          paymentMethod: "razorpay",
          transactionId: paymentEntity.id,
          paidAt:        new Date(),
        },
      ],
      sessionOpts
    );

    return { paymentObj: created[0], inv: invoiceDoc };
  });

  if (inv) {
    try {
      const syncService = require("./sync.service");
      await syncService.onInvoicePaid(inv, inv.owner);
    } catch {}
  }

  return { processed: true, payment: paymentObj, invoice: inv };
};

module.exports = {
  createRazorpayOrder,
  verifyRazorpayPayment,
  handleRazorpayWebhook,
  createPayment,
  getPayments,
  getPaymentById,
  updatePayment,
  getEarningsSummary,
};
