const mongoose = require("mongoose");
const logger = require("./logger");

const isReplicaSetUnsupported = (err) => {
  const msg = err?.message || "";
  return (
    msg.includes("Transaction numbers are only allowed on a replica set member") ||
    msg.includes("Sessions are not supported") ||
    msg.includes("does not support retryable writes")
  );
};

/**
 * Execute a callback inside a MongoDB ACID transaction when supported (Atlas / replica set).
 * Falls back to non-transactional execution on standalone local MongoDB instances.
 */
const withTransaction = async (work) => {
  if (typeof mongoose.startSession !== "function") {
    return work(null);
  }

  let session;
  try {
    session = await mongoose.startSession();
  } catch {
    return work(null);
  }

  try {
    let result;
    await session.withTransaction(async () => {
      result = await work(session);
    });
    return result;
  } catch (err) {
    if (isReplicaSetUnsupported(err)) {
      logger.warn("MongoDB standalone detected — running operation without replica-set transaction");
      return work(null);
    }
    throw err;
  } finally {
    await session.endSession().catch(() => {});
  }
};

module.exports = withTransaction;
