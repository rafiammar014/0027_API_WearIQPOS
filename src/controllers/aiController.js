const db = require('../config/db');
const { generateStoreInsight, TYPES, PROVIDERS } = require('../config/gemini');
const { parsePositiveInt } = require('../utils/validators');

const envelope = (success, message, data = null) => ({ success, message, data });
const columns = 'id, user_id, tipe_insight, judul_insight, konteks_data_json, hasil_analisis_ai, catatan_owner, created_at';

const mapRow = (r) => ({
  id: String(r.id),
  userId: String(r.user_id),
  tipeInsight: r.tipe_insight,
  judulInsight: r.judul_insight,
  konteksDataJson: r.konteks_data_json,
  hasilAnalisisAi: r.hasil_analisis_ai,
  catatanOwner: r.catatan_owner,
  createdAt: r.created_at,
});

const wibDatePredicate = (alias = 't') =>
  `(${alias}.created_at AT TIME ZONE 'Asia/Jakarta')::date >= ((CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Jakarta')::date - 29)`;

async function aggregate() {
  const [summary, top, low] = await Promise.all([
    db.query(`
      SELECT
        COALESCE(SUM(total_harga), 0) AS total_pendapatan,
        COUNT(*)::int AS total_transaksi,
        COALESCE(SUM(total_item), 0)::int AS total_item,
        COALESCE(AVG(total_harga), 0) AS rata_rata_transaksi,
        COUNT(*) FILTER (WHERE metode_pembayaran = 'TUNAI')::int AS tunai,
        COUNT(*) FILTER (WHERE metode_pembayaran = 'QRIS')::int AS qris,
        COUNT(*) FILTER (WHERE metode_pembayaran = 'DEBIT')::int AS debit
      FROM transactions t
      WHERE ${wibDatePredicate('t')}
    `),
    db.query(`
      SELECT
        pv.kode_sku,
        pv.nama_produk,
        pv.ukuran,
        pv.warna,
        SUM(ti.qty)::int AS total_terjual,
        SUM(ti.subtotal) AS total_omzet
      FROM transaction_items ti
      JOIN transactions t ON t.id = ti.transaction_id
      JOIN product_variants pv ON pv.id = ti.variant_id
      WHERE ${wibDatePredicate('t')}
      GROUP BY pv.id
      ORDER BY total_terjual DESC
      LIMIT 10
    `),
    db.query(`
      SELECT
        pv.kode_sku,
        pv.nama_produk,
        pv.ukuran,
        pv.warna,
        pv.stok,
        pv.batas_stok_min,
        COALESCE(SUM(ti.qty) FILTER (WHERE ${wibDatePredicate('t')}), 0)::int AS total_terjual
      FROM product_variants pv
      LEFT JOIN transaction_items ti ON ti.variant_id = pv.id
      LEFT JOIN transactions t ON t.id = ti.transaction_id
      WHERE COALESCE(pv.is_active, TRUE) = TRUE AND pv.stok <= pv.batas_stok_min
      GROUP BY pv.id
      ORDER BY pv.stok ASC
    `),
  ]);

  return {
    ringkasanOmzet: summary.rows[0],
    produkTerlaris: top.rows,
    stokKritis: low.rows,
    periode: '30 hari terakhir',
  };
}

const getInsightTitle = (type) => {
  if (type === 'RESTOCK_PREDICTION') return 'Prediksi Restock';
  if (type === 'BESTSELLER_TREND') return 'Tren Produk Terlaris';
  return 'Ringkasan Omzet 30 Hari';
};

exports.getAiInsights = async (req, res) => {
  try {
    const { search, q, tipe, type } = req.query;
    const params = [];
    const where = [];
    const rawTerm = search || q;
    const term = typeof rawTerm === 'string' ? rawTerm.trim() : '';
    const filterType = tipe || type;

    if (term) {
      params.push(`%${term}%`);
      where.push(
        `(judul_insight ILIKE $${params.length} OR tipe_insight ILIKE $${params.length} OR hasil_analisis_ai ILIKE $${params.length} OR COALESCE(catatan_owner, '') ILIKE $${params.length})`
      );
    }

    if (typeof filterType === 'string' && filterType.trim()) {
      params.push(filterType.trim());
      where.push(`tipe_insight = $${params.length}`);
    }

    const queryText = `
      SELECT ${columns}
      FROM ai_insight_logs
      ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
      ORDER BY created_at DESC
    `;

    const result = await db.query(queryText, params);
    return res.json(envelope(true, 'Riwayat insight berhasil dimuat.', result.rows.map(mapRow)));
  } catch (error) {
    console.error('[AI] Error in getAiInsights:', error);
    return res.status(500).json(envelope(false, 'Gagal memuat insight AI.'));
  }
};

