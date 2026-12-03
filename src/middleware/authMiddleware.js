const jwt = require('jsonwebtoken');

/**
 * Verify a JWT token, check revocation list, and return the active user record.
 * Shared by Express HTTP middleware and Socket.IO handshake middleware.
 */
async function verifyJwtAndLoadUser({ token, config, db, revokedTokens }) {
  if (!token) {
    const err = new Error('Authentication token is required.');
    err.statusCode = 401;
    throw err;
  }

  let decoded;
  try {
    decoded = jwt.verify(token, config.jwtSecret);
  } catch (jwtErr) {
    const message =
      jwtErr.name === 'TokenExpiredError'
        ? 'Authentication token has expired.'
        : 'Invalid authentication token.';
    const err = new Error(message);
    err.statusCode = 401;
    throw err;
  }

  if (decoded.jti && revokedTokens && revokedTokens.has(decoded.jti)) {
    const err = new Error('Authentication token has been revoked.');
    err.statusCode = 401;
    throw err;
  }

  const user = await db.findUserById(decoded.sub);
  if (!user) {
    const err = new Error('Authenticated user no longer exists.');
    err.statusCode = 401;
    throw err;
  }

  return { user, decoded };
}

/**
 * Express middleware that enforces Bearer JWT authentication.
 */
function createAuthMiddleware({ config, db, revokedTokens }) {
  return async function authenticateToken(req, res, next) {
    try {
      const authHeader = req.headers.authorization || '';
      const [scheme, token] = authHeader.split(' ');

      if (scheme !== 'Bearer' || !token) {
        return res.status(401).json({
          error: 'Unauthorized',
          message: 'Missing or malformed Authorization header. Expected: Bearer <token>',
        });
      }

      const { user, decoded } = await verifyJwtAndLoadUser({
        token,
        config,
        db,
        revokedTokens,
      });

      req.user = user;
      req.auth = decoded;
      return next();
    } catch (err) {
      return res.status(err.statusCode || 401).json({
        error: 'Unauthorized',
        message: err.message,
      });
    }
  };
}

module.exports = { createAuthMiddleware, verifyJwtAndLoadUser };
