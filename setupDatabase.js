const { Client } = require('pg');
const bcrypt = require('bcryptjs');
const fs = require('fs');
const path = require('path');
require('dotenv').config();

const LEGACY_BROKEN_HASHES = {
  'owner@weariq.com': {
    brokenHash: '$2a$10$wNqMpvV3zW1W9.xS2ZkVOexzTcvq7L0L24dYf18y4fR6W9aT73OaO',
    password: 'owner123',
  },
  'kasir@weariq.com': {
    brokenHash: '$2a$10$gT9Ym/s1uL5uX6.gH5ZpNeA6Tevn1x0N35dZf29z5gS7X0bU84PbP',
    password: 'kasir123',
  },
};

async function repairLegacySeedPasswords(client) {
  for (const [email, entry] of Object.entries(LEGACY_BROKEN_HASHES)) {
    const res = await client.query('SELECT id, password_hash FROM users WHERE LOWER(email) = LOWER($1)', [email]);
    if (res.rows.length === 0) continue;
    const row = res.rows[0];
    if (row.password_hash === entry.brokenHash) {
      const validHash = await bcrypt.hash(entry.password, 10);
      await client.query('UPDATE users SET password_hash = $1 WHERE id = $2', [validHash, row.id]);
      console.log(`🔧 Hash password bawaan lama untuk '${email}' diperbarui ke hash bcrypt valid.`);
    }
  }
}

async function setup() {
  const user = process.env.DB_USER || 'postgres';
  const password = process.env.DB_PASSWORD || '';
  const host = process.env.DB_HOST || 'localhost';
  const port = parseInt(process.env.DB_PORT || '5432', 10);
  const targetDb = process.env.DB_NAME || 'weariq_pos_db';

  console.log(`Menghubungkan ke PostgreSQL sebagai user '${user}'...`);

  // 1. Hubungkan ke database default 'postgres' untuk membuat database target
  const adminClient = new Client({
    user,
    password,
    host,
    port,
    database: 'postgres',
  });

  try {
    await adminClient.connect();
    console.log('✅ Berhasil terhubung ke server PostgreSQL.');

    const checkDb = await adminClient.query(
      'SELECT 1 FROM pg_database WHERE datname = $1',
      [targetDb]
    );

    if (checkDb.rows.length === 0) {
      console.log(`Membuat database '${targetDb}'...`);
      await adminClient.query(`CREATE DATABASE "${targetDb}"`);
      console.log(`✅ Database '${targetDb}' berhasil dibuat!`);
    } else {
      console.log(`ℹ️ Database '${targetDb}' sudah ada.`);
    }
  } catch (err) {
    console.error('❌ Gagal memeriksa/membuat database:', err.message);
    process.exit(1);
  } finally {
    await adminClient.end();
  }

  // 2. Hubungkan ke database target dan jalankan init.sql + migrasi skema terpusat
  console.log(`Menghubungkan ke database '${targetDb}' untuk menjalankan skrip tabel...`);
  const appClient = new Client({
    user,
    password,
    host,
    port,
    database: targetDb,
  });

  try {
    await appClient.connect();

    // Gunakan helper migrasi skema yang sama dengan runtime server (config/db.js)
    const { runSchemaMigrations } = require('./src/config/db');
    const sqlPath = path.join(__dirname, 'db', 'init.sql');
    const sqlContent = fs.readFileSync(sqlPath, 'utf8');

    console.log('Mengeksekusi berkas init.sql...');
    await appClient.query(sqlContent);

    console.log('Menjalankan migrasi skema terpusat...');
    await runSchemaMigrations(appClient);

    await repairLegacySeedPasswords(appClient);

    console.log(`✅ Semua tabel, constraint, indeks, dan data awal berhasil disiapkan di database '${targetDb}'!`);
  } catch (err) {
    console.error('❌ Gagal mengeksekusi init.sql:', err.message);
    process.exit(1);
  } finally {
    await appClient.end();
  }

  console.log('🎉 Setup Database Selesai 100%!');
}

setup();
