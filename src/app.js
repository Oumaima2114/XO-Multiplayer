const express = require('express');
const http = require('http');
const socketIo = require('socket.io');
const redis = require('redis');
const path = require('path');

const app = express();
const server = http.createServer(app);
const io = socketIo(server);

// Configuration Redis avec la nouvelle syntaxe
const redisClient = redis.createClient({
  url: 'redis://localhost:6379'
});

// Connexion Redis asynchrone
(async () => {
  try {
    await redisClient.connect();
    console.log('Redis client connected');
  } catch (err) {
    console.error('Redis connection error:', err);
  }
})();

redisClient.on('error', (err) => {
  console.error('Redis error', err);
});

// Fonction pour obtenir toutes les salles
async function getAllRooms() {
  try {
    const keys = await redisClient.keys('room:*');
    const rooms = [];
    for (const key of keys) {
      const data = await redisClient.get(key);
      const roomData = JSON.parse(data);
      rooms.push({
        name: key.replace('room:', ''),
        players: roomData.players
      });
    }
    return rooms;
  } catch (err) {
    console.error('Error getting rooms:', err);
    return [];
  }
}

// Fonction pour vérifier s'il y a un gagnant
function checkWinner(moves, symbol) {
  const winningCombinations = [
    [0, 1, 2], [3, 4, 5], [6, 7, 8], // Lignes
    [0, 3, 6], [1, 4, 7], [2, 5, 8], // Colonnes
    [0, 4, 8], [2, 4, 6]             // Diagonales
  ];

  return winningCombinations.some(combination => {
    return combination.every(index => {
      return moves.some(move => move.index === index && move.symbol === symbol);
    });
  });
}

// Fonction pour vérifier s'il y a match nul
function checkDraw(moves) {
  return moves.length === 9;
}

// Middleware pour servir les fichiers statiques
app.use(express.static(path.join(__dirname, '../public')));

// Route principale pour index.html
app.get('/', (req, res) => {
  res.sendFile(path.join(__dirname, '../public/index.html'));
});

