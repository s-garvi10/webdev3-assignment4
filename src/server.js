const http = require('http');
const { loadConfig } = require('./config/env');
const { createDatabase } = require('./db');
const { AppEventBus, registerEventListeners } = require('./events/appEvents');
const { createApp } = require('./app');
const { createSocketServer } = require('./socket/socketHandler');

/**
 * Bootstraps DB, EventEmitter bus, Express app, HTTP server, and Socket.IO.
 * Returned handle makes testing and graceful shutdown straightforward.
 */
async function startServer(configOverrides = {}, { quiet = false } = {}) {
  const config = loadConfig(configOverrides);
  const db = await createDatabase(config);
  const eventBus = new AppEventBus();
  const revokedTokens = new Map();

  let ioInstance = null;
  let onlineUsersGetter = () => [];

  registerEventListeners({
    eventBus,
    db,
    getIO: () => ioInstance,
    quiet,
  });

  const app = createApp({
    config,
    db,
    eventBus,
    revokedTokens,
    getOnlineUsers: () => onlineUsersGetter(),
  });

  const httpServer = http.createServer(app);
  const { io, getOnlineUsers } = createSocketServer({
    httpServer,
    config,
    db,
    eventBus,
    revokedTokens,
  });

  ioInstance = io;
  onlineUsersGetter = getOnlineUsers;

  // Periodic cleanup of expired revoked tokens
  const cleanupTimer = setInterval(() => {
    const now = Date.now();
    for (const [jti, expMs] of revokedTokens.entries()) {
      if (expMs <= now) {
        revokedTokens.delete(jti);
      }
    }
  }, 60_000);
  cleanupTimer.unref();

  await new Promise((resolve) => {
    httpServer.listen(config.port, resolve);
  });

  const address = httpServer.address();
  const activePort = typeof address === 'object' && address ? address.port : config.port;

  if (!quiet) {
    const dbInfo = db.getInfo();
    console.log(
      `[Server] Secure Connect Platform listening on http://localhost:${activePort} (db: ${dbInfo.driver})`
    );
  }

  async function stop() {
    clearInterval(cleanupTimer);
    await new Promise((resolve) => io.close(() => resolve()));
    await new Promise((resolve) => httpServer.close(() => resolve()));
    await db.close();
  }

  return {
    app,
    httpServer,
    io,
    db,
    eventBus,
    config,
    port: activePort,
    stop,
  };
}

if (require.main === module) {
  let instance = null;

  startServer()
    .then((srv) => {
      instance = srv;
    })
    .catch((err) => {
      console.error('[Startup Error]', err.message);
      process.exit(1);
    });

  const shutdown = async (signal) => {
    console.log(`\n[Server] Received ${signal}. Shutting down gracefully...`);
    if (instance) {
      await instance.stop();
    }
    process.exit(0);
  };

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}

module.exports = { startServer };
