const { Pool } = require('pg');
require('dotenv').config();

const pool = new Pool({
  host: process.env.DB_HOST || 'localhost',
  port: parseInt(process.env.DB_PORT || '5432', 10),
  user: process.env.DB_USER || 'postgres',
  password: process.env.DB_PASSWORD || '',
  database: process.env.DB_NAME || 'weariq_pos_db',
});

pool.on('connect', () => {
  console.log('✅ Terhubung ke database PostgreSQL');
});

// Jalankan migrasi skema aman saat startup untuk memastikan kolom wajib tersedia di database eksisting
const schemaMigrationPromise = (async () => {
  try {
    await pool.query('ALTER TABLE users ADD COLUMN IF NOT EXISTS is_active BOOLEAN NOT NULL DEFAULT TRUE;');
    await pool.query('ALTER TABLE product_variants ADD COLUMN IF NOT EXISTS is_active BOOLEAN DEFAULT TRUE;');
    console.log('✅ Verifikasi kolom skema database selesai (users.is_active & product_variants.is_active).');
  } catch (err) {
    console.error('❌ Migration error (ensureSchema):', err.message);
  }
})();

pool.on('error', (err) => {
  console.error('❌ Terjadi kesalahan pada pool PostgreSQL:', err.message);
});

module.exports = {
  query: (text, params) => pool.query(text, params),
  pool,
  ensureSchema: () => schemaMigrationPromise,
};
