const jwt = require('jsonwebtoken');
require('dotenv').config();

const ACCESS_SECRET = process.env.JWT_ACCESS_SECRET || process.env.JWT_SECRET || 'weariq_pos_super_secret_jwt_access_token_key_2026';

const verifyToken = (req, res, next) => {
  const authHeader = req.headers['authorization'];
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return res.status(401).json({ message: 'Akses ditolak. Token autentikasi tidak ditemukan.' });
  }

  const token = authHeader.split(' ')[1];
  try {
    const decoded = jwt.verify(token, ACCESS_SECRET);
    req.user = decoded; // { id, email, role }
    next();
  } catch (error) {
    return res.status(401).json({ message: 'Token tidak valid atau telah kedaluwarsa.', error: error.message });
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
