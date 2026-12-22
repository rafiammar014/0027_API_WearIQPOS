const { rateLimit } = require('express-rate-limit');

const parseLimit = (rawValue, fallback) => {
  const parsed = parseInt(rawValue || '', 10);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
};

const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: parseLimit(process.env.AUTH_RATE_LIMIT_MAX, 30),
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    message: 'Terlalu banyak percobaan autentikasi. Silakan coba lagi dalam beberapa menit.',
  },
});

const aiGenerateLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: parseLimit(process.env.AI_RATE_LIMIT_MAX, 15),
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    success: false,
    message: 'Terlalu banyak permintaan analisis AI. Silakan tunggu sebentar sebelum mencoba lagi.',
    data: null,
  },
});

module.exports = {
  authLimiter,
  aiGenerateLimiter,
};
