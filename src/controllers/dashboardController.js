const db = require('../config/db');

exports.getDashboardSummary = async (req, res) => {
  try {
    // 1. Omzet & jumlah transaksi hari ini (WIB / Asia/Jakarta)
    const todayResult = await db.query(
      `SELECT
         COALESCE(SUM(total_harga), 0) AS today_revenue,
         COUNT(*)::int AS today_tx_count
       FROM transactions
       WHERE (created_at AT TIME ZONE 'Asia/Jakarta')::date = (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Jakarta')::date`
    );
    const todayRevenue = parseFloat(todayResult.rows[0].today_revenue);
    const todayTxCount = todayResult.rows[0].today_tx_count;

    // 2. Total varian aktif
    const variantResult = await db.query(
      `SELECT COUNT(*)::int AS total_variants
       FROM product_variants
       WHERE COALESCE(is_active, TRUE) = TRUE`
    );
    const totalVariants = variantResult.rows[0].total_variants;

    // 3. Jumlah stok kritis (stok <= batas_stok_min)
    const criticalResult = await db.query(
      `SELECT COUNT(*)::int AS critical_stock_count
       FROM product_variants
       WHERE COALESCE(is_active, TRUE) = TRUE AND stok <= batas_stok_min`
    );
    const criticalStockCount = criticalResult.rows[0].critical_stock_count;

    // 4. 3 transaksi terakhir
    const recentTxResult = await db.query(
      `SELECT t.id, t.kode_invoice, t.nama_pelanggan, t.total_item, t.total_harga,
              t.metode_pembayaran, t.created_at, u.nama_lengkap as cashier_name
       FROM transactions t
       JOIN users u ON t.user_id = u.id
       ORDER BY t.created_at DESC
       LIMIT 3`
    );
    const recentTransactions = recentTxResult.rows.map((row) => ({
      id: row.id.toString(),
      invoice_number: row.kode_invoice,
      customer_name: row.nama_pelanggan,
      total_items: row.total_item,
      total_amount: parseFloat(row.total_harga),
      payment_method: row.metode_pembayaran,
      cashier_name: row.cashier_name,
      created_at: row.created_at,
    }));

    // 5. Omzet kemarin WIB (untuk persentase tren)
    const yesterdayResult = await db.query(
      `SELECT COALESCE(SUM(total_harga), 0) AS yesterday_revenue
       FROM transactions
       WHERE (created_at AT TIME ZONE 'Asia/Jakarta')::date = ((CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Jakarta')::date - 1)`
    );
    const yesterdayRevenue = parseFloat(yesterdayResult.rows[0].yesterday_revenue);
    let trendPercent = 0;
    if (yesterdayRevenue > 0) {
      trendPercent = ((todayRevenue - yesterdayRevenue) / yesterdayRevenue) * 100;
    } else if (todayRevenue > 0) {
      trendPercent = 100;
    }

    return res.json({
      today_revenue: todayRevenue,
      today_tx_count: todayTxCount,
      total_variants: totalVariants,
      critical_stock_count: criticalStockCount,
      trend_percent: Math.round(trendPercent * 10) / 10,
      recent_transactions: recentTransactions,
    });
  } catch (error) {
    console.error('Error in getDashboardSummary:', error);
    return res.status(500).json({ message: 'Gagal memuat ringkasan dashboard.' });
  }
};
