const db = require('../config/db');
const {
  VALID_SIZES,
  parsePositiveInt,
  parseNonNegativeInt,
  parseNonNegativeNumber,
} = require('../utils/validators');

const mapProductRow = (row, includeCost = true) => {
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
  if (includeCost) {
    item.cost_price = parseFloat(row.harga_modal);
  }
  return item;
};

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
      const catId = parsePositiveInt(category_id);
      if (!catId) {
        return res.status(400).json({ message: 'ID kategori filter tidak valid.' });
      }
      params.push(catId);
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
    const mapped = result.rows.map((row) => mapProductRow(row, isOwner));

    return res.json(mapped);
  } catch (error) {
    console.error('Error in getProductVariants:', error);
    return res.status(500).json({ message: 'Gagal memuat varian produk.' });
  }
};

exports.createProductVariant = async (req, res) => {
  try {
    const { product_id, category_id, sku, name, size, color, price, cost_price, stock, min_stock, image_url } = req.body || {};
    const rawCatId = category_id !== undefined ? category_id : product_id;
    const catId = parsePositiveInt(rawCatId);
    const cleanSku = typeof sku === 'string' ? sku.trim() : '';
    const cleanName = typeof name === 'string' ? name.trim() : '';
    const cleanSize = typeof size === 'string' ? size.trim().toUpperCase() : '';
    const cleanColor = typeof color === 'string' ? color.trim() : '';

    if (!catId || !cleanSku || !cleanName || !cleanSize || !cleanColor || price === undefined || price === null || price === '') {
      return res.status(400).json({ message: 'Kolom wajib (kategori, SKU, nama, ukuran, warna, harga jual) tidak boleh kosong.' });
    }

    if (!VALID_SIZES.includes(cleanSize)) {
      return res.status(400).json({ message: 'Ukuran hanya boleh XS, S, M, L, XL, atau XXL.' });
    }

    const parsedPrice = parseNonNegativeNumber(price);
    if (parsedPrice === null) {
      return res.status(400).json({ message: 'Harga jual harus berupa angka >= 0.' });
    }

    const parsedCostPrice = cost_price === undefined || cost_price === null || cost_price === ''
      ? 0
      : parseNonNegativeNumber(cost_price);
    if (parsedCostPrice === null) {
      return res.status(400).json({ message: 'Harga modal harus berupa angka >= 0.' });
    }

    const parsedStock = stock === undefined || stock === null || stock === ''
      ? 0
      : parseNonNegativeInt(stock);
    if (parsedStock === null) {
      return res.status(400).json({ message: 'Stok harus berupa bilangan bulat >= 0.' });
    }

    const parsedMinStock = min_stock === undefined || min_stock === null || min_stock === ''
      ? 5
      : parseNonNegativeInt(min_stock);
    if (parsedMinStock === null) {
      return res.status(400).json({ message: 'Batas stok minimum harus berupa bilangan bulat >= 0.' });
    }

    const checkSku = await db.query('SELECT id FROM product_variants WHERE kode_sku = $1', [cleanSku]);
    if (checkSku.rows.length > 0) {
      return res.status(409).json({ message: `Kode SKU "${cleanSku}" sudah digunakan.` });
    }

    const insertResult = await db.query(
      `INSERT INTO product_variants
       (category_id, kode_sku, nama_produk, ukuran, warna, harga_modal, harga_jual, stok, batas_stok_min, local_image_uri, is_active)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, TRUE)
       RETURNING *`,
      [
        catId,
        cleanSku,
        cleanName,
        cleanSize,
        cleanColor,
        parsedCostPrice,
        parsedPrice,
        parsedStock,
        parsedMinStock,
        image_url || null,
      ]
    );

    const row = insertResult.rows[0];
    return res.status(201).json(mapProductRow(row, true));
  } catch (error) {
    if (error.code === '23505') {
      return res.status(409).json({ message: 'Kode SKU sudah digunakan.' });
    }
    if (error.code === '23503') {
      return res.status(400).json({ message: 'Kategori yang dipilih tidak ditemukan.' });
    }
    console.error('Error in createProductVariant:', error);
    return res.status(500).json({ message: 'Gagal menambah produk.' });
  }
};

