const db = require('../config/db');

exports.getProductVariants = async (req, res) => {
  try {
    const { q, category_id, ukuran, size, low_stock } = req.query;
    let queryText = 'SELECT * FROM product_variants WHERE COALESCE(is_active, TRUE) = TRUE';
    const params = [];

    if (q) {
      params.push(`%${q}%`);
      queryText += ` AND (nama_produk ILIKE $${params.length} OR kode_sku ILIKE $${params.length} OR warna ILIKE $${params.length})`;
    }

    if (category_id) {
      params.push(category_id);
      queryText += ` AND category_id = $${params.length}`;
    }

    const filterSize = ukuran || size;
    if (filterSize) {
      params.push(filterSize);
      queryText += ` AND ukuran = $${params.length}`;
    }

    if (low_stock === 'true') {
      queryText += ' AND stok <= batas_stok_min';
    }

    queryText += ' ORDER BY id ASC';

    const isOwner = req.user?.role?.toUpperCase() === 'OWNER';
    const result = await db.query(queryText, params);
    const mapped = result.rows.map((row) => {
      const item = {
        id: row.id.toString(),
        product_id: row.category_id.toString(),
        sku: row.kode_sku,
        name: row.nama_produk,
        size: row.ukuran,
        color: row.warna,
        price: parseFloat(row.harga_jual),
        stock: parseInt(row.stok, 10),
        image_url: row.local_image_uri || null,
        min_stock: parseInt(row.batas_stok_min, 10),
      };
      if (isOwner) {
        item.cost_price = parseFloat(row.harga_modal);
      }
      return item;
    });

    return res.json(mapped);
  } catch (error) {
    console.error('Error in getProductVariants:', error);
    return res.status(500).json({ message: 'Gagal memuat varian produk.', error: error.message });
  }
};

exports.createProductVariant = async (req, res) => {
  try {
    const { product_id, category_id, sku, name, size, color, price, cost_price, stock, min_stock, image_url } = req.body;
    const catId = category_id || product_id;

    if (!catId || !sku || !name || !size || !color || price === undefined) {
      return res.status(400).json({ message: 'Kolom wajib (kategori, SKU, nama, ukuran, warna, harga jual) tidak boleh kosong.' });
    }

    const checkSku = await db.query('SELECT id FROM product_variants WHERE kode_sku = $1', [sku]);
    if (checkSku.rows.length > 0) {
      return res.status(409).json({ message: `Kode SKU "${sku}" sudah digunakan.` });
    }

    const insertResult = await db.query(
      `INSERT INTO product_variants
       (category_id, kode_sku, nama_produk, ukuran, warna, harga_modal, harga_jual, stok, batas_stok_min, local_image_uri)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
       RETURNING *`,
      [
        catId,
        sku,
        name,
        size,
        color,
        cost_price || 0,
        price,
        stock || 0,
        min_stock || 5,
        image_url || null,
      ]
    );

    const row = insertResult.rows[0];
    return res.status(201).json({
      id: row.id.toString(),
      product_id: row.category_id.toString(),
      sku: row.kode_sku,
      name: row.nama_produk,
      size: row.ukuran,
      color: row.warna,
      price: parseFloat(row.harga_jual),
      stock: parseInt(row.stok, 10),
      image_url: row.local_image_uri,
      cost_price: parseFloat(row.harga_modal),
      min_stock: parseInt(row.batas_stok_min, 10),
    });
  } catch (error) {
    console.error('Error in createProductVariant:', error);
    return res.status(500).json({ message: 'Gagal menambah produk.', error: error.message });
  }
};

