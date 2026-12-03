/**
 * Role-Based Access Control (RBAC) middleware factory.
 * Restricts route access to users whose role is in `allowedRoles`.
 */
function authorizeRoles({ allowedRoles, eventBus }) {
  return function checkRole(req, res, next) {
    if (!req.user) {
      return res.status(401).json({
        error: 'Unauthorized',
        message: 'Authentication required before role authorization.',
      });
    }

    if (!allowedRoles.includes(req.user.role)) {
      if (eventBus) {
        eventBus.publish('rbac:denied', {
          actorId: req.user.id,
          actorUsername: req.user.username,
          role: req.user.role,
          details: {
            path: req.originalUrl,
            method: req.method,
            requiredRoles: allowedRoles,
          },
        });
      }

      return res.status(403).json({
        error: 'Forbidden',
        message: `Access denied. Required role: ${allowedRoles.join(' or ')}.`,
      });
    }

    return next();
  };
}

module.exports = { authorizeRoles };
