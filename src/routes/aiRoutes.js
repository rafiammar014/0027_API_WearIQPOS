const express = require('express');
const router = express.Router();
const controller = require('../controllers/aiController');
const { verifyToken, requireOwner } = require('../middleware/authMiddleware');
const { aiGenerateLimiter } = require('../middleware/rateLimitMiddleware');

router.use(verifyToken, requireOwner);
router.get('/', controller.getAiInsights);
router.get('/:id', controller.getAiInsight);
router.post('/generate', aiGenerateLimiter, controller.generateInsight);
router.put('/:id', controller.updateInsight);
router.delete('/:id', controller.deleteInsight);

module.exports = router;
