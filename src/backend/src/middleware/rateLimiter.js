const { rateLimit, ipKeyGenerator } = require('express-rate-limit');
const { PostgresRateLimitStore } = require('./rateLimitStore');

// OPS-04: every limiter counts in PostgreSQL, so two backend replicas share one window
// for the same user or address instead of each granting the full limit.
// A store error lets the request through: the route itself needs the same database, and a
// limiter must not turn a short database blip into a lockout.
const limiter = (prefix, options) =>
  rateLimit({
    store: new PostgresRateLimitStore({ prefix }),
    passOnStoreError: true,
    standardHeaders: true,
    legacyHeaders: false,
    ...options,
  });

const AUTH_WINDOW_MS = 15 * 60 * 1000;
const TOO_MANY_TRIES = {
  code: 'AUTH_RATE_LIMITED',
  message: 'Quá nhiều lần thử. Vui lòng thử lại sau 15 phút.',
};
const TOO_MANY_RESETS = {
  message: 'Bạn đã yêu cầu đặt lại mật khẩu quá nhiều lần. Vui lòng thử lại sau 1 giờ.',
};

/**
 * Giới hạn theo địa chỉ cho Đăng nhập, Đăng ký và Google.
 * Cả lớp học thường đi ra Internet qua một địa chỉ, nên mức này đủ cho khoảng 50 học viên
 * cùng đăng ký và đăng nhập vài lần trong 15 phút. Chống dò mật khẩu nằm ở loginAccountLimiter.
 */
const authLimiter = limiter('auth-ip', {
  windowMs: AUTH_WINDOW_MS,
  limit: 200,
  message: TOO_MANY_TRIES,
});

const accountKey = (req) => {
  const email =
    typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : 'no-email';
  return `${ipKeyGenerator(req.ip)}|${email}`;
};

/**
 * Chống dò mật khẩu: tối đa 10 lần đăng nhập mỗi 15 phút cho một tài khoản từ một địa chỉ.
 * Học viên khác cùng wifi không bị ảnh hưởng vì mỗi tài khoản có bộ đếm riêng.
 */
const loginAccountLimiter = limiter('login-account', {
  windowMs: AUTH_WINDOW_MS,
  limit: 10,
  keyGenerator: accountKey,
  message: TOO_MANY_TRIES,
});

/**
 * Limiter cho tính năng Quên mật khẩu.
 * Ngăn chặn spam email: 3 yêu cầu mỗi giờ cho một email từ một địa chỉ, 30 cho cả địa chỉ.
 */
const forgotPasswordLimiter = [
  limiter('forgot-ip', { windowMs: 60 * 60 * 1000, limit: 30, message: TOO_MANY_RESETS }),
  limiter('forgot-account', {
    windowMs: 60 * 60 * 1000,
    limit: 3,
    keyGenerator: accountKey,
    message: TOO_MANY_RESETS,
  }),
];

/**
 * Limiter cho việc nộp bài thi
 * Ngăn chặn gửi dữ liệu rác liên tục
 */
const examSubmitLimiter = limiter('exam-submit', {
  keyGenerator: (req) => String(req.user.id),
  windowMs: 5 * 60 * 1000, // 5 phút
  limit: 5, // Tối đa 5 lần nộp mỗi người (đề phòng lỗi mạng nộp lại)
  message: {
    message: 'Thao tác quá nhanh. Vui lòng đợi một lát trước khi nộp bài tiếp theo.',
  },
});

const cliCommandLimiter = limiter('cli-command', {
  keyGenerator: (req) => String(req.user.id),
  windowMs: 60 * 1000,
  limit: 120,
  message: {
    code: 'CLI_RATE_LIMITED',
    message: 'Bạn đang gửi lệnh quá nhanh. Vui lòng đợi một lát.',
  },
});

const learningProgressLimiter = limiter('learning-progress', {
  windowMs: 60 * 1000,
  limit: 120,
  // Mounted after verifyToken; isolate users sharing a classroom's public IP.
  keyGenerator: (req) => String(req.user.id),
  message: {
    code: 'PROGRESS_RATE_LIMITED',
    message: 'Bạn đang lưu tiến độ quá nhanh. Vui lòng đợi một lát.',
  },
});

module.exports = {
  authLimiter,
  loginAccountLimiter,
  forgotPasswordLimiter,
  examSubmitLimiter,
  cliCommandLimiter,
  learningProgressLimiter,
};
