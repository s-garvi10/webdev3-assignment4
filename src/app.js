const path = require('path');
const express = require('express');
const { createAuthMiddleware } = require('./middleware/authMiddleware');
const { notFoundHandler, errorHandler } = require('./middleware/errorHandler');
const { createAuthRoutes } = require('./routes/authRoutes');
const { createNotesRoutes } = require('./routes/notesRoutes');
const { createChatRoutes } = require('./routes/chatRoutes');
const { createAdminRoutes } = require('./routes/adminRoutes');

/**
 * Create and configure the Express application.
 */
function createApp({ config, db, eventBus, revokedTokens, getOnlineUsers }) {
  const app = express();

  // Lightweight built-in CORS middleware (no external dependency needed)
  app.use((req, res, next) => {
    const origin = config.clientOrigin === '*' ? req.headers.origin || '*' : config.clientOrigin;
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PUT,PATCH,DELETE,OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type,Authorization');
    if (req.method === 'OPTIONS') {
      return res.sendStatus(204);
    }
    return next();
  });

  app.use(express.json({ limit: '1mb' }));

  // Serve the interactive test client UI
  app.use(express.static(path.join(__dirname, '..', 'public')));

  const authenticateToken = createAuthMiddleware({ config, db, revokedTokens });

  // Health & DB diagnostic endpoint
  app.get('/api/health', (req, res) => {
    res.json({
      status: 'ok',
      environment: config.nodeEnv,
      database: db.getInfo(),
      timestamp: new Date().toISOString(),
    });
  });

  // Feature API routes
  app.use(
    '/api/auth',
    createAuthRoutes({ config, db, eventBus, authenticateToken, revokedTokens })
  );
  app.use(
    '/api/notes',
    createNotesRoutes({ db, eventBus, authenticateToken })
  );
  app.use(
    '/api/chat',
    createChatRoutes({ db, authenticateToken, getOnlineUsers })
  );
  app.use(
    '/api/admin',
    createAdminRoutes({ db, eventBus, authenticateToken, getOnlineUsers })
  );

  // API 404 & centralized error handler
  app.use('/api', notFoundHandler);
  app.use(errorHandler);

  return app;
}

module.exports = { createApp };
