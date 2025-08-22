const express = require('express');
const router = express.Router();

// Page d'accueil
router.get('/', (req, res) => {
  res.sendFile('index.html', { root: './public' });
});

// Route pour tester le serveur
router.get('/api/status', (req, res) => {
  res.json({ status: 'Serveur en ligne', timestamp: new Date() });
});

module.exports = router;
