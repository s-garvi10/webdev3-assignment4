const crypto = require('crypto');
const express = require('express');
const bcrypt = require('bcrypt');
const jwt = require('jsonwebtoken');

const VALID_ROLES = ['user', 'moderator', 'admin'];
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const USERNAME_REGEX = /^[a-zA-Z0-9_-]{3,30}$/;

function createAuthRoutes({ config, db, eventBus, authenticateToken, revokedTokens }) {
  const router = express.Router();

  function signAccessToken(user) {
    const jti = crypto.randomUUID();
    return jwt.sign(
      {
        sub: user.id,
        username: user.username,
        email: user.email,
        role: user.role,
        jti,
      },
      config.jwtSecret,
      { expiresIn: config.jwtExpiresIn }
    );
  }

  // POST /api/auth/signup
  router.post('/signup', async (req, res, next) => {
    try {
      const { username, email, password, role, inviteCode } = req.body || {};

      if (typeof username !== 'string' || !USERNAME_REGEX.test(username.trim())) {
        return res.status(400).json({
          error: 'Validation Error',
          message:
            'Username must be 3-30 characters and contain only letters, numbers, "_" or "-".',
        });
      }

      if (typeof email !== 'string' || !EMAIL_REGEX.test(email.trim())) {
        return res.status(400).json({
          error: 'Validation Error',
          message: 'Please provide a valid email address.',
        });
      }

      if (typeof password !== 'string' || password.length < 8) {
        return res.status(400).json({
          error: 'Validation Error',
          message: 'Password must be at least 8 characters long.',
        });
      }

      // Prevent privilege escalation unless a valid ADMIN_INVITE_CODE is supplied
      let assignedRole = 'user';
      if (role && role !== 'user') {
        if (!VALID_ROLES.includes(role)) {
          return res.status(400).json({
            error: 'Validation Error',
            message: `Invalid role. Allowed roles: ${VALID_ROLES.join(', ')}.`,
          });
        }
        if (!config.adminInviteCode || inviteCode !== config.adminInviteCode) {
          return res.status(403).json({
            error: 'Forbidden',
            message:
              'Elevated roles require a valid inviteCode. Public signup defaults to "user".',
          });
        }
        assignedRole = role;
      }

      const passwordHash = await bcrypt.hash(password, config.bcryptSaltRounds);
      const user = await db.createUser({
        username: username.trim(),
        email: email.trim().toLowerCase(),
        passwordHash,
        role: assignedRole,
      });

      const token = signAccessToken(user);

      eventBus.publish('auth:signup', {
        actorId: user.id,
        actorUsername: user.username,
        role: user.role,
        details: { email: user.email },
      });

      return res.status(201).json({
        message: 'User registered successfully.',
        token,
        user,
      });
    } catch (err) {
      return next(err);
    }
  });

  // POST /api/auth/login
  router.post('/login', async (req, res, next) => {
    try {
      const { email, username, identifier, password } = req.body || {};
      const loginId = (identifier || email || username || '').toString().trim();

      if (!loginId || typeof password !== 'string' || !password) {
        return res.status(400).json({
          error: 'Validation Error',
          message: 'Email (or username) and password are required.',
        });
      }

      const userRecord = loginId.includes('@')
        ? await db.findUserByEmail(loginId)
        : await db.findUserByUsername(loginId);

      const passwordValid = userRecord
        ? await bcrypt.compare(password, userRecord.passwordHash)
        : false;

      if (!userRecord || !passwordValid) {
        eventBus.publish('auth:login_failed', {
          actorUsername: loginId,
          details: { reason: 'Invalid credentials' },
        });
        return res.status(401).json({
          error: 'Unauthorized',
          message: 'Invalid credentials.',
        });
      }

      const { passwordHash: _removed, ...safeUser } = userRecord;
      const token = signAccessToken(safeUser);

      eventBus.publish('auth:login', {
        actorId: safeUser.id,
        actorUsername: safeUser.username,
        role: safeUser.role,
      });

      return res.json({
        message: 'Login successful.',
        token,
        user: safeUser,
      });
    } catch (err) {
      return next(err);
    }
  });

  // GET /api/auth/me (Protected)
  router.get('/me', authenticateToken, (req, res) => {
    return res.json({
      user: req.user,
      tokenMeta: {
        jti: req.auth.jti,
        issuedAt: new Date(req.auth.iat * 1000).toISOString(),
        expiresAt: new Date(req.auth.exp * 1000).toISOString(),
      },
    });
  });

  // PATCH /api/auth/me (Protected profile update)
  router.patch('/me', authenticateToken, async (req, res, next) => {
    try {
      const { username } = req.body || {};
      if (typeof username !== 'string' || !USERNAME_REGEX.test(username.trim())) {
        return res.status(400).json({
          error: 'Validation Error',
          message:
            'Username must be 3-30 characters and contain only letters, numbers, "_" or "-".',
        });
      }

      const updated = await db.updateUserProfile(req.user.id, {
        username: username.trim(),
      });

      return res.json({
        message: 'Profile updated.',
        user: updated,
      });
    } catch (err) {
      return next(err);
    }
  });

  // POST /api/auth/logout (Protected - revokes current JWT jti)
  router.post('/logout', authenticateToken, (req, res) => {
    if (req.auth && req.auth.jti && revokedTokens) {
      revokedTokens.set(req.auth.jti, req.auth.exp ? req.auth.exp * 1000 : Date.now() + 3600000);
    }

    eventBus.publish('auth:logout', {
      actorId: req.user.id,
      actorUsername: req.user.username,
      role: req.user.role,
    });

    return res.json({
      message: 'Logged out successfully. Current token has been revoked.',
    });
  });

  return router;
}

module.exports = { createAuthRoutes };
