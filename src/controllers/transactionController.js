const db = require('../config/db');
const {
  VALID_PAYMENT_METHODS,
  roundMoney,
  parsePositiveInt,
  parseNonNegativeNumber,
} = require('../utils/validators');

const safeRollback = async (client) => {
  try {
    await client.query('ROLLBACK');
  } catch (_) {
    // Abaikan error rollback jika transaksi sudah tidak aktif
  }
};

exports.getTransactions = async (req, res) => {
  try {
    const { q } = req.query;
    let queryText = `
      SELECT t.*, u.nama_lengkap as cashier_name
      FROM transactions t
      JOIN users u ON t.user_id = u.id
      WHERE 1=1
    `;
    const params = [];

    if (q) {
      params.push(`%${q}%`);
      queryText += ` AND (t.kode_invoice ILIKE $${params.length} OR t.nama_pelanggan ILIKE $${params.length})`;
    }

    queryText += ' ORDER BY t.created_at DESC';

    const txResult = await db.query(queryText, params);
    const txIds = txResult.rows.map((row) => row.id);
    const itemsByTx = new Map();

    if (txIds.length > 0) {
      const itemsResult = await db.query(
        `SELECT ti.*, pv.nama_produk
         FROM transaction_items ti
         JOIN product_variants pv ON ti.variant_id = pv.id
         WHERE ti.transaction_id = ANY($1::int[])
         ORDER BY ti.id ASC`,
        [txIds]
      );

      for (const item of itemsResult.rows) {
        const list = itemsByTx.get(item.transaction_id) || [];
        list.push({
          variant_id: item.variant_id.toString(),
          product_name: item.nama_produk,
          quantity: item.qty,
          unit_price: parseFloat(item.harga_satuan),
          subtotal: parseFloat(item.subtotal),
        });
        itemsByTx.set(item.transaction_id, list);
      }
    }

    const transactions = txResult.rows.map((row) => ({
      id: row.id.toString(),
      invoice_number: row.kode_invoice,
      cashier_id: row.user_id.toString(),
      cashier_name: row.cashier_name,
      customer_name: row.nama_pelanggan,
      total_amount: parseFloat(row.total_harga),
      payment_method: row.metode_pembayaran,
      amount_paid: parseFloat(row.uang_bayar || 0),
      change: parseFloat(row.kembalian || 0),
      note: row.catatan || '',
      created_at: row.created_at,
      items: itemsByTx.get(row.id) || [],
    }));

    return res.json(transactions);
  } catch (error) {
    console.error('Error in getTransactions:', error);
    return res.status(500).json({ message: 'Gagal memuat transaksi.' });
  }
};