exports.getAiInsight = async (req, res) => {
  try {
    const id = parsePositiveInt(req.params.id);
    if (!id) {
      return res.status(400).json(envelope(false, 'ID insight AI tidak valid.'));
    }

    const result = await db.query(`SELECT ${columns} FROM ai_insight_logs WHERE id = $1`, [id]);
    if (result.rows.length === 0) {
      return res.status(404).json(envelope(false, 'Insight AI tidak ditemukan.'));
    }

    return res.json(envelope(true, 'Detail insight berhasil dimuat.', mapRow(result.rows[0])));
  } catch (error) {
    console.error('[AI] Error in getAiInsight:', error);
    return res.status(500).json(envelope(false, 'Gagal memuat detail insight.'));
  }
};

exports.generateInsight = async (req, res) => {
  try {
    const body = req.body || {};
    const type = body.tipe_insight || body.type;
    const provider = body.provider || 'AUTO';

    if (!TYPES.includes(type)) {
      return res.status(400).json(envelope(false, 'Tipe insight tidak valid.'));
    }
    if (!PROVIDERS.includes(provider)) {
      return res.status(400).json(envelope(false, 'Provider AI tidak valid.'));
    }

    const context = await aggregate();
    const result = await generateStoreInsight(type, context, provider);
    const contextWithModel = {
      ...context,
      ai_provider_used: result.providerUsed,
      ai_model_used: result.modelUsed,
    };

    const dateLabel = new Date().toLocaleDateString('id-ID', { timeZone: 'Asia/Jakarta' });
    const title = `${getInsightTitle(type)} — ${dateLabel}`;

    const insertResult = await db.query(
      `INSERT INTO ai_insight_logs (user_id, tipe_insight, judul_insight, konteks_data_json, hasil_analisis_ai)
       VALUES ($1, $2, $3, $4, $5)
       RETURNING ${columns}`,
      [req.user.id, type, title, JSON.stringify(contextWithModel), result.text]
    );

    return res.status(201).json(envelope(true, 'Analisis AI berhasil dibuat.', mapRow(insertResult.rows[0])));
  } catch (error) {
    console.error('[AI] Generate insight error:', error);
    const isProviderError = Boolean(error && error.isAiProviderError);
    return res
      .status(isProviderError ? 502 : 500)
      .json(
        envelope(
          false,
          isProviderError
            ? 'Layanan analisis AI sedang tidak tersedia. Silakan coba beberapa saat lagi.'
            : 'Gagal membuat analisis AI.'
        )
      );
  }
};

exports.updateInsight = async (req, res) => {
  try {
    const id = parsePositiveInt(req.params.id);
    if (!id) {
      return res.status(400).json(envelope(false, 'ID insight AI tidak valid.'));
    }

    const body = req.body || {};
    const title = typeof body.judul_insight === 'string' ? body.judul_insight.trim() : '';
    if (!title) {
      return res.status(400).json(envelope(false, 'Judul insight tidak boleh kosong.'));
    }

    const ownerNote = typeof body.catatan_owner === 'string' ? body.catatan_owner.trim() : null;
    const result = await db.query(
      `UPDATE ai_insight_logs
       SET judul_insight = $1, catatan_owner = $2
       WHERE id = $3
       RETURNING ${columns}`,
      [title, ownerNote || null, id]
    );

    if (result.rows.length === 0) {
      return res.status(404).json(envelope(false, 'Insight AI tidak ditemukan.'));
    }

    return res.json(envelope(true, 'Insight berhasil diperbarui.', mapRow(result.rows[0])));
  } catch (error) {
    console.error('[AI] Error in updateInsight:', error);
    return res.status(500).json(envelope(false, 'Gagal memperbarui insight.'));
  }
};

exports.deleteInsight = async (req, res) => {
  try {
    const id = parsePositiveInt(req.params.id);
    if (!id) {
      return res.status(400).json(envelope(false, 'ID insight AI tidak valid.'));
    }

    const result = await db.query('DELETE FROM ai_insight_logs WHERE id = $1 RETURNING id', [id]);
    if (result.rows.length === 0) {
      return res.status(404).json(envelope(false, 'Insight AI tidak ditemukan.'));
    }

    return res.json(envelope(true, 'Insight AI berhasil dihapus.'));
  } catch (error) {
    console.error('[AI] Error in deleteInsight:', error);
    return res.status(500).json(envelope(false, 'Gagal menghapus insight AI.'));
  }
};
