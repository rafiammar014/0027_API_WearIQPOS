-- ====================================================================
-- DATABASE INITIALIZATION SCRIPT: WearIQ POS
-- PostgreSQL 14+ Compatible
-- ====================================================================

-- 1. Tabel Users
CREATE TABLE IF NOT EXISTS users (
    id SERIAL PRIMARY KEY,
    nama_lengkap VARCHAR(100) NOT NULL,
    username VARCHAR(50) UNIQUE NOT NULL,
    email VARCHAR(100) UNIQUE NOT NULL,
    password_hash TEXT NOT NULL,
    role VARCHAR(20) NOT NULL CHECK (role IN ('OWNER', 'KASIR')),
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    refresh_token TEXT,
    created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
);

-- 2. Tabel Categories
CREATE TABLE IF NOT EXISTS categories (
    id SERIAL PRIMARY KEY,
    nama_kategori VARCHAR(100) UNIQUE NOT NULL,
    deskripsi TEXT,
    created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
);

-- 3. Tabel Product Variants
CREATE TABLE IF NOT EXISTS product_variants (
    id SERIAL PRIMARY KEY,
    category_id INT NOT NULL REFERENCES categories(id) ON DELETE RESTRICT,
    kode_sku VARCHAR(50) UNIQUE NOT NULL,
    nama_produk VARCHAR(150) NOT NULL,
    ukuran VARCHAR(10) NOT NULL CHECK (ukuran IN ('XS', 'S', 'M', 'L', 'XL', 'XXL')),
    warna VARCHAR(50) NOT NULL,
    harga_modal NUMERIC(12,2) NOT NULL DEFAULT 0 CHECK (harga_modal >= 0),
    harga_jual NUMERIC(12,2) NOT NULL DEFAULT 0 CHECK (harga_jual >= 0),
    stok INT NOT NULL DEFAULT 0 CHECK (stok >= 0),
    batas_stok_min INT NOT NULL DEFAULT 5 CHECK (batas_stok_min >= 0),
    local_image_uri TEXT,
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    updated_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
);

-- 4. Tabel Transactions
CREATE TABLE IF NOT EXISTS transactions (
    id SERIAL PRIMARY KEY,
    kode_invoice VARCHAR(50) UNIQUE NOT NULL,
    user_id INT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
    nama_pelanggan VARCHAR(100) DEFAULT 'Pelanggan Umum',
    total_item INT NOT NULL DEFAULT 0 CHECK (total_item >= 0),
    total_harga NUMERIC(12,2) NOT NULL DEFAULT 0 CHECK (total_harga >= 0),
    metode_pembayaran VARCHAR(30) NOT NULL CHECK (metode_pembayaran IN ('TUNAI', 'QRIS', 'DEBIT')),
    uang_bayar NUMERIC(12,2) NOT NULL DEFAULT 0 CHECK (uang_bayar >= 0),
    kembalian NUMERIC(12,2) NOT NULL DEFAULT 0 CHECK (kembalian >= 0),
    catatan TEXT,
    created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
);

-- 5. Tabel Transaction Items
CREATE TABLE IF NOT EXISTS transaction_items (
    id SERIAL PRIMARY KEY,
    transaction_id INT NOT NULL REFERENCES transactions(id) ON DELETE CASCADE,
    variant_id INT NOT NULL REFERENCES product_variants(id) ON DELETE RESTRICT,
    qty INT NOT NULL DEFAULT 1 CHECK (qty > 0),
    harga_satuan NUMERIC(12,2) NOT NULL DEFAULT 0 CHECK (harga_satuan >= 0),
    subtotal NUMERIC(12,2) NOT NULL DEFAULT 0 CHECK (subtotal >= 0)
);

-- 6. Tabel AI Insight Logs
CREATE TABLE IF NOT EXISTS ai_insight_logs (
    id SERIAL PRIMARY KEY,
    user_id INT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
    tipe_insight VARCHAR(50) NOT NULL CHECK (tipe_insight IN ('RESTOCK_PREDICTION', 'BESTSELLER_TREND', 'REVENUE_SUMMARY')),
    judul_insight VARCHAR(150) NOT NULL,
    konteks_data_json JSONB NOT NULL,
    hasil_analisis_ai TEXT NOT NULL,
    catatan_owner TEXT,
    created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
);

-- Pastikan kolom is_active tersedia pada database lama sebelum membuat indeks/seed
ALTER TABLE users ADD COLUMN IF NOT EXISTS is_active BOOLEAN NOT NULL DEFAULT TRUE;
ALTER TABLE product_variants ADD COLUMN IF NOT EXISTS is_active BOOLEAN NOT NULL DEFAULT TRUE;

