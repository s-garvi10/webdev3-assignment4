const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { DatabaseSync } = require('node:sqlite');

function mapNoteRow(row) {
  if (!row) return null;
  return {
    id: row.id,
    userId: row.user_id,
    title: row.title,
    content: row.content,
    tags: JSON.parse(row.tags || '[]'),
    isPrivate: Boolean(row.is_private),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapUserRow(row, { includePasswordHash = false } = {}) {
  if (!row) return null;
  const user = {
    id: row.id,
    username: row.username,
    email: row.email,
    role: row.role,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
  if (includePasswordHash) {
    user.passwordHash = row.password_hash;
  }
  return user;
}

function mapMessageRow(row) {
  if (!row) return null;
  return {
    id: row.id,
    room: row.room,
    senderId: row.sender_id,
    senderUsername: row.sender_username,
    senderRole: row.sender_role,
    recipientId: row.recipient_id,
    content: row.content,
    type: row.type,
    createdAt: row.created_at,
  };
}

function mapAuditRow(row) {
  if (!row) return null;
  return {
    id: row.id,
    event: row.event,
    actorId: row.actor_id,
    actorUsername: row.actor_username,
    role: row.role,
    targetId: row.target_id,
    details: JSON.parse(row.details || '{}'),
    createdAt: row.created_at,
  };
}

/**
 * Create a local persistence store using Node.js built-in node:sqlite (zero extra dependencies).
 */
function createSqliteStore({ sqlitePath }) {
  let db = null;

  async function init() {
    if (sqlitePath !== ':memory:') {
      fs.mkdirSync(path.dirname(sqlitePath), { recursive: true });
    }
    db = new DatabaseSync(sqlitePath);
    if (sqlitePath !== ':memory:') {
      db.exec('PRAGMA journal_mode = WAL;');
    }
    db.exec(`
      CREATE TABLE IF NOT EXISTS users (
        id TEXT PRIMARY KEY,
        username TEXT NOT NULL UNIQUE,
        email TEXT NOT NULL UNIQUE,
        password_hash TEXT NOT NULL,
        role TEXT NOT NULL DEFAULT 'user',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS notes (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        title TEXT NOT NULL,
        content TEXT NOT NULL,
        tags TEXT NOT NULL DEFAULT '[]',
        is_private INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS messages (
        id TEXT PRIMARY KEY,
        room TEXT NOT NULL,
        sender_id TEXT NOT NULL,
        sender_username TEXT NOT NULL,
        sender_role TEXT NOT NULL,
        recipient_id TEXT,
        content TEXT NOT NULL,
        type TEXT NOT NULL DEFAULT 'room',
        created_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS audit_logs (
        id TEXT PRIMARY KEY,
        event TEXT NOT NULL,
        actor_id TEXT,
        actor_username TEXT,
        role TEXT,
        target_id TEXT,
        details TEXT NOT NULL DEFAULT '{}',
        created_at TEXT NOT NULL
      );
    `);
  }

  async function close() {
    if (db) {
      db.close();
      db = null;
    }
  }

  function getInfo() {
    return { driver: 'sqlite', database: sqlitePath };
  }

  // --- Users ---
  async function createUser({ username, email, passwordHash, role = 'user' }) {
    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    const normalizedEmail = email.toLowerCase();
    try {
      db.prepare(
        `INSERT INTO users (id, username, email, password_hash, role, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      ).run(id, username, normalizedEmail, passwordHash, role, now, now);
      return {
        id,
        username,
        email: normalizedEmail,
        role,
        createdAt: now,
        updatedAt: now,
      };
    } catch (err) {
      if (err && /UNIQUE constraint failed/i.test(err.message)) {
        const conflict = new Error('Username or email is already registered.');
        conflict.statusCode = 409;
        throw conflict;
      }
      throw err;
    }
  }

  async function findUserByEmail(email) {
    const row = db
      .prepare('SELECT * FROM users WHERE email = ?')
      .get(email.toLowerCase());
    return mapUserRow(row, { includePasswordHash: true });
  }

  async function findUserByUsername(username) {
    const row = db.prepare('SELECT * FROM users WHERE username = ?').get(username);
    return mapUserRow(row, { includePasswordHash: true });
  }

  async function findUserById(id) {
    const row = db.prepare('SELECT * FROM users WHERE id = ?').get(String(id));
    return mapUserRow(row);
  }

  async function listUsers() {
    const rows = db.prepare('SELECT * FROM users ORDER BY created_at DESC').all();
    return rows.map((r) => mapUserRow(r));
  }

  async function updateUserRole(id, role) {
    const updatedAt = new Date().toISOString();
    const res = db
      .prepare('UPDATE users SET role = ?, updated_at = ? WHERE id = ?')
      .run(role, updatedAt, String(id));
    if (res.changes === 0) return null;
    return findUserById(id);
  }

  async function updateUserProfile(id, { username }) {
    const updatedAt = new Date().toISOString();
    try {
      const res = db
        .prepare('UPDATE users SET username = ?, updated_at = ? WHERE id = ?')
        .run(username, updatedAt, String(id));
      if (res.changes === 0) return null;
      return findUserById(id);
    } catch (err) {
      if (err && /UNIQUE constraint failed/i.test(err.message)) {
        const conflict = new Error('Username is already taken.');
        conflict.statusCode = 409;
        throw conflict;
      }
      throw err;
    }
  }

  // --- Notes ---
  async function createNote({ userId, title, content, tags = [], isPrivate = true }) {
    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    db.prepare(
      `INSERT INTO notes (id, user_id, title, content, tags, is_private, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(id, String(userId), title, content, JSON.stringify(tags), isPrivate ? 1 : 0, now, now);
    return findNoteById(id);
  }

  async function listNotes({ userId, includeAll = false, search = '', tag = '' }) {
    let sql = 'SELECT * FROM notes WHERE 1=1';
    const params = [];
    if (!includeAll) {
      sql += ' AND user_id = ?';
      params.push(String(userId));
    }
    if (search) {
      sql += ' AND (LOWER(title) LIKE ? OR LOWER(content) LIKE ?)';
      const term = `%${search.toLowerCase()}%`;
      params.push(term, term);
    }
    sql += ' ORDER BY updated_at DESC';
    let notes = db.prepare(sql).all(...params).map(mapNoteRow);
    if (tag) {
      notes = notes.filter((n) => n.tags.includes(tag));
    }
    return notes;
  }

  async function findNoteById(id) {
    const row = db.prepare('SELECT * FROM notes WHERE id = ?').get(String(id));
    return mapNoteRow(row);
  }

  async function updateNote(id, updates) {
    const existing = await findNoteById(id);
    if (!existing) return null;
    const next = {
      title: updates.title ?? existing.title,
      content: updates.content ?? existing.content,
      tags: updates.tags ?? existing.tags,
      isPrivate: updates.isPrivate ?? existing.isPrivate,
      updatedAt: new Date().toISOString(),
    };
    db.prepare(
      `UPDATE notes SET title = ?, content = ?, tags = ?, is_private = ?, updated_at = ? WHERE id = ?`
    ).run(
      next.title,
      next.content,
      JSON.stringify(next.tags),
      next.isPrivate ? 1 : 0,
      next.updatedAt,
      String(id)
    );
    return findNoteById(id);
  }

  async function deleteNote(id) {
    const res = db.prepare('DELETE FROM notes WHERE id = ?').run(String(id));
    return res.changes === 1;
  }

  // --- Messages ---
  async function createMessage({
    room,
    senderId,
    senderUsername,
    senderRole,
    recipientId = null,
    content,
    type = 'room',
  }) {
    const id = crypto.randomUUID();
    const createdAt = new Date().toISOString();
    db.prepare(
      `INSERT INTO messages (id, room, sender_id, sender_username, sender_role, recipient_id, content, type, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      id,
      room,
      String(senderId),
      senderUsername,
      senderRole,
      recipientId ? String(recipientId) : null,
      content,
      type,
      createdAt
    );
    return {
      id,
      room,
      senderId: String(senderId),
      senderUsername,
      senderRole,
      recipientId: recipientId ? String(recipientId) : null,
      content,
      type,
      createdAt,
    };
  }

  async function listMessages({ room = 'general', limit = 50 }) {
    const rows = db
      .prepare(
        `SELECT * FROM messages WHERE room = ? AND type = 'room'
         ORDER BY created_at DESC LIMIT ?`
      )
      .all(room, limit);
    return rows.reverse().map(mapMessageRow);
  }

  async function listPrivateMessages({ userA, userB, limit = 50 }) {
    const a = String(userA);
    const b = String(userB);
    const rows = db
      .prepare(
        `SELECT * FROM messages
         WHERE type = 'private' AND ((sender_id = ? AND recipient_id = ?) OR (sender_id = ? AND recipient_id = ?))
         ORDER BY created_at DESC LIMIT ?`
      )
      .all(a, b, b, a, limit);
    return rows.reverse().map(mapMessageRow);
  }

  // --- Audit Logs ---
  async function createAuditLog({
    event,
    actorId = null,
    actorUsername = null,
    role = null,
    targetId = null,
    details = {},
  }) {
    const id = crypto.randomUUID();
    const createdAt = new Date().toISOString();
    db.prepare(
      `INSERT INTO audit_logs (id, event, actor_id, actor_username, role, target_id, details, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      id,
      event,
      actorId ? String(actorId) : null,
      actorUsername,
      role,
      targetId ? String(targetId) : null,
      JSON.stringify(details),
      createdAt
    );
    return {
      id,
      event,
      actorId: actorId ? String(actorId) : null,
      actorUsername,
      role,
      targetId: targetId ? String(targetId) : null,
      details,
      createdAt,
    };
  }

  async function listAuditLogs({ limit = 50, event = '' } = {}) {
    let rows;
    if (event) {
      rows = db
        .prepare('SELECT * FROM audit_logs WHERE event = ? ORDER BY created_at DESC LIMIT ?')
        .all(event, limit);
    } else {
      rows = db
        .prepare('SELECT * FROM audit_logs ORDER BY created_at DESC LIMIT ?')
        .all(limit);
    }
    return rows.map(mapAuditRow);
  }

  async function getStats() {
    const users = db.prepare('SELECT COUNT(*) AS count FROM users').get().count;
    const notes = db.prepare('SELECT COUNT(*) AS count FROM notes').get().count;
    const messages = db.prepare('SELECT COUNT(*) AS count FROM messages').get().count;
    const auditLogs = db.prepare('SELECT COUNT(*) AS count FROM audit_logs').get().count;
    return { users, notes, messages, auditLogs };
  }

  return {
    init,
    close,
    getInfo,
    createUser,
    findUserByEmail,
    findUserByUsername,
    findUserById,
    listUsers,
    updateUserRole,
    updateUserProfile,
    createNote,
    listNotes,
    findNoteById,
    updateNote,
    deleteNote,
    createMessage,
    listMessages,
    listPrivateMessages,
    createAuditLog,
    listAuditLogs,
    getStats,
  };
}

module.exports = { createSqliteStore };