// Socket.IO Connection
io.on('connection', async (socket) => {
  console.log('Un joueur connecté');

  // Envoyer la liste des salles au nouveau joueur
  socket.on('getRooms', async () => {
    try {
      const rooms = await getAllRooms();
      socket.emit('roomsList', rooms);
    } catch (err) {
      console.error('Error getting rooms:', err);
    }
  });

  // Création d'une nouvelle salle
  socket.on('createRoom', async ({ room, player }) => {
    try {
      // Vérifier si la salle existe déjà
      const existingRoom = await redisClient.get(`room:${room}`);
      if (existingRoom) {
        socket.emit('error', 'Cette salle existe déjà');
        return;
      }

      socket.join(room);
      const roomData = {
        room,
        players: [player],
        moves: [],
        currentTurn: player,
        scores: {
          [player]: 0
        }
      };
      await redisClient.set(`room:${room}`, JSON.stringify(roomData));
      socket.emit('roomCreated', room);

      // Mettre à jour la liste des salles pour tous les joueurs
      const rooms = await getAllRooms();
      io.emit('roomsList', rooms);
    } catch (err) {
      console.error('Error creating room:', err);
      socket.emit('error', 'Erreur lors de la création de la salle');
    }
  });

  // Rejoindre une salle
  socket.on('joinRoom', async ({ room, player }) => {
    try {
      const data = await redisClient.get(`room:${room}`);
      if (!data) {
        socket.emit('error', 'Cette salle n\'existe pas');
        return;
      }

      const roomData = JSON.parse(data);
      if (roomData.players.length >= 2) {
        socket.emit('error', 'La salle est pleine');
        return;
      }

      socket.join(room);
      if (!roomData.players.includes(player)) {
        roomData.players.push(player);
        roomData.scores[player] = 0;
        await redisClient.set(`room:${room}`, JSON.stringify(roomData));
      }

      socket.emit('roomData', { ...roomData, room });
      io.to(room).emit('playerJoined', { player, roomData });

      // Mettre à jour la liste des salles pour tous les joueurs
      const rooms = await getAllRooms();
      io.emit('roomsList', rooms);
    } catch (err) {
      console.error('Error joining room:', err);
      socket.emit('error', 'Erreur lors de la connexion à la salle');
    }
  });

  // Quitter une salle
  socket.on('leaveRoom', async ({ room, player }) => {
    try {
      const data = await redisClient.get(`room:${room}`);
      if (data) {
        const roomData = JSON.parse(data);
        roomData.players = roomData.players.filter(p => p !== player);
        
        if (roomData.players.length === 0) {
          // Supprimer la salle si elle est vide
          await redisClient.del(`room:${room}`);
        } else {
          await redisClient.set(`room:${room}`, JSON.stringify(roomData));
        }

        socket.leave(room);
        io.to(room).emit('playerLeft', { player, roomData });

        // Mettre à jour la liste des salles pour tous les joueurs
        const rooms = await getAllRooms();
        io.emit('roomsList', rooms);
      }
    } catch (err) {
      console.error('Error leaving room:', err);
    }
  });

  // Détection des mouvements des joueurs
  socket.on('move', async ({ room, move }) => {
    try {
      const data = await redisClient.get(`room:${room}`);
      if (!data) {
        socket.emit('error', 'Salle invalide');
        return;
      }

      const roomData = JSON.parse(data);
      if (!roomData.moves) roomData.moves = [];
      
      // Vérifier si c'est le tour du joueur
      if (roomData.currentTurn !== move.player) {
        socket.emit('error', 'Ce n\'est pas votre tour');
        return;
      }

      // Vérifier si la case est déjà occupée
      if (roomData.moves.some(m => m.index === move.index)) {
        socket.emit('error', 'Cette case est déjà occupée');
        return;
      }

      roomData.moves.push(move);

      // Vérifier s'il y a un gagnant
      if (checkWinner(roomData.moves, move.symbol)) {
        roomData.scores[move.player]++;
        await redisClient.set(`room:${room}`, JSON.stringify(roomData));
        io.to(room).emit('gameOver', {
          winner: move.player,
          scores: roomData.scores
        });
        
        // Réinitialiser le jeu après 2 secondes
        setTimeout(async () => {
          roomData.moves = [];
          roomData.currentTurn = roomData.players[0];
          await redisClient.set(`room:${room}`, JSON.stringify(roomData));
          io.to(room).emit('updateBoard', roomData);
        }, 2000);
        
        return;
      }

      // Vérifier s'il y a match nul
      if (checkDraw(roomData.moves)) {
        io.to(room).emit('gameOver', {
          draw: true,
          scores: roomData.scores
        });
        
        // Réinitialiser le jeu après 2 secondes
        setTimeout(async () => {
          roomData.moves = [];
          roomData.currentTurn = roomData.players[0];
          await redisClient.set(`room:${room}`, JSON.stringify(roomData));
          io.to(room).emit('updateBoard', roomData);
        }, 2000);
        
        return;
      }

      // Changer de tour
      roomData.currentTurn = roomData.players.find(p => p !== move.player);
      
      await redisClient.set(`room:${room}`, JSON.stringify(roomData));
      io.to(room).emit('updateBoard', roomData);
    } catch (err) {
      console.error('Error processing move:', err);
      socket.emit('error', 'Erreur lors du mouvement');
    }
  });

  // Déconnexion
  socket.on('disconnect', () => {
    console.log('Un joueur déconnecté');
  });
});

// Gestion de la fermeture propre
process.on('SIGINT', async () => {
  try {
    await redisClient.quit();
    process.exit(0);
  } catch (err) {
    console.error('Error during shutdown:', err);
    process.exit(1);
  }
});

server.listen(3000, () => {
  console.log('Serveur en écoute sur le port 3000');
});
