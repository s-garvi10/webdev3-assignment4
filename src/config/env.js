const path = require('path');
const dotenv = require('dotenv');

/**
 * Load environment variables from .env (if present) and validate configuration.
 * @param {object} [overrides] Optional config overrides (useful in tests).
 * @returns {object} Validated configuration object.
 */
function loadConfig(overrides = {}) {
  dotenv.config({ quiet: true });

  const port = Number(overrides.port ?? process.env.PORT ?? 3000);
  const jwtSecret = overrides.jwtSecret ?? process.env.JWT_SECRET;
  const jwtExpiresIn = overrides.jwtExpiresIn ?? process.env.JWT_EXPIRES_IN ?? '1h';
  const bcryptSaltRounds = Number(
    overrides.bcryptSaltRounds ?? process.env.BCRYPT_SALT_ROUNDS ?? 10
  );
  const dbClient = (overrides.dbClient ?? process.env.DB_CLIENT ?? 'auto').toLowerCase();
  const mongoUri = overrides.mongoUri ?? process.env.MONGO_URI ?? 'mongodb://127.0.0.1:27017';
  const mongoDbName =
    overrides.mongoDbName ?? process.env.MONGO_DB_NAME ?? 'secure_connect_platform';
  const rawSqlitePath =
    overrides.sqlitePath ?? process.env.SQLITE_PATH ?? './data/secure_connect.db';
  const sqlitePath =
    rawSqlitePath === ':memory:' ? ':memory:' : path.resolve(process.cwd(), rawSqlitePath);
  const adminInviteCode =
    overrides.adminInviteCode ?? process.env.ADMIN_INVITE_CODE ?? '';
  const clientOrigin = overrides.clientOrigin ?? process.env.CLIENT_ORIGIN ?? '*';
  const nodeEnv = overrides.nodeEnv ?? process.env.NODE_ENV ?? 'development';

  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error(`Invalid PORT configuration: "${port}"`);
  }

  if (!jwtSecret || jwtSecret.length < 16) {
    throw new Error(
      'JWT_SECRET must be defined in .env and at least 16 characters long.'
    );
  }

  if (!Number.isInteger(bcryptSaltRounds) || bcryptSaltRounds < 4 || bcryptSaltRounds > 15) {
    throw new Error(
      `BCRYPT_SALT_ROUNDS must be an integer between 4 and 15 (received ${bcryptSaltRounds}).`
    );
  }

  if (!['auto', 'mongodb', 'sqlite'].includes(dbClient)) {
    throw new Error(
      `DB_CLIENT must be "auto", "mongodb", or "sqlite" (received "${dbClient}").`
    );
  }

  return {
    nodeEnv,
    port,
    jwtSecret,
    jwtExpiresIn,
    bcryptSaltRounds,
    dbClient,
    mongoUri,
    mongoDbName,
    sqlitePath,
    adminInviteCode,
    clientOrigin,
  };
}

module.exports = { loadConfig };
