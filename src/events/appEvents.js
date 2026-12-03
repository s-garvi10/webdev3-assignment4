const EventEmitter = require('events');

/**
 * Application-wide EventEmitter bus for security auditing and real-time notifications.
 */
class AppEventBus extends EventEmitter {
  constructor() {
    super();
    this.setMaxListeners(25);
  }

  /**
   * Publish a structured domain event to both specific and global listeners.
   * @param {string} event
   * @param {object} payload
   */
  publish(event, payload = {}) {
    const record = {
      event,
      actorId: payload.actorId ?? null,
      actorUsername: payload.actorUsername ?? null,
      role: payload.role ?? null,
      targetId: payload.targetId ?? null,
      details: payload.details ?? {},
      timestamp: new Date().toISOString(),
    };
    this.emit(event, record);
    this.emit('activity', record);
    return record;
  }
}

/**
 * Attach audit persistence and Socket.IO bridge listeners to an AppEventBus instance.
 * @param {{ eventBus: AppEventBus, db: object, getIO: () => import('socket.io').Server|null, quiet?: boolean }} deps
 */
function registerEventListeners({ eventBus, db, getIO, quiet = false }) {
  // 1. Persist every domain/security event to the database audit log
  eventBus.on('activity', async (record) => {
    try {
      await db.createAuditLog({
        event: record.event,
        actorId: record.actorId,
        actorUsername: record.actorUsername,
        role: record.role,
        targetId: record.targetId,
        details: record.details,
      });
      if (!quiet) {
        console.log(
          `[Event] ${record.timestamp} | ${record.event} | actor=${
            record.actorUsername || record.actorId || 'anonymous'
          }`
        );
      }
    } catch (err) {
      console.error('[Event] Failed to persist audit log:', err.message);
    }
  });

  // 2. Notify note owners in real time across their active Socket.IO sessions
  for (const noteEvent of ['note:created', 'note:updated', 'note:deleted']) {
    eventBus.on(noteEvent, (record) => {
      const io = getIO();
      if (!io || !record.actorId) return;
      io.to(`user:${record.actorId}`).emit('notification:event', {
        type: noteEvent,
        message: `Note ${noteEvent.split(':')[1]}: ${record.details.title || record.targetId}`,
        data: record,
      });
    });
  }

  // 3. Push security & RBAC alerts to connected admins in real time
  for (const secEvent of [
    'auth:signup',
    'auth:login_failed',
    'rbac:denied',
    'rbac:role_changed',
  ]) {
    eventBus.on(secEvent, (record) => {
      const io = getIO();
      if (!io) return;
      io.to('role:admin').emit('notification:security', {
        type: secEvent,
        data: record,
      });
    });
  }
}

module.exports = { AppEventBus, registerEventListeners };
