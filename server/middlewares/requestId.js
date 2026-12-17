const crypto = require("crypto");
const { AsyncLocalStorage } = require("async_hooks");

const requestContext = new AsyncLocalStorage();

const sanitizeRequestId = (val) => {
  if (typeof val !== "string") return null;
  const trimmed = val.trim();
  if (!trimmed || trimmed.length > 64) return null;
  if (!/^[a-zA-Z0-9._-]+$/.test(trimmed)) return null;
  return trimmed;
};

const getRequestId = () => requestContext.getStore()?.requestId || null;

const requestIdMiddleware = (req, res, next) => {
  const incoming = sanitizeRequestId(req.headers["x-request-id"]);
  const requestId = incoming || crypto.randomUUID();

  req.requestId = requestId;
  res.setHeader("X-Request-ID", requestId);

  requestContext.run({ requestId }, next);
};

module.exports = {
  requestIdMiddleware,
  getRequestId,
};
