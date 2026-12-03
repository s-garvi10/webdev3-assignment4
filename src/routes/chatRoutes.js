const express = require('express');

const DEFAULT_ROOMS = ['general', 'engineering', 'announcements'];

function createChatRoutes({ db, authenticateToken, getOnlineUsers }) {
  const router = express.Router();

  router.use(authenticateToken);

  // GET /api/chat/rooms
  router.get('/rooms', (req, res) => {
    return res.json({
      rooms: DEFAULT_ROOMS,
      onlineUsers: getOnlineUsers ? getOnlineUsers() : [],
    });
  });

  // GET /api/chat/messages?room=general&limit=50
  router.get('/messages', async (req, res, next) => {
    try {
      const room =
        typeof req.query.room === 'string' && req.query.room.trim()
          ? req.query.room.trim()
          : 'general';
      const limit = Math.min(Math.max(Number(req.query.limit) || 50, 1), 200);

      const messages = await db.listMessages({ room, limit });
      return res.json({ room, count: messages.length, messages });
    } catch (err) {
      return next(err);
    }
  });

  // GET /api/chat/private/:userId?limit=50
  router.get('/private/:userId', async (req, res, next) => {
    try {
      const limit = Math.min(Math.max(Number(req.query.limit) || 50, 1), 200);
      const messages = await db.listPrivateMessages({
        userA: req.user.id,
        userB: req.params.userId,
        limit,
      });
      return res.json({ count: messages.length, messages });
    } catch (err) {
      return next(err);
    }
  });

  return router;
}

module.exports = { createChatRoutes, DEFAULT_ROOMS };
