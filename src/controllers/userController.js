const db = require('../config/db');
const bcrypt = require('bcryptjs');
const { EMAIL_PATTERN, parsePositiveInt } = require('../utils/validators');

const roles = ['OWNER', 'KASIR'];
const publicColumns = 'id, nama_lengkap, username, email, role, is_active, created_at';

const envelope = (success, message, data = null) => ({ success, message, data });
const normalize = (value) => (typeof value === 'string' ? value.trim() : value);

const mapUserRow = (row) => ({
  id: String(row.id),
  name: row.nama_lengkap,
  nama_lengkap: row.nama_lengkap,
  username: row.username,
  email: row.email,
  role: row.role,
  is_active: row.is_active !== false,
  created_at: row.created_at,
});

function validate(payload, partial = false) {
  const required = ['nama_lengkap', 'username', 'email', 'role'];
  if (!partial && required.some((key) => !normalize(payload[key]))) {
    return 'Nama lengkap, username, email, dan role wajib diisi.';
  }
  if (payload.nama_lengkap !== undefined && !normalize(payload.nama_lengkap)) {
    return 'Nama lengkap tidak boleh kosong.';
  }
  if (payload.username !== undefined) {
    const uname = normalize(payload.username);
    if (typeof uname !== 'string' || !uname || uname.length < 3) {
      return 'Username minimal 3 karakter.';
    }
    if (/\s/.test(uname)) {
      return 'Username tidak boleh mengandung spasi.';
    }
  }
  if (payload.email !== undefined) {
    const email = normalize(payload.email);
    if (typeof email !== 'string' || !EMAIL_PATTERN.test(email)) {
      return 'Format email tidak valid.';
    }
  }
  if (payload.role !== undefined && !roles.includes(payload.role)) {
    return 'Role hanya boleh OWNER atau KASIR.';
  }
  if (payload.password !== undefined && payload.password !== null && payload.password !== '') {
    if (typeof payload.password !== 'string' || payload.password.length < 6) {
      return 'Password minimal 6 karakter.';
    }
  }
  if (payload.is_active !== undefined && typeof payload.is_active !== 'boolean') {
    return 'Status aktif harus berupa boolean.';
  }
  return null;
}

exports.getUsers = async (req, res) => {
  try {
    const { search, role, include_inactive } = req.query;
    const params = [];
    const where = [];
    if (include_inactive !== 'true') where.push('COALESCE(is_active, TRUE) = TRUE');
    if (typeof search === 'string' && search.trim()) {
      params.push(`%${search.trim()}%`);
      where.push(`(nama_lengkap ILIKE $${params.length} OR username ILIKE $${params.length} OR email ILIKE $${params.length})`);
    }
    if (role && roles.includes(role)) {
      params.push(role);
      where.push(`role = $${params.length}`);
    }
    const result = await db.query(
      `SELECT ${publicColumns} FROM users ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY is_active DESC, created_at DESC`,
      params
    );
    return res.json(envelope(true, 'Daftar pengguna berhasil dimuat.', result.rows.map(mapUserRow)));
  } catch (error) {
    console.error('[Users] Error in getUsers:', error);
    return res.status(500).json(envelope(false, 'Gagal memuat daftar pengguna.'));
  }
};

exports.createUser = async (req, res) => {
  try {
    const body = { ...(req.body || {}) };
    const validation = validate(body);
    if (validation || typeof body.password !== 'string' || body.password.length < 6) {
      return res.status(400).json(envelope(false, validation || 'Password wajib diisi dan minimal 6 karakter.'));
    }
    const cleanUsername = body.username.trim();
    const cleanEmail = body.email.trim();
    const duplicate = await db.query(
      'SELECT id FROM users WHERE LOWER(username) = LOWER($1) OR LOWER(email) = LOWER($2)',
      [cleanUsername, cleanEmail]
    );
    if (duplicate.rows.length) {
      return res.status(409).json(envelope(false, 'Username atau email sudah terdaftar.'));
    }
    const hash = await bcrypt.hash(body.password, 10);
    const result = await db.query(
      `INSERT INTO users (nama_lengkap, username, email, password_hash, role) VALUES ($1,$2,$3,$4,$5) RETURNING ${publicColumns}`,
      [body.nama_lengkap.trim(), cleanUsername, cleanEmail, hash, body.role]
    );
    return res.status(201).json(envelope(true, 'Staf berhasil ditambahkan.', mapUserRow(result.rows[0])));
  } catch (error) {
    if (error.code === '23505') {
      return res.status(409).json(envelope(false, 'Username atau email sudah terdaftar.'));
    }
    console.error('[Users] Error in createUser:', error);
    return res.status(500).json(envelope(false, 'Gagal menambahkan staf.'));
  }
};

