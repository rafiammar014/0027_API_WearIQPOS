const jwt = require('jsonwebtoken');
const db = require('../config/db');
require('dotenv').config();

const getAccessSecret = () => (process.env.JWT_ACCESS_SECRET || '').trim();

if (!getAccessSecret()) {
  console.warn('[Auth] PERINGATAN: JWT_ACCESS_SECRET belum diatur di environment.');
}

const verifyToken = async (req, res, next) => {
  const accessSecret = getAccessSecret();
  if (!accessSecret) {
    console.error('[Auth] verifyToken gagal: JWT_ACCESS_SECRET belum diatur.');
    return res.status(500).json({ message: 'Konfigurasi autentikasi server belum lengkap.' });
  }

  const authHeader = req.headers['authorization'];
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return res.status(401).json({ message: 'Akses ditolak. Token autentikasi tidak ditemukan.' });
  }

  const token = authHeader.split(' ')[1];
  try {
    const decoded = jwt.verify(token, accessSecret);
    if (!decoded || decoded.id === undefined || decoded.id === null) {
      return res.status(401).json({ message: 'Token tidak valid atau telah kedaluwarsa.' });
    }

    const userResult = await db.query(
      'SELECT id, nama_lengkap, username, email, role, is_active FROM users WHERE id = $1',
      [decoded.id]
    );

    if (userResult.rows.length === 0) {
      return res.status(401).json({ message: 'Token tidak valid atau akun tidak ditemukan.' });
    }

    const user = userResult.rows[0];
    if (user.is_active === false) {
      return res.status(403).json({ message: 'Akun Anda telah dinonaktifkan oleh Owner.' });
    }

    req.user = {
      id: user.id.toString(),
      name: user.nama_lengkap,
      nama_lengkap: user.nama_lengkap,
      username: user.username,
      email: user.email,
      role: user.role,
    };

    next();
  } catch (error) {
    if (
      error.name === 'JsonWebTokenError' ||
      error.name === 'TokenExpiredError' ||
      error.name === 'NotBeforeError'
    ) {
      return res.status(401).json({ message: 'Token tidak valid atau telah kedaluwarsa.' });
    }
    console.error('[Auth] Error in verifyToken:', error);
    return res.status(500).json({ message: 'Terjadi kesalahan pada server saat verifikasi sesi.' });
  }
};

const requireRole = (allowedRoles = []) => (req, res, next) => {
  const userRole = req.user?.role?.toUpperCase();
  const normalizedAllowed = allowedRoles.map((r) => String(r).toUpperCase());
  if (!userRole || !normalizedAllowed.includes(userRole)) {
    return res.status(403).json({
      success: false,
      message: 'Akses ditolak. Fitur ini hanya diperuntukkan bagi Owner.',
    });
  }
  next();
};

const requireOwner = requireRole(['OWNER']);

module.exports = {
  verifyToken,
  requireOwner,
  requireRole,
};