exports.createTransaction = async (req, res) => {
  const body = req.body || {};
  const {
    customer_name,
    payment_method,
    amount_paid,
    note,
    items,
  } = body;

  // Selalu gunakan identitas kasir dari token JWT (abaikan cashier_id & invoice_number dari body)
  const userId = parsePositiveInt(req.user?.id);
  if (!userId) {
    return res.status(401).json({ message: 'Sesi pengguna tidak valid.' });
  }

  const payMethod = String(payment_method || 'TUNAI').trim().toUpperCase();
  if (!VALID_PAYMENT_METHODS.includes(payMethod)) {
    return res.status(400).json({
      message: 'Metode pembayaran hanya boleh TUNAI, QRIS, atau DEBIT.',
    });
  }

  if (!Array.isArray(items) || items.length === 0) {
    return res.status(400).json({ message: 'Keranjang belanja tidak boleh kosong.' });
  }

  // Validasi dan gabungkan kuantitas untuk variant_id duplikat sebelum mengunci baris DB
  const aggregatedMap = new Map();
  for (const rawItem of items) {
    const variantId = parsePositiveInt(rawItem?.variant_id);
    const qty = parsePositiveInt(rawItem?.quantity);

    if (!variantId) {
      return res.status(400).json({ message: 'ID varian produk pada keranjang tidak valid.' });
    }
    if (!qty) {
      return res.status(400).json({ message: 'Kuantitas setiap item harus berupa bilangan bulat lebih dari 0.' });
    }

    aggregatedMap.set(variantId, (aggregatedMap.get(variantId) || 0) + qty);
  }

  // Validasi awal uang_bayar untuk TUNAI bila dikirimkan
  let parsedPaidInput = null;
  if (payMethod === 'TUNAI') {
    if (amount_paid === undefined || amount_paid === null || amount_paid === '') {
      return res.status(400).json({ message: 'Nominal uang bayar wajib diisi untuk metode TUNAI.' });
    }
    parsedPaidInput = parseNonNegativeNumber(amount_paid);
    if (parsedPaidInput === null) {
      return res.status(400).json({ message: 'Nominal uang bayar harus berupa angka >= 0.' });
    }
  }

  // Urutkan berdasarkan variant_id ASC untuk mencegah deadlock antar transaksi paralel
  const sortedItems = Array.from(aggregatedMap.entries())
    .map(([variant_id, quantity]) => ({ variant_id, quantity }))
    .sort((a, b) => a.variant_id - b.variant_id);

  const client = await db.pool.connect();
  try {
    await client.query('BEGIN');

    // 1. Kunci baris produk (FOR UPDATE), pastikan aktif & stok mencukupi, lalu ambil harga_jual dari DB
    const verifiedItems = [];
    let calculatedTotal = 0;
    let totalItemsCount = 0;

    for (const item of sortedItems) {
      const variantRes = await client.query(
        'SELECT id, nama_produk, harga_jual, stok, is_active FROM product_variants WHERE id = $1 FOR UPDATE',
        [item.variant_id]
      );

      if (variantRes.rows.length === 0 || variantRes.rows[0].is_active === false) {
        await safeRollback(client);
        return res.status(404).json({ message: `Produk ID ${item.variant_id} tidak ditemukan atau sudah diarsipkan.` });
      }

      const variant = variantRes.rows[0];
      const currentStock = parseInt(variant.stok, 10);
      if (currentStock < item.quantity) {
        await safeRollback(client);
        return res.status(409).json({
          message: `Stok "${variant.nama_produk}" tidak mencukupi (sisa: ${currentStock}, dipesan: ${item.quantity}).`,
        });
      }

      const unitPrice = roundMoney(parseFloat(variant.harga_jual));
      if (!Number.isFinite(unitPrice) || unitPrice < 0) {
        await safeRollback(client);
        return res.status(409).json({
          message: `Harga produk "${variant.nama_produk}" tidak valid di database.`,
        });
      }

      const subtotal = roundMoney(unitPrice * item.quantity);
      calculatedTotal = roundMoney(calculatedTotal + subtotal);
      totalItemsCount += item.quantity;

      verifiedItems.push({
        variant_id: variant.id,
        product_name: variant.nama_produk,
        quantity: item.quantity,
        unit_price: unitPrice,
        subtotal,
      });
    }

    // 2. Hitung uang_bayar & kembalian di server
    let finalPaid;
    let finalChange;
    if (payMethod === 'TUNAI') {
      finalPaid = roundMoney(parsedPaidInput);
      if (finalPaid < calculatedTotal) {
        await safeRollback(client);
        return res.status(400).json({
          message: 'Uang bayar kurang dari total belanja.',
        });
      }
      finalChange = roundMoney(finalPaid - calculatedTotal);
    } else {
      finalPaid = calculatedTotal;
      finalChange = 0;
    }

    // 3. Buat nomor invoice unik harian WIB secara aman terhadap race condition (advisory lock per tanggal)
    const wibDate = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Jakarta',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(new Date()); // YYYY-MM-DD
    const datePart = wibDate.replace(/-/g, '');

    await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`weariq_invoice_${datePart}`]);

    const seqRes = await client.query(
      `SELECT COALESCE(MAX(
         CASE
           WHEN SUBSTRING(kode_invoice FROM '^INV-[0-9]{8}-([0-9]+)$') IS NOT NULL
           THEN SUBSTRING(kode_invoice FROM '^INV-[0-9]{8}-([0-9]+)$')::int
           ELSE 0
         END
       ), 0) AS max_seq
       FROM transactions
       WHERE kode_invoice LIKE $1`,
      [`INV-${datePart}-%`]
    );
    const nextSeq = Number(seqRes.rows[0]?.max_seq || 0) + 1;
    const invNumber = `INV-${datePart}-${String(nextSeq).padStart(3, '0')}`;

    const cleanCustomer =
      typeof customer_name === 'string' && customer_name.trim()
        ? customer_name.trim()
        : 'Pelanggan Umum';
    const cleanNote =
      typeof note === 'string' && note.trim() ? note.trim() : null;

    // 4. Simpan ke tabel transactions
    const txInsert = await client.query(
      `INSERT INTO transactions
       (kode_invoice, user_id, nama_pelanggan, total_item, total_harga, metode_pembayaran, uang_bayar, kembalian, catatan)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
       RETURNING *`,
      [
        invNumber,
        userId,
        cleanCustomer,
        totalItemsCount,
        calculatedTotal,
        payMethod,
        finalPaid,
        finalChange,
        cleanNote,
      ]
    );

    const newTx = txInsert.rows[0];

    // 5. Simpan item transaksi dan potong stok atomik
    const savedItems = [];
    for (const item of verifiedItems) {
      await client.query(
        `INSERT INTO transaction_items (transaction_id, variant_id, qty, harga_satuan, subtotal)
         VALUES ($1, $2, $3, $4, $5)`,
        [newTx.id, item.variant_id, item.quantity, item.unit_price, item.subtotal]
      );

      await client.query(
        'UPDATE product_variants SET stok = stok - $1, updated_at = CURRENT_TIMESTAMP WHERE id = $2',
        [item.quantity, item.variant_id]
      );

      savedItems.push({
        variant_id: item.variant_id.toString(),
        product_name: item.product_name,
        quantity: item.quantity,
        unit_price: item.unit_price,
        subtotal: item.subtotal,
      });
    }

    await client.query('COMMIT');

    return res.status(201).json({
      id: newTx.id.toString(),
      invoice_number: newTx.kode_invoice,
      cashier_id: newTx.user_id.toString(),
      cashier_name: req.user?.nama_lengkap || req.user?.name || 'Kasir',
      customer_name: newTx.nama_pelanggan,
      total_amount: parseFloat(newTx.total_harga),
      payment_method: newTx.metode_pembayaran,
      amount_paid: parseFloat(newTx.uang_bayar || 0),
      change: parseFloat(newTx.kembalian || 0),
      note: newTx.catatan || '',
      created_at: newTx.created_at,
      items: savedItems,
    });
  } catch (error) {
    await safeRollback(client);
    if (error.code === '23505') {
      return res.status(409).json({ message: 'Nomor invoice konflik. Silakan ulangi transaksi.' });
    }
    console.error('Error in createTransaction:', error);
    return res.status(500).json({ message: 'Gagal memproses transaksi kasir.' });
  } finally {
    client.release();
  }
};

