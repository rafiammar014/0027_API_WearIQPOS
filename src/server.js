const express = require('express');
const cors = require('cors');
require('dotenv').config();

const db = require('./config/db');
const authRoutes = require('./routes/authRoutes');
const categoryRoutes = require('./routes/categoryRoutes');
const productRoutes = require('./routes/productRoutes');
const transactionRoutes = require('./routes/transactionRoutes');
const aiRoutes = require('./routes/aiRoutes');
const dashboardRoutes = require('./routes/dashboardRoutes');
const userRoutes = require('./routes/userRoutes');

const app = express();

// Konfigurasi CORS allowlist (tetap izinkan request tanpa header Origin untuk klien Android/Postman/cURL)
const parseAllowedOrigins = () =>
  String(process.env.CORS_ORIGINS || '')
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);

const corsOptions = {
  origin: (origin, callback) => {
    if (!origin) {
      return callback(null, true);
    }
    const allowedOrigins = parseAllowedOrigins();
    if (allowedOrigins.includes(origin)) {
      return callback(null, true);
    }
    const err = new Error('Origin tidak diizinkan oleh kebijakan CORS.');
    err.status = 403;
    err.code = 'CORS_NOT_ALLOWED';
    return callback(err);
  },
  credentials: true,
};

// Middleware Global
app.use(cors(corsOptions));
app.use(express.json());

// Request Logger sederhana (tanpa query string agar parameter sensitif tidak tercatat)
app.use((req, res, next) => {
  console.log(`[${new Date().toISOString()}] ${req.method} ${req.path}`);
  next();
});

// Routing API
app.use('/api/auth', authRoutes);
app.use('/api/users', userRoutes);
app.use('/api/categories', categoryRoutes);
app.use('/api/products', productRoutes);
app.use('/api/transactions', transactionRoutes);
app.use('/api/dashboard', dashboardRoutes);
app.use('/api/ai-insights', aiRoutes);
app.use('/api/ai', aiRoutes);

// Health check endpoint (kontrak lama tidak diubah)
app.get('/', (req, res) => {
  res.json({
    status: 'online',
    app: 'WearIQ POS REST API Backend',
    version: '1.0.0',
    timestamp: new Date().toISOString(),
  });
});

// Health check dengan verifikasi konektivitas database (tanpa membocorkan detail internal)
app.get('/health', async (req, res) => {
  const timestamp = new Date().toISOString();
  try {
    await db.query('SELECT 1');
    return res.status(200).json({
      status: 'ok',
      database: 'ok',
      timestamp,
    });
  } catch (error) {
    console.error('[Health] Database check failed:', error.code || error.name);
    return res.status(503).json({
      status: 'error',
      database: 'error',
      timestamp,
    });
  }
});

// Global 404 handler
app.use((req, res) => {
  res.status(404).json({ message: `Endpoint ${req.method} ${req.path} tidak ditemukan.` });
});

// Global Error Handler
app.use((err, req, res, next) => {
  if (err && err.code === 'CORS_NOT_ALLOWED') {
    return res.status(403).json({ message: 'Origin tidak diizinkan oleh kebijakan CORS.' });
  }
  if (err && err.type === 'entity.parse.failed') {
    return res.status(400).json({ message: 'Format JSON pada request body tidak valid.' });
  }
  console.error('Unhandled server error:', err);
  return res.status(500).json({ message: 'Terjadi kesalahan internal server.' });
});

const PORT = parseInt(process.env.PORT || '8000', 10);

if (require.main === module) {
  db.ensureSchema().finally(() => {
    app.listen(PORT, '0.0.0.0', () => {
      console.log(`====================================================`);
      console.log(`🚀 WearIQ POS Server aktif pada: http://localhost:${PORT}`);
      console.log(`📱 Alamat untuk Android Emulator: http://10.0.2.2:${PORT}/api/`);
      console.log(`====================================================`);
    });
  });
}

module.exports = app;
