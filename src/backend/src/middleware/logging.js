/**
 * Middleware: Logging
 * PURPOSE: Log HTTP requests and admin actions
 */

const { getPrisma } = require('../config/database');
const { accessLogEntry } = require('../security/accessLog');
const prisma = getPrisma();

const requestLogger = (req, res, next) => {
  const start = Date.now();

  res.on('finish', () => {
    // AI assistant routes are logged without ids, IP or browser (BE-08).
    const log = accessLogEntry(req, res.statusCode, Date.now() - start);
    // Chỉ log console để tránh làm nặng DB với request thông thường
    console.log('[REQUEST LOG]', JSON.stringify(log));
  });

  next();
};

/**
 * Ghi log hành động admin vào Database
 */
const adminActionLogger = async (action, adminId, details, targetTable = '', targetId = null) => {
  try {
    const logData = {
      action,
      adminId: parseInt(adminId),
      details: typeof details === 'string' ? details : JSON.stringify(details),
      targetTable,
      targetId: targetId ? String(targetId) : null,
      ipAddress: '',
    };

    const newLog = await prisma.adminLog.create({
      data: logData,
    });

    console.log('[ADMIN ACTION LOG SAVED]', newLog.id);
    return newLog;
  } catch (error) {
    console.error('[ADMIN ACTION LOG ERROR]', error.message);
  }
};

module.exports = { requestLogger, adminActionLogger };