exports.deleteTransaction = async (req, res) => {
  const txId = parsePositiveInt(req.params.id);
  if (!txId) {
    return res.status(400).json({ message: 'ID transaksi tidak valid.' });
  }

  const client = await db.pool.connect();
  try {
    await client.query('BEGIN');

    // Kunci baris transaksi terlebih dahulu untuk mencegah double restock saat DELETE paralel
    const txRes = await client.query(
      'SELECT id FROM transactions WHERE id = $1 FOR UPDATE',
      [txId]
    );

    if (txRes.rows.length === 0) {
      await safeRollback(client);
      return res.status(404).json({ message: 'Transaksi tidak ditemukan.' });
    }

    // Ambil item transaksi terurut variant_id ASC untuk mencegah deadlock saat mengembalikan stok
    const itemsRes = await client.query(
      'SELECT variant_id, qty FROM transaction_items WHERE transaction_id = $1 ORDER BY variant_id ASC',
      [txId]
    );

    for (const item of itemsRes.rows) {
      await client.query(
        'UPDATE product_variants SET stok = stok + $1, updated_at = CURRENT_TIMESTAMP WHERE id = $2',
        [item.qty, item.variant_id]
      );
    }

    // Hapus transaksi (item akan terhapus otomatis via ON DELETE CASCADE)
    await client.query('DELETE FROM transactions WHERE id = $1', [txId]);

    await client.query('COMMIT');
    return res.json({ message: 'Transaksi berhasil dibatalkan dan stok dikembalikan.' });
  } catch (error) {
    await safeRollback(client);
    console.error('Error in deleteTransaction:', error);
    return res.status(500).json({ message: 'Gagal membatalkan transaksi.' });
  } finally {
    client.release();
  }
};

exports.updateTransaction = async (req, res) => {
  try {
    const id = parsePositiveInt(req.params.id);
    if (!id) {
      return res.status(400).json({ message: 'ID transaksi tidak valid.' });
    }

    const { customer_name, note } = req.body || {};

    const result = await db.query(
      `UPDATE transactions
       SET nama_pelanggan = COALESCE($1, nama_pelanggan),
           catatan = COALESCE($2, catatan)
       WHERE id = $3
       RETURNING *`,
      [customer_name, note, id]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({ message: 'Transaksi tidak ditemukan.' });
    }

    const row = result.rows[0];
    return res.json({
      message: 'Catatan transaksi berhasil diperbarui.',
      data: {
        id: row.id.toString(),
        invoice_number: row.kode_invoice,
        customer_name: row.nama_pelanggan,
        note: row.catatan || '',
      },
    });
  } catch (error) {
    console.error('Error in updateTransaction:', error);
    return res.status(500).json({ message: 'Gagal memperbarui transaksi.' });
  }
};

