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

async function constraintExists(queryable, tableName, constraintName) {
  const res = await queryable.query(
    `SELECT 1
     FROM pg_constraint c
     JOIN pg_class t ON t.oid = c.conrelid
     WHERE t.relname = $1 AND c.conname = $2
     LIMIT 1`,
    [tableName, constraintName]
  );
  return res.rows.length > 0;
}

/**
 * Migrasi skema aman & terpusat yang dipakai bersama oleh startup server dan setupDatabase.js.
 */
async function runSchemaMigrations(queryable = pool) {
  // 1. Kolom soft-delete / aktif
  await queryable.query('ALTER TABLE users ADD COLUMN IF NOT EXISTS is_active BOOLEAN NOT NULL DEFAULT TRUE;');
  await queryable.query('ALTER TABLE product_variants ADD COLUMN IF NOT EXISTS is_active BOOLEAN NOT NULL DEFAULT TRUE;');

  // 2. Sinkronisasi constraint ukuran XS..XXL
  const sizeCheck = await queryable.query(
    `SELECT pg_get_constraintdef(c.oid) AS def
     FROM pg_constraint c
     JOIN pg_class t ON t.oid = c.conrelid
     WHERE t.relname = 'product_variants' AND c.conname = 'product_variants_ukuran_check'
     LIMIT 1`
  );
  const sizeDef = sizeCheck.rows[0]?.def || '';
  if (!sizeDef.includes("'XS'") || !sizeDef.includes("'XXL'")) {
    const invalidSize = await queryable.query(
      "SELECT 1 FROM product_variants WHERE ukuran NOT IN ('XS', 'S', 'M', 'L', 'XL', 'XXL') LIMIT 1"
    );
    if (invalidSize.rows.length === 0) {
      await queryable.query('ALTER TABLE product_variants DROP CONSTRAINT IF EXISTS product_variants_ukuran_check;');
      await queryable.query(
        "ALTER TABLE product_variants ADD CONSTRAINT product_variants_ukuran_check CHECK (ukuran IN ('XS', 'S', 'M', 'L', 'XL', 'XXL'));"
      );
    } else {
      console.warn('⚠️ Terdapat baris product_variants dengan ukuran di luar XS..XXL; constraint ukuran dilewati.');
    }
  }

  // 3. Constraint UNIQUE pada categories.nama_kategori (hanya ditambahkan bila tidak ada duplikat lama)
  if (!(await constraintExists(queryable, 'categories', 'categories_nama_kategori_key'))) {
    const dupCat = await queryable.query(
      'SELECT nama_kategori FROM categories GROUP BY nama_kategori HAVING COUNT(*) > 1 LIMIT 1'
    );
    if (dupCat.rows.length === 0) {
      await queryable.query(
        'ALTER TABLE categories ADD CONSTRAINT categories_nama_kategori_key UNIQUE (nama_kategori);'
      );
    } else {
      console.warn('⚠️ Ditemukan duplikat categories.nama_kategori; rapikan data terlebih dahulu sebelum menambah UNIQUE constraint.');
    }
  }

  // 4. CHECK constraint non-negatif pada product_variants
  const productChecks = [
    { name: 'product_variants_harga_modal_check', expr: 'harga_modal >= 0', invalidSql: 'harga_modal < 0' },
    { name: 'product_variants_harga_jual_check', expr: 'harga_jual >= 0', invalidSql: 'harga_jual < 0' },
    { name: 'product_variants_stok_check', expr: 'stok >= 0', invalidSql: 'stok < 0' },
    { name: 'product_variants_batas_stok_min_check', expr: 'batas_stok_min >= 0', invalidSql: 'batas_stok_min < 0' },
  ];
  for (const check of productChecks) {
    if (!(await constraintExists(queryable, 'product_variants', check.name))) {
      const bad = await queryable.query(`SELECT 1 FROM product_variants WHERE ${check.invalidSql} LIMIT 1`);
      if (bad.rows.length === 0) {
        await queryable.query(
          `ALTER TABLE product_variants ADD CONSTRAINT ${check.name} CHECK (${check.expr});`
        );
      } else {
        console.warn(`⚠️ Data product_variants tidak memenuhi ${check.expr}; constraint ${check.name} dilewati.`);
      }
    }
  }

  // 5. CHECK constraint tipe_insight pada ai_insight_logs
  if (!(await constraintExists(queryable, 'ai_insight_logs', 'ai_insight_logs_tipe_insight_check'))) {
    const badInsight = await queryable.query(
      "SELECT 1 FROM ai_insight_logs WHERE tipe_insight NOT IN ('RESTOCK_PREDICTION', 'BESTSELLER_TREND', 'REVENUE_SUMMARY') LIMIT 1"
    );
    if (badInsight.rows.length === 0) {
      await queryable.query(
        "ALTER TABLE ai_insight_logs ADD CONSTRAINT ai_insight_logs_tipe_insight_check CHECK (tipe_insight IN ('RESTOCK_PREDICTION', 'BESTSELLER_TREND', 'REVENUE_SUMMARY'));"
      );
    } else {
      console.warn('⚠️ Terdapat baris ai_insight_logs dengan tipe_insight tidak dikenal; constraint dilewati.');
    }
  }

  // 6. Indeks relasi & kolom filter utama
  await queryable.query('CREATE INDEX IF NOT EXISTS idx_product_variants_category_id ON product_variants(category_id);');
  await queryable.query('CREATE INDEX IF NOT EXISTS idx_product_variants_is_active ON product_variants(is_active);');
  await queryable.query('CREATE INDEX IF NOT EXISTS idx_transactions_created_at ON transactions(created_at);');
  await queryable.query('CREATE INDEX IF NOT EXISTS idx_transactions_user_id ON transactions(user_id);');
  await queryable.query('CREATE INDEX IF NOT EXISTS idx_transaction_items_transaction_id ON transaction_items(transaction_id);');
  await queryable.query('CREATE INDEX IF NOT EXISTS idx_transaction_items_variant_id ON transaction_items(variant_id);');
  await queryable.query('CREATE INDEX IF NOT EXISTS idx_ai_insight_logs_user_id ON ai_insight_logs(user_id);');
  await queryable.query('CREATE INDEX IF NOT EXISTS idx_ai_insight_logs_created_at ON ai_insight_logs(created_at);');
}

// Jalankan migrasi skema aman saat dipanggil oleh startup server (lazy & hanya sekali)
let schemaMigrationPromise = null;
const ensureSchema = () => {
  if (!schemaMigrationPromise) {
    schemaMigrationPromise = (async () => {
      try {
        await runSchemaMigrations(pool);
        console.log('✅ Verifikasi skema, constraint, dan indeks database selesai.');
      } catch (err) {
        console.error('❌ Migration error (ensureSchema):', err.message);
      }
    })();
  }
  return schemaMigrationPromise;
};

pool.on('error', (err) => {
  console.error('❌ Terjadi kesalahan pada pool PostgreSQL:', err.message);
});

module.exports = {
  query: (text, params) => pool.query(text, params),
  pool,
  runSchemaMigrations,
  ensureSchema,
};