-- ====================================================================
-- INDEKS RELASI & FILTER UTAMA
-- ====================================================================
CREATE INDEX IF NOT EXISTS idx_product_variants_category_id ON product_variants(category_id);
CREATE INDEX IF NOT EXISTS idx_product_variants_is_active ON product_variants(is_active);
CREATE INDEX IF NOT EXISTS idx_transactions_created_at ON transactions(created_at);
CREATE INDEX IF NOT EXISTS idx_transactions_user_id ON transactions(user_id);
CREATE INDEX IF NOT EXISTS idx_transaction_items_transaction_id ON transaction_items(transaction_id);
CREATE INDEX IF NOT EXISTS idx_transaction_items_variant_id ON transaction_items(variant_id);
CREATE INDEX IF NOT EXISTS idx_ai_insight_logs_user_id ON ai_insight_logs(user_id);
CREATE INDEX IF NOT EXISTS idx_ai_insight_logs_created_at ON ai_insight_logs(created_at);

-- ====================================================================
-- SEED DATA AWAL (DEFAULT ACCOUNTS & SAMPLE DATA)
-- Password default: "owner123" dan "kasir123" (hash bcrypt terverifikasi)
-- ====================================================================

-- Akun Default:
-- 1. Owner: owner@weariq.com / owner123
-- 2. Kasir: kasir@weariq.com / kasir123
INSERT INTO users (nama_lengkap, username, email, password_hash, role, is_active)
VALUES
('Budi Owner', 'owner_budi', 'owner@weariq.com', '$2b$10$OftroMiLNW.2U23LNwoBE.tSDUKT6IPtMRAwTz6rTHd0rqGe3ODsS', 'OWNER', TRUE),
('Siti Kasir', 'kasir_siti', 'kasir@weariq.com', '$2b$10$HtQzmU4Pn8YYoxWRiwAKT.QGRd2lCyv7MT8uqq4hlggaKR7FwfJ1O', 'KASIR', TRUE)
ON CONFLICT (email) DO NOTHING;

-- Kategori Busana Awal (idempoten, aman dijalankan ulang pada database lama maupun baru)
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_constraint c
        JOIN pg_class t ON t.oid = c.conrelid
        WHERE t.relname = 'categories' AND c.conname = 'categories_nama_kategori_key'
    ) AND NOT EXISTS (
        SELECT 1 FROM categories GROUP BY nama_kategori HAVING COUNT(*) > 1
    ) THEN
        ALTER TABLE categories ADD CONSTRAINT categories_nama_kategori_key UNIQUE (nama_kategori);
    END IF;
END $$;

INSERT INTO categories (nama_kategori, deskripsi)
SELECT v.nama_kategori, v.deskripsi
FROM (VALUES
    ('Kaos & T-Shirt', 'Koleksi kaos polos combed 24s dan 30s premium'),
    ('Kemeja', 'Kemeja formal, kasual flanel, dan oxford shirt'),
    ('Celana Chino & Jeans', 'Celana panjang chino slim fit dan denim casual'),
    ('Outerwear & Jaket', 'Hoodie zipper, sweater crewneck, dan coach jacket')
) AS v(nama_kategori, deskripsi)
WHERE NOT EXISTS (
    SELECT 1 FROM categories c WHERE c.nama_kategori = v.nama_kategori
);

-- Varian Produk Awal
INSERT INTO product_variants (category_id, kode_sku, nama_produk, ukuran, warna, harga_modal, harga_jual, stok, batas_stok_min, is_active)
VALUES
((SELECT id FROM categories WHERE nama_kategori = 'Kaos & T-Shirt' LIMIT 1), 'TSH-BLK-L', 'Kaos Polos Combed 24s Hitam', 'L', 'Hitam Solid', 45000, 89000, 25, 5, TRUE),
((SELECT id FROM categories WHERE nama_kategori = 'Kaos & T-Shirt' LIMIT 1), 'TSH-WHT-M', 'Kaos Polos Combed 24s Putih', 'M', 'Putih Cerah', 45000, 89000, 4, 5, TRUE),
((SELECT id FROM categories WHERE nama_kategori = 'Kemeja' LIMIT 1), 'KMJ-NVY-XL', 'Kemeja Oxford Button Down Navy', 'XL', 'Navy Blue', 85000, 169000, 15, 3, TRUE),
((SELECT id FROM categories WHERE nama_kategori = 'Celana Chino & Jeans' LIMIT 1), 'CHN-KHK-32', 'Celana Chino Slim Fit Khaki', 'L', 'Khaki', 95000, 189000, 8, 4, TRUE),
((SELECT id FROM categories WHERE nama_kategori = 'Outerwear & Jaket' LIMIT 1), 'HD-GRY-L', 'Hoodie Fleece Heavyweight Abu', 'L', 'Abu Misty', 110000, 229000, 2, 5, TRUE)
ON CONFLICT (kode_sku) DO NOTHING;