exports.updateProductVariant = async (req, res) => {
  try {
    const id = parsePositiveInt(req.params.id);
    if (!id) {
      return res.status(400).json({ message: 'ID varian produk tidak valid.' });
    }

    const { category_id, sku, name, size, color, price, cost_price, stock, min_stock, image_url } = req.body || {};

    let nextCategoryId = null;
    if (category_id !== undefined && category_id !== null && category_id !== '') {
      nextCategoryId = parsePositiveInt(category_id);
      if (!nextCategoryId) {
        return res.status(400).json({ message: 'ID kategori tidak valid.' });
      }
    }

    let nextSku = null;
    if (sku !== undefined && sku !== null) {
      if (typeof sku !== 'string' || !sku.trim()) {
        return res.status(400).json({ message: 'Kode SKU tidak boleh kosong.' });
      }
      nextSku = sku.trim();
    }

    let nextName = null;
    if (name !== undefined && name !== null) {
      if (typeof name !== 'string' || !name.trim()) {
        return res.status(400).json({ message: 'Nama produk tidak boleh kosong.' });
      }
      nextName = name.trim();
    }

    let nextSize = null;
    if (size !== undefined && size !== null) {
      const normalizedSize = String(size).trim().toUpperCase();
      if (!VALID_SIZES.includes(normalizedSize)) {
        return res.status(400).json({ message: 'Ukuran hanya boleh XS, S, M, L, XL, atau XXL.' });
      }
      nextSize = normalizedSize;
    }

    let nextColor = null;
    if (color !== undefined && color !== null) {
      if (typeof color !== 'string' || !color.trim()) {
        return res.status(400).json({ message: 'Warna tidak boleh kosong.' });
      }
      nextColor = color.trim();
    }

    let nextPrice = null;
    if (price !== undefined && price !== null) {
      nextPrice = parseNonNegativeNumber(price);
      if (nextPrice === null) {
        return res.status(400).json({ message: 'Harga jual harus berupa angka >= 0.' });
      }
    }

    let nextCostPrice = null;
    if (cost_price !== undefined && cost_price !== null) {
      nextCostPrice = parseNonNegativeNumber(cost_price);
      if (nextCostPrice === null) {
        return res.status(400).json({ message: 'Harga modal harus berupa angka >= 0.' });
      }
    }

    let nextStock = null;
    if (stock !== undefined && stock !== null) {
      nextStock = parseNonNegativeInt(stock);
      if (nextStock === null) {
        return res.status(400).json({ message: 'Stok harus berupa bilangan bulat >= 0.' });
      }
    }

    let nextMinStock = null;
    if (min_stock !== undefined && min_stock !== null) {
      nextMinStock = parseNonNegativeInt(min_stock);
      if (nextMinStock === null) {
        return res.status(400).json({ message: 'Batas stok minimum harus berupa bilangan bulat >= 0.' });
      }
    }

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
       WHERE id = $11 AND COALESCE(is_active, TRUE) = TRUE
       RETURNING *`,
      [
        nextCategoryId,
        nextSku,
        nextName,
        nextSize,
        nextColor,
        nextPrice,
        nextCostPrice,
        nextStock,
        nextMinStock,
        image_url !== undefined ? image_url : null,
        id,
      ]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({ message: 'Varian produk tidak ditemukan atau sudah diarsipkan.' });
    }

    return res.json(mapProductRow(result.rows[0], true));
  } catch (error) {
    if (error.code === '23505') {
      return res.status(409).json({ message: 'Kode SKU sudah digunakan produk lain.' });
    }
    if (error.code === '23503') {
      return res.status(400).json({ message: 'Kategori yang dipilih tidak ditemukan.' });
    }
    console.error('Error in updateProductVariant:', error);
    return res.status(500).json({ message: 'Gagal memperbarui produk.' });
  }
};

exports.restockProductVariant = async (req, res) => {
  try {
    const id = parsePositiveInt(req.params.id);
    if (!id) {
      return res.status(400).json({ message: 'ID varian produk tidak valid.' });
    }

    const { added_stock, qty, stock } = req.body || {};
    const rawAmount = added_stock !== undefined ? added_stock : (qty !== undefined ? qty : stock);
    const amount = parsePositiveInt(rawAmount);

    if (!amount) {
      return res.status(400).json({ message: 'Jumlah penambahan stok harus berupa bilangan bulat lebih dari 0.' });
    }

    const result = await db.query(
      `UPDATE product_variants
       SET stok = stok + $1,
           updated_at = CURRENT_TIMESTAMP
       WHERE id = $2 AND COALESCE(is_active, TRUE) = TRUE
       RETURNING *`,
      [amount, id]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({ message: 'Produk tidak ditemukan atau sudah diarsipkan.' });
    }

    return res.json(mapProductRow(result.rows[0], true));
  } catch (error) {
    console.error('Error in restockProductVariant:', error);
    return res.status(500).json({ message: 'Gagal melakukan restock.' });
  }
};

exports.deleteProductVariant = async (req, res) => {
  try {
    const id = parsePositiveInt(req.params.id);
    if (!id) {
      return res.status(400).json({ message: 'ID varian produk tidak valid.' });
    }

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
    return res.status(500).json({ message: 'Gagal menghapus produk.' });
  }
};
