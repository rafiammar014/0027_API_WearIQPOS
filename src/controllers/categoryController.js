const db = require('../config/db');
const { parsePositiveInt } = require('../utils/validators');

exports.getCategories = async (req, res) => {
  try {
    const searchQuery = typeof req.query.q === 'string' && req.query.q.trim()
      ? `%${req.query.q.trim()}%`
      : null;

    let queryText = `
      SELECT c.*, COUNT(pv.id)::int AS total_produk
      FROM categories c
      LEFT JOIN product_variants pv
        ON pv.category_id = c.id
       AND COALESCE(pv.is_active, TRUE) = TRUE
    `;
    const params = [];

    if (searchQuery) {
      queryText += ' WHERE c.nama_kategori ILIKE $1';
      params.push(searchQuery);
    }
    queryText += ' GROUP BY c.id ORDER BY c.id ASC';

    const result = await db.query(queryText, params);
    const mapped = result.rows.map((row) => ({
      id: row.id.toString(),
      name: row.nama_kategori,
      description: row.deskripsi || '',
      total_produk: parseInt(row.total_produk || 0, 10),
    }));

    return res.json(mapped);
  } catch (error) {
    console.error('Error in getCategories:', error);
    return res.status(500).json({ message: 'Gagal memuat kategori.' });
  }
};

exports.createCategory = async (req, res) => {
  try {
    const { name, description } = req.body || {};
    const cleanName = typeof name === 'string' ? name.trim() : '';
    if (!cleanName) {
      return res.status(400).json({ message: 'Nama kategori wajib diisi.' });
    }

    const cleanDescription = typeof description === 'string' ? description.trim() : null;
    const result = await db.query(
      'INSERT INTO categories (nama_kategori, deskripsi) VALUES ($1, $2) RETURNING *',
      [cleanName, cleanDescription || null]
    );

    const row = result.rows[0];
    return res.status(201).json({
      id: row.id.toString(),
      name: row.nama_kategori,
      description: row.deskripsi || '',
    });
  } catch (error) {
    if (error.code === '23505') {
      return res.status(409).json({ message: 'Nama kategori sudah ada.' });
    }
    console.error('Error in createCategory:', error);
    return res.status(500).json({ message: 'Gagal membuat kategori.' });
  }
};

exports.updateCategory = async (req, res) => {
  try {
    const id = parsePositiveInt(req.params.id);
    if (!id) {
      return res.status(400).json({ message: 'ID kategori tidak valid.' });
    }

    const body = req.body || {};
    let nextName = null;
    if (body.name !== undefined) {
      const trimmed = typeof body.name === 'string' ? body.name.trim() : '';
      if (!trimmed) {
        return res.status(400).json({ message: 'Nama kategori tidak boleh kosong.' });
      }
      nextName = trimmed;
    }

    const hasDescription = Object.prototype.hasOwnProperty.call(body, 'description');
    const nextDescription = hasDescription
      ? (typeof body.description === 'string' ? body.description.trim() : null)
      : null;

    const result = await db.query(
      `UPDATE categories
       SET nama_kategori = COALESCE($1, nama_kategori),
           deskripsi = CASE WHEN $2 THEN $3 ELSE deskripsi END
       WHERE id = $4
       RETURNING *`,
      [nextName, hasDescription, nextDescription, id]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({ message: 'Kategori tidak ditemukan.' });
    }

    const row = result.rows[0];
    return res.json({
      id: row.id.toString(),
      name: row.nama_kategori,
      description: row.deskripsi || '',
    });
  } catch (error) {
    if (error.code === '23505') {
      return res.status(409).json({ message: 'Nama kategori sudah digunakan.' });
    }
    console.error('Error in updateCategory:', error);
    return res.status(500).json({ message: 'Gagal memperbarui kategori.' });
  }
};

exports.deleteCategory = async (req, res) => {
  try {
    const id = parsePositiveInt(req.params.id);
    if (!id) {
      return res.status(400).json({ message: 'ID kategori tidak valid.' });
    }

    // Cek apakah ada produk terikat
    const checkProducts = await db.query('SELECT id FROM product_variants WHERE category_id = $1 LIMIT 1', [id]);
    if (checkProducts.rows.length > 0) {
      return res.status(409).json({ message: 'Tidak dapat menghapus kategori yang masih memiliki produk.' });
    }

    const result = await db.query('DELETE FROM categories WHERE id = $1 RETURNING id', [id]);
    if (result.rows.length === 0) {
      return res.status(404).json({ message: 'Kategori tidak ditemukan.' });
    }

    return res.json({ message: 'Kategori berhasil dihapus.' });
  } catch (error) {
    if (error.code === '23503') {
      return res.status(409).json({ message: 'Tidak dapat menghapus kategori yang masih memiliki produk.' });
    }
    console.error('Error in deleteCategory:', error);
    return res.status(500).json({ message: 'Gagal menghapus kategori.' });
  }
};
