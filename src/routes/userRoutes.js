const express = require('express');
const router = express.Router();
const controller = require('../controllers/userController');
const { verifyToken, requireOwner } = require('../middleware/authMiddleware');

router.use(verifyToken, requireOwner);
router.get('/', controller.getUsers);
router.post('/', controller.createUser);
router.put('/:id', controller.updateUser);
router.delete('/:id', controller.deleteUser);
module.exports = router;
