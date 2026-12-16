const normalizeOrigin = (origin) => (origin ? origin.replace(/\/$/, "") : "");

const buildAllowedOrigins = () => {
  const envOrigins = (process.env.CORS_ORIGINS || "")
    .split(",")
    .map((s) => normalizeOrigin(s.trim()))
    .filter(Boolean);

  return new Set(
    [
      normalizeOrigin(process.env.CLIENT_URL),
      "https://skillora-gamma.vercel.app",
      "http://localhost:5173",
      "http://localhost:5174",
      "http://localhost:3000",
      "http://127.0.0.1:5173",
      ...envOrigins,
    ].filter(Boolean)
  );
};

const VERCEL_PREVIEW_RE = /^https:\/\/skillora-[a-z0-9-]+\.vercel\.app$/i;

const isOriginAllowed = (origin) => {
  if (!origin) return true; // Non-browser / same-origin / server-to-server requests
  const clean = normalizeOrigin(origin);
  const allowed = buildAllowedOrigins();
  if (allowed.has(clean)) return true;
  if (VERCEL_PREVIEW_RE.test(clean)) return true;
  return false;
};

const corsOriginValidator = (origin, callback) => {
  if (isOriginAllowed(origin)) {
    return callback(null, true);
  }
  return callback(null, false);
};

module.exports = {
  isOriginAllowed,
  corsOriginValidator,
};