exports.exportTransactions = async (req, res) => {
  try {
    const rawPeriod = String(req.query.period || 'ALL').toUpperCase().trim();
    const { start_date: startDate, end_date: endDate } = req.query;

    const allowedPeriods = ['ALL', 'TODAY', '7D', '30D'];
    const period = allowedPeriods.includes(rawPeriod) ? rawPeriod : 'ALL';

    let queryText = `
      SELECT
        t.id,
        t.kode_invoice,
        t.created_at,
        t.nama_pelanggan,
        u.nama_lengkap AS nama_kasir,
        t.total_item,
        t.total_harga,
        t.metode_pembayaran,
        t.uang_bayar,
        t.kembalian,
        COALESCE(t.catatan, '') AS catatan,
        COALESCE(
          (
            SELECT STRING_AGG(pv.nama_produk || ' (' || ti.qty || 'x)', '; ' ORDER BY ti.id ASC)
            FROM transaction_items ti
            JOIN product_variants pv ON pv.id = ti.variant_id
            WHERE ti.transaction_id = t.id
          ),
          ''
        ) AS ringkasan_item
      FROM transactions t
      JOIN users u ON t.user_id = u.id
      WHERE 1=1
    `;
    const params = [];

    if (startDate || endDate) {
      if (startDate) {
        const parsedStart = new Date(startDate);
        if (Number.isNaN(parsedStart.getTime())) {
          return res.status(400).json({
            success: false,
            message: 'Format start_date tidak valid.',
            data: null,
          });
        }
        params.push(startDate);
        queryText += ` AND (t.created_at AT TIME ZONE 'Asia/Jakarta')::date >= $${params.length}::date`;
      }
      if (endDate) {
        const parsedEnd = new Date(endDate);
        if (Number.isNaN(parsedEnd.getTime())) {
          return res.status(400).json({
            success: false,
            message: 'Format end_date tidak valid.',
            data: null,
          });
        }
        params.push(endDate);
        queryText += ` AND (t.created_at AT TIME ZONE 'Asia/Jakarta')::date <= $${params.length}::date`;
      }
    } else if (period === 'TODAY') {
      queryText += ` AND (t.created_at AT TIME ZONE 'Asia/Jakarta')::date = (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Jakarta')::date`;
    } else if (period === '7D') {
      queryText += ` AND (t.created_at AT TIME ZONE 'Asia/Jakarta')::date >= ((CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Jakarta')::date - 6)`;
    } else if (period === '30D') {
      queryText += ` AND (t.created_at AT TIME ZONE 'Asia/Jakarta')::date >= ((CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Jakarta')::date - 29)`;
    }

    queryText += ' ORDER BY t.created_at DESC';

    const result = await db.query(queryText, params);

    const transactions = result.rows.map((row) => ({
      id: row.id.toString(),
      kode_invoice: row.kode_invoice,
      created_at: row.created_at,
      nama_pelanggan: row.nama_pelanggan || 'Pelanggan Umum',
      nama_kasir: row.nama_kasir || 'Kasir Toko',
      total_item: Number(row.total_item || 0),
      total_harga: parseFloat(row.total_harga || 0),
      metode_pembayaran: row.metode_pembayaran || 'TUNAI',
      uang_bayar: parseFloat(row.uang_bayar || 0),
      kembalian: parseFloat(row.kembalian || 0),
      catatan: row.catatan || '',
      ringkasan_item: row.ringkasan_item || '',
    }));

    const totalOmzet = transactions.reduce((sum, tx) => sum + tx.total_harga, 0);
    const totalItemTerjual = transactions.reduce((sum, tx) => sum + tx.total_item, 0);

    return res.json({
      success: true,
      message: 'Data ekspor laporan penjualan berhasil diambil.',
      data: {
        period,
        summary: {
          total_transaksi: transactions.length,
          total_omzet: totalOmzet,
          total_item_terjual: totalItemTerjual,
        },
        transactions,
      },
    });
  } catch (error) {
    console.error('Error in exportTransactions:', error);
    return res.status(500).json({
      success: false,
      message: 'Gagal mengekspor data laporan penjualan.',
      data: null,
    });
  }
};
