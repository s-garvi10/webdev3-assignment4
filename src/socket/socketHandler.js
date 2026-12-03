const { Server } = require('socket.io');
const { verifyJwtAndLoadUser } = require('../middleware/authMiddleware');

/**
 * Initialize Socket.IO with JWT authentication, rooms, private messaging, and presence tracking.
 */
function createSocketServer({ httpServer, config, db, eventBus, revokedTokens }) {
  const io = new Server(httpServer, {
    cors: {
      origin: config.clientOrigin === '*' ? true : config.clientOrigin,
      methods: ['GET', 'POST'],
    },
  });

  // Map<userId, { id, username, role, sockets: Set<string> }>
  const onlineUsers = new Map();

  function getOnlineUsers() {
    return Array.from(onlineUsers.values()).map(({ id, username, role }) => ({
      id,
      username,
      role,
    }));
  }

  function extractToken(socket) {
    const authToken = socket.handshake.auth && socket.handshake.auth.token;
    if (authToken) {
      return String(authToken).replace(/^Bearer\s+/i, '');
    }

    const headerAuth = socket.handshake.headers && socket.handshake.headers.authorization;
    if (headerAuth && headerAuth.startsWith('Bearer ')) {
      return headerAuth.slice(7).trim();
    }

    const queryToken = socket.handshake.query && socket.handshake.query.token;
    if (queryToken) {
      return String(queryToken).replace(/^Bearer\s+/i, '');
    }

    return '';
  }

  // Authenticate every WebSocket/Socket.IO connection via JWT
  io.use(async (socket, next) => {
    try {
      const token = extractToken(socket);
      const { user } = await verifyJwtAndLoadUser({
        token,
        config,
        db,
        revokedTokens,
      });
      socket.user = user;
      return next();
    } catch (err) {
      return next(new Error(err.message || 'Unauthorized socket connection'));
    }
  });

  io.on('connection', (socket) => {
    const user = socket.user;
    const defaultRoom = 'general';

    // Join personal room, role room (for RBAC alerts), and default chat room
    socket.join(`user:${user.id}`);
    socket.join(`role:${user.role}`);
    socket.join(defaultRoom);

    let entry = onlineUsers.get(user.id);
    const isFirstSocket = !entry;
    if (!entry) {
      entry = {
        id: user.id,
        username: user.username,
        role: user.role,
        sockets: new Set(),
      };
      onlineUsers.set(user.id, entry);
    }
    entry.sockets.add(socket.id);

    if (isFirstSocket) {
      eventBus.publish('user:connected', {
        actorId: user.id,
        actorUsername: user.username,
        role: user.role,
      });
    }

    io.emit('users:online', getOnlineUsers());
    socket.emit('connection:ready', {
      user,
      defaultRoom,
      onlineUsers: getOnlineUsers(),
    });

    socket.on('room:join', (payload = {}, ack) => {
      const room = typeof payload.room === 'string' ? payload.room.trim() : '';
      if (!room || !/^[a-zA-Z0-9_-]{1,40}$/.test(room)) {
        if (typeof ack === 'function') {
          ack({ ok: false, error: 'Room name must be 1-40 alphanumeric/_/- characters.' });
        }
        return;
      }
      socket.join(room);
      io.to(room).emit('room:system', {
        room,
        message: `${user.username} joined #${room}`,
        timestamp: new Date().toISOString(),
      });
      if (typeof ack === 'function') ack({ ok: true, room });
    });

    socket.on('room:leave', (payload = {}, ack) => {
      const room = typeof payload.room === 'string' ? payload.room.trim() : '';
      if (!room || room === defaultRoom) {
        if (typeof ack === 'function') {
          ack({ ok: false, error: 'Cannot leave the default #general room or empty room.' });
        }
        return;
      }
      socket.leave(room);
      io.to(room).emit('room:system', {
        room,
        message: `${user.username} left #${room}`,
        timestamp: new Date().toISOString(),
      });
      if (typeof ack === 'function') ack({ ok: true, room });
    });

    socket.on('chat:typing', (payload = {}) => {
      const room =
        typeof payload.room === 'string' && payload.room.trim()
          ? payload.room.trim()
          : defaultRoom;
      socket.to(room).emit('chat:typing', {
        room,
        userId: user.id,
        username: user.username,
        isTyping: Boolean(payload.isTyping),
      });
    });

    socket.on('chat:message', async (payload = {}, ack) => {
      try {
        const room =
          typeof payload.room === 'string' && payload.room.trim()
            ? payload.room.trim()
            : defaultRoom;
        const content = typeof payload.content === 'string' ? payload.content.trim() : '';

        if (!content || content.length > 2000) {
          if (typeof ack === 'function') {
            ack({ ok: false, error: 'Message content must be 1-2000 characters.' });
          }
          return;
        }

        if (!socket.rooms.has(room)) {
          socket.join(room);
        }

        const saved = await db.createMessage({
          room,
          senderId: user.id,
          senderUsername: user.username,
          senderRole: user.role,
          content,
          type: 'room',
        });

        io.to(room).emit('chat:message', saved);

        eventBus.publish('chat:message_sent', {
          actorId: user.id,
          actorUsername: user.username,
          role: user.role,
          targetId: saved.id,
          details: { room, type: 'room' },
        });

        if (typeof ack === 'function') ack({ ok: true, message: saved });
      } catch (err) {
        if (typeof ack === 'function') ack({ ok: false, error: err.message });
      }
    });

    socket.on('chat:private', async (payload = {}, ack) => {
      try {
        const recipientId =
          typeof payload.recipientId === 'string' ? payload.recipientId.trim() : '';
        const content = typeof payload.content === 'string' ? payload.content.trim() : '';

        if (!recipientId || !content || content.length > 2000) {
          if (typeof ack === 'function') {
            ack({ ok: false, error: 'recipientId and 1-2000 char content are required.' });
          }
          return;
        }

        const recipient = await db.findUserById(recipientId);
        if (!recipient) {
          if (typeof ack === 'function') {
            ack({ ok: false, error: 'Recipient user not found.' });
          }
          return;
        }

        const saved = await db.createMessage({
          room: `dm:${[user.id, recipient.id].sort().join(':')}`,
          senderId: user.id,
          senderUsername: user.username,
          senderRole: user.role,
          recipientId: recipient.id,
          content,
          type: 'private',
        });

        io.to(`user:${recipient.id}`).emit('chat:private', saved);
        if (recipient.id !== user.id) {
          io.to(`user:${user.id}`).emit('chat:private', saved);
        }

        eventBus.publish('chat:message_sent', {
          actorId: user.id,
          actorUsername: user.username,
          role: user.role,
          targetId: saved.id,
          details: { recipientId: recipient.id, type: 'private' },
        });

        if (typeof ack === 'function') ack({ ok: true, message: saved });
      } catch (err) {
        if (typeof ack === 'function') ack({ ok: false, error: err.message });
      }
    });

    socket.on('disconnect', () => {
      const current = onlineUsers.get(user.id);
      if (current) {
        current.sockets.delete(socket.id);
        if (current.sockets.size === 0) {
          onlineUsers.delete(user.id);
          eventBus.publish('user:disconnected', {
            actorId: user.id,
            actorUsername: user.username,
            role: user.role,
          });
        }
      }
      io.emit('users:online', getOnlineUsers());
    });
  });

  return { io, getOnlineUsers };
}

module.exports = { createSocketServer };