exports.updateProductVariant = async (req, res) => {
  try {
    const { id } = req.params;
    const { category_id, sku, name, size, color, price, cost_price, stock, min_stock, image_url } = req.body;

    const result = await db.query(
      `UPDATE product_variants
       SET category_id = COALESCE($1, category_id),
           kode_sku = COALESCE($2, kode_sku),
           nama_produk = COALESCE($3, nama_produk),
           ukuran = COALESCE($4, ukuran),
           warna = COALESCE($5, warna),
           harga_jual = COALESCE($6, harga_jual),
           harga_modal = COALESCE($7, harga_modal),
           stok = COALESCE($8, stok),
           batas_stok_min = COALESCE($9, batas_stok_min),
           local_image_uri = COALESCE($10, local_image_uri),
           updated_at = CURRENT_TIMESTAMP
       WHERE id = $11
       RETURNING *`,
      [category_id, sku, name, size, color, price, cost_price, stock, min_stock, image_url, id]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({ message: 'Varian produk tidak ditemukan.' });
    }

    const row = result.rows[0];
    return res.json({
      id: row.id.toString(),
      product_id: row.category_id.toString(),
      sku: row.kode_sku,
      name: row.nama_produk,
      size: row.ukuran,
      color: row.warna,
      price: parseFloat(row.harga_jual),
      stock: parseInt(row.stok, 10),
      image_url: row.local_image_uri,
      cost_price: parseFloat(row.harga_modal),
      min_stock: parseInt(row.batas_stok_min, 10),
    });
  } catch (error) {
    console.error('Error in updateProductVariant:', error);
    return res.status(500).json({ message: 'Gagal memperbarui produk.', error: error.message });
  }
};

exports.restockProductVariant = async (req, res) => {
  try {
    const { id } = req.params;
    const { added_stock, qty, stock } = req.body;
    const amount = parseInt(added_stock !== undefined ? added_stock : (qty !== undefined ? qty : (stock !== undefined ? stock : 0)), 10);

    if (isNaN(amount) || amount <= 0) {
      return res.status(400).json({ message: 'Jumlah penambahan stok harus lebih dari 0.' });
    }

    const result = await db.query(
      `UPDATE product_variants
       SET stok = stok + $1,
           updated_at = CURRENT_TIMESTAMP
       WHERE id = $2
       RETURNING *`,
      [amount, id]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({ message: 'Produk tidak ditemukan.' });
    }

    const row = result.rows[0];
    return res.json({
      id: row.id.toString(),
      product_id: row.category_id.toString(),
      sku: row.kode_sku,
      name: row.nama_produk,
      size: row.ukuran,
      color: row.warna,
      price: parseFloat(row.harga_jual),
      stock: parseInt(row.stok, 10),
      image_url: row.local_image_uri,
      cost_price: parseFloat(row.harga_modal),
      min_stock: parseInt(row.batas_stok_min, 10),
    });
  } catch (error) {
    console.error('Error in restockProductVariant:', error);
    return res.status(500).json({ message: 'Gagal melakukan restock.', error: error.message });
  }
};

exports.deleteProductVariant = async (req, res) => {
  try {
    const { id } = req.params;

    // Cek apakah produk pernah tercatat di transaksi kasir
    const txCheck = await db.query('SELECT 1 FROM transaction_items WHERE variant_id = $1 LIMIT 1', [id]);
    if (txCheck.rows.length > 0) {
      // Lakukan SOFT DELETE agar integritas data transaksi masa lalu tetap aman
      const softResult = await db.query(
        'UPDATE product_variants SET is_active = FALSE, updated_at = CURRENT_TIMESTAMP WHERE id = $1 RETURNING id',
        [id]
      );
      if (softResult.rows.length === 0) {
        return res.status(404).json({ message: 'Produk tidak ditemukan.' });
      }
      return res.json({ message: 'Produk berhasil diarsipkan/dihapus dari katalog.' });
    }

    // Jika belum pernah ada transaksi, lakukan hard delete
    const result = await db.query('DELETE FROM product_variants WHERE id = $1 RETURNING id', [id]);
    if (result.rows.length === 0) {
      return res.status(404).json({ message: 'Produk tidak ditemukan.' });
    }
    return res.json({ message: 'Produk berhasil dihapus.' });
  } catch (error) {
    console.error('Error in deleteProductVariant:', error);
    return res.status(500).json({ message: error.message || 'Gagal menghapus produk.' });
  }
};
