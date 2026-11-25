const express = require('express');
const router = express.Router();
const transactionController = require('../controllers/transactionController');
const { verifyToken, requireRole } = require('../middleware/authMiddleware');

router.get('/', verifyToken, transactionController.getTransactions);
// Daftarkan /export sebelum route dinamis /:id agar "export" tidak terbaca sebagai :id
router.get('/export', verifyToken, requireRole(['OWNER']), transactionController.exportTransactions);
router.post('/', verifyToken, transactionController.createTransaction);
router.put('/:id', verifyToken, transactionController.updateTransaction);
router.delete('/:id', verifyToken, requireRole(['OWNER']), transactionController.deleteTransaction);

module.exports = router;
