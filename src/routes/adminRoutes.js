const express = require('express');
const { authorizeRoles } = require('../middleware/rbacMiddleware');

const ALLOWED_ROLES = ['user', 'moderator', 'admin'];

function createAdminRoutes({ db, eventBus, authenticateToken, getOnlineUsers }) {
  const router = express.Router();

  // Every admin route requires a valid JWT first
  router.use(authenticateToken);

  // GET /api/admin/users (admin only)
  router.get(
    '/users',
    authorizeRoles({ allowedRoles: ['admin'], eventBus }),
    async (req, res, next) => {
      try {
        const users = await db.listUsers();
        return res.json({ count: users.length, users });
      } catch (err) {
        return next(err);
      }
    }
  );

  // PATCH /api/admin/users/:id/role (admin only)
  router.patch(
    '/users/:id/role',
    authorizeRoles({ allowedRoles: ['admin'], eventBus }),
    async (req, res, next) => {
      try {
        const { role } = req.body || {};
        if (!ALLOWED_ROLES.includes(role)) {
          return res.status(400).json({
            error: 'Validation Error',
            message: `Role must be one of: ${ALLOWED_ROLES.join(', ')}.`,
          });
        }

        const updatedUser = await db.updateUserRole(req.params.id, role);
        if (!updatedUser) {
          return res.status(404).json({
            error: 'Not Found',
            message: 'Target user not found.',
          });
        }

        eventBus.publish('rbac:role_changed', {
          actorId: req.user.id,
          actorUsername: req.user.username,
          role: req.user.role,
          targetId: updatedUser.id,
          details: {
            targetUsername: updatedUser.username,
            newRole: role,
          },
        });

        return res.json({
          message: `Updated ${updatedUser.username}'s role to "${role}".`,
          user: updatedUser,
        });
      } catch (err) {
        return next(err);
      }
    }
  );

  // GET /api/admin/audit-logs (admin or moderator)
  router.get(
    '/audit-logs',
    authorizeRoles({ allowedRoles: ['admin', 'moderator'], eventBus }),
    async (req, res, next) => {
      try {
        const limit = Math.min(Math.max(Number(req.query.limit) || 50, 1), 200);
        const event = typeof req.query.event === 'string' ? req.query.event.trim() : '';
        const logs = await db.listAuditLogs({ limit, event });
        return res.json({ count: logs.length, logs });
      } catch (err) {
        return next(err);
      }
    }
  );

  // GET /api/admin/stats (admin only)
  router.get(
    '/stats',
    authorizeRoles({ allowedRoles: ['admin'], eventBus }),
    async (req, res, next) => {
      try {
        const counts = await db.getStats();
        const onlineUsers = getOnlineUsers ? getOnlineUsers() : [];
        return res.json({
          database: db.getInfo(),
          counts,
          onlineUsersCount: onlineUsers.length,
          onlineUsers,
        });
      } catch (err) {
        return next(err);
      }
    }
  );

  return router;
}

module.exports = { createAdminRoutes };
