const { createMongoStore } = require('./mongoStore');
const { createSqliteStore } = require('./sqliteStore');

/**
 * Initialize the persistence store based on DB_CLIENT configuration.
 * - "mongodb": strictly connect to MongoDB
 * - "sqlite": use Node.js built-in node:sqlite
 * - "auto": try MongoDB first; if unavailable, fall back to built-in SQLite
 */
async function createDatabase(config) {
  if (config.dbClient === 'sqlite') {
    const sqlite = createSqliteStore({ sqlitePath: config.sqlitePath });
    await sqlite.init();
    return sqlite;
  }

  const mongo = createMongoStore({
    mongoUri: config.mongoUri,
    mongoDbName: config.mongoDbName,
  });

  if (config.dbClient === 'mongodb') {
    await mongo.init();
    return mongo;
  }

  // Auto mode: attempt MongoDB first, fall back to built-in SQLite if unreachable
  try {
    await mongo.init();
    return mongo;
  } catch (err) {
    console.warn(
      `[DB] MongoDB unavailable (${err.message}). Falling back to built-in node:sqlite at ${config.sqlitePath}`
    );
    await mongo.close().catch(() => {});
    const sqlite = createSqliteStore({ sqlitePath: config.sqlitePath });
    await sqlite.init();
    return sqlite;
  }
}

module.exports = { createDatabase };
