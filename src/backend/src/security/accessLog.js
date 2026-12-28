// Request log line, kept minimal (BE-08). AI assistant routes carry attempt,
// conversation and message ids; for them the line keeps only the route shape,
// status and duration, without IP or browser, so access logs cannot be joined back
// to who asked the assistant what and when. Query strings are never logged.
const AI_PATH = /^\/api\/lab-attempts\/[^/]+\/ai(?:\/|$)/;
const IDS = /\/(?:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|\d+)(?=\/|$)/gi;

function accessLogEntry(req, statusCode, durationMs, now = new Date()) {
  // originalUrl: inside mounted routers req.path is relative. Query string dropped.
  const path = String(req.originalUrl || req.path || '').split('?')[0];
  const base = {
    timestamp: now.toISOString(),
    method: req.method,
    statusCode,
    duration: `${durationMs}ms`,
  };
  if (AI_PATH.test(path)) return { ...base, path: path.replace(IDS, '/:id') };
  return { ...base, path, ip: req.ip, userAgent: req.get?.('user-agent') };
}

module.exports = { accessLogEntry };