exports.updateUser = async (req, res) => {
  try {
    const id = parsePositiveInt(req.params.id);
    if (!id) {
      return res.status(400).json(envelope(false, 'ID pengguna tidak valid.'));
    }
    const body = { ...(req.body || {}) };
    const validation = validate(body, true);
    if (validation) return res.status(400).json(envelope(false, validation));
    if (String(req.user.id) === String(id) && (body.is_active === false || body.role === 'KASIR')) {
      return res.status(400).json(envelope(false, 'Anda tidak dapat menonaktifkan atau menurunkan role akun sendiri.'));
    }
    const existing = await db.query('SELECT * FROM users WHERE id = $1', [id]);
    if (!existing.rows.length) return res.status(404).json(envelope(false, 'Pengguna tidak ditemukan.'));
    const user = existing.rows[0];
    const fullName = body.nama_lengkap !== undefined ? body.nama_lengkap.trim() : user.nama_lengkap;
    const username = body.username !== undefined ? body.username.trim() : user.username;
    const email = body.email !== undefined ? body.email.trim() : user.email;
    const duplicate = await db.query(
      'SELECT id FROM users WHERE (LOWER(username) = LOWER($1) OR LOWER(email) = LOWER($2)) AND id <> $3',
      [username, email, id]
    );
    if (duplicate.rows.length) {
      return res.status(409).json(envelope(false, 'Username atau email sudah digunakan pengguna lain.'));
    }
    const hash = typeof body.password === 'string' && body.password
      ? await bcrypt.hash(body.password, 10)
      : user.password_hash;
    const nextIsActive = body.is_active ?? user.is_active;
    const nextRefreshToken = nextIsActive === false ? null : user.refresh_token;
    const result = await db.query(
      `UPDATE users SET nama_lengkap=$1, username=$2, email=$3, role=$4, is_active=$5, password_hash=$6, refresh_token=$7 WHERE id=$8 RETURNING ${publicColumns}`,
      [fullName, username, email, body.role ?? user.role, nextIsActive, hash, nextRefreshToken, id]
    );
    return res.json(envelope(true, 'Data staf berhasil diperbarui.', mapUserRow(result.rows[0])));
  } catch (error) {
    if (error.code === '23505') {
      return res.status(409).json(envelope(false, 'Username atau email sudah digunakan pengguna lain.'));
    }
    console.error('[Users] Error in updateUser:', error);
    return res.status(500).json(envelope(false, 'Gagal memperbarui staf.'));
  }
};

exports.deleteUser = async (req, res) => {
  try {
    const id = parsePositiveInt(req.params.id);
    if (!id) {
      return res.status(400).json(envelope(false, 'ID pengguna tidak valid.'));
    }
    if (String(req.user.id) === String(id)) {
      return res.status(400).json(envelope(false, 'Tidak dapat menghapus akun Anda sendiri yang sedang aktif login.'));
    }
    const exists = await db.query('SELECT id FROM users WHERE id=$1', [id]);
    if (!exists.rows.length) return res.status(404).json(envelope(false, 'Pengguna tidak ditemukan.'));
    const history = await db.query(
      'SELECT EXISTS (SELECT 1 FROM transactions WHERE user_id=$1) OR EXISTS (SELECT 1 FROM ai_insight_logs WHERE user_id=$1) AS used',
      [id]
    );
    if (history.rows[0].used) {
      await db.query('UPDATE users SET is_active=FALSE, refresh_token=NULL WHERE id=$1', [id]);
      return res.json(envelope(true, 'Akun dinonaktifkan untuk menjaga integritas riwayat transaksi.'));
    }
    await db.query('DELETE FROM users WHERE id=$1', [id]);
    return res.json(envelope(true, 'Akun staf berhasil dihapus.'));
  } catch (error) {
    console.error('[Users] Error in deleteUser:', error);
    return res.status(500).json(envelope(false, 'Gagal menghapus staf.'));
  }
};
