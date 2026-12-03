const { MongoClient, ObjectId } = require('mongodb');

/**
 * Convert a MongoDB document with `_id` into a plain object with string `id`.
 * @param {object|null} doc
 * @param {{ includePasswordHash?: boolean }} [options]
 * @returns {object|null}
 */
function mapDoc(doc, { includePasswordHash = false } = {}) {
  if (!doc) return null;
  const { _id, passwordHash, ...rest } = doc;
  const mapped = { id: _id.toString(), ...rest };
  if (includePasswordHash && passwordHash !== undefined) {
    mapped.passwordHash = passwordHash;
  }
  return mapped;
}

/**
 * Create a MongoDB-backed persistence store using the official mongodb driver.
 */
function createMongoStore({ mongoUri, mongoDbName }) {
  let client = null;
  let db = null;

  async function init() {
    client = new MongoClient(mongoUri, {
      serverSelectionTimeoutMS: 2500,
      connectTimeoutMS: 2500,
    });
    await client.connect();
    await client.db('admin').command({ ping: 1 });
    db = client.db(mongoDbName);

    await Promise.all([
      db.collection('users').createIndex({ email: 1 }, { unique: true }),
      db.collection('users').createIndex({ username: 1 }, { unique: true }),
      db.collection('notes').createIndex({ userId: 1, updatedAt: -1 }),
      db.collection('messages').createIndex({ room: 1, createdAt: 1 }),
      db.collection('audit_logs').createIndex({ createdAt: -1 }),
    ]);
  }

  async function close() {
    if (client) {
      await client.close();
      client = null;
      db = null;
    }
  }

  function getInfo() {
    return { driver: 'mongodb', database: mongoDbName };
  }

  function toObjectId(id) {
    if (!id || !ObjectId.isValid(id)) return null;
    return new ObjectId(id);
  }

  // --- Users ---
  async function createUser({ username, email, passwordHash, role = 'user' }) {
    const now = new Date().toISOString();
    try {
      const result = await db.collection('users').insertOne({
        username,
        email: email.toLowerCase(),
        passwordHash,
        role,
        createdAt: now,
        updatedAt: now,
      });
      return {
        id: result.insertedId.toString(),
        username,
        email: email.toLowerCase(),
        role,
        createdAt: now,
        updatedAt: now,
      };
    } catch (err) {
      if (err && err.code === 11000) {
        const conflict = new Error('Username or email is already registered.');
        conflict.statusCode = 409;
        throw conflict;
      }
      throw err;
    }
  }

  async function findUserByEmail(email) {
    const doc = await db.collection('users').findOne({ email: email.toLowerCase() });
    return mapDoc(doc, { includePasswordHash: true });
  }

  async function findUserByUsername(username) {
    const doc = await db.collection('users').findOne({ username });
    return mapDoc(doc, { includePasswordHash: true });
  }

  async function findUserById(id) {
    const _id = toObjectId(id);
    if (!_id) return null;
    const doc = await db.collection('users').findOne({ _id });
    return mapDoc(doc);
  }

  async function listUsers() {
    const docs = await db
      .collection('users')
      .find({}, { projection: { passwordHash: 0 } })
      .sort({ createdAt: -1 })
      .toArray();
    return docs.map((d) => mapDoc(d));
  }

  async function updateUserRole(id, role) {
    const _id = toObjectId(id);
    if (!_id) return null;
    const updatedAt = new Date().toISOString();
    const doc = await db.collection('users').findOneAndUpdate(
      { _id },
      { $set: { role, updatedAt } },
      { returnDocument: 'after', projection: { passwordHash: 0 } }
    );
    return mapDoc(doc);
  }

  async function updateUserProfile(id, { username }) {
    const _id = toObjectId(id);
    if (!_id) return null;
    const updatedAt = new Date().toISOString();
    try {
      const doc = await db.collection('users').findOneAndUpdate(
        { _id },
        { $set: { username, updatedAt } },
        { returnDocument: 'after', projection: { passwordHash: 0 } }
      );
      return mapDoc(doc);
    } catch (err) {
      if (err && err.code === 11000) {
        const conflict = new Error('Username is already taken.');
        conflict.statusCode = 409;
        throw conflict;
      }
      throw err;
    }
  }

  // --- Notes ---
  async function createNote({ userId, title, content, tags = [], isPrivate = true }) {
    const now = new Date().toISOString();
    const doc = {
      userId: String(userId),
      title,
      content,
      tags,
      isPrivate: Boolean(isPrivate),
      createdAt: now,
      updatedAt: now,
    };
    const result = await db.collection('notes').insertOne(doc);
    return { id: result.insertedId.toString(), ...doc };
  }

  async function listNotes({ userId, includeAll = false, search = '', tag = '' }) {
    const query = {};
    if (!includeAll) {
      query.userId = String(userId);
    }
    if (tag) {
      query.tags = tag;
    }
    if (search) {
      const regex = new RegExp(search.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
      query.$or = [{ title: regex }, { content: regex }];
    }
    const docs = await db.collection('notes').find(query).sort({ updatedAt: -1 }).toArray();
    return docs.map((d) => mapDoc(d));
  }

  async function findNoteById(id) {
    const _id = toObjectId(id);
    if (!_id) return null;
    const doc = await db.collection('notes').findOne({ _id });
    return mapDoc(doc);
  }

  async function updateNote(id, updates) {
    const _id = toObjectId(id);
    if (!_id) return null;
    const payload = { ...updates, updatedAt: new Date().toISOString() };
    const doc = await db.collection('notes').findOneAndUpdate(
      { _id },
      { $set: payload },
      { returnDocument: 'after' }
    );
    return mapDoc(doc);
  }

  async function deleteNote(id) {
    const _id = toObjectId(id);
    if (!_id) return false;
    const res = await db.collection('notes').deleteOne({ _id });
    return res.deletedCount === 1;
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
    const createdAt = new Date().toISOString();
    const doc = {
      room,
      senderId: String(senderId),
      senderUsername,
      senderRole,
      recipientId: recipientId ? String(recipientId) : null,
      content,
      type,
      createdAt,
    };
    const result = await db.collection('messages').insertOne(doc);
    return { id: result.insertedId.toString(), ...doc };
  }

  async function listMessages({ room = 'general', limit = 50 }) {
    const docs = await db
      .collection('messages')
      .find({ room, type: 'room' })
      .sort({ createdAt: -1 })
      .limit(limit)
      .toArray();
    return docs.reverse().map((d) => mapDoc(d));
  }

  async function listPrivateMessages({ userA, userB, limit = 50 }) {
    const a = String(userA);
    const b = String(userB);
    const docs = await db
      .collection('messages')
      .find({
        type: 'private',
        $or: [
          { senderId: a, recipientId: b },
          { senderId: b, recipientId: a },
        ],
      })
      .sort({ createdAt: -1 })
      .limit(limit)
      .toArray();
    return docs.reverse().map((d) => mapDoc(d));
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
    const createdAt = new Date().toISOString();
    const doc = {
      event,
      actorId: actorId ? String(actorId) : null,
      actorUsername,
      role,
      targetId: targetId ? String(targetId) : null,
      details,
      createdAt,
    };
    const result = await db.collection('audit_logs').insertOne(doc);
    return { id: result.insertedId.toString(), ...doc };
  }

  async function listAuditLogs({ limit = 50, event = '' } = {}) {
    const query = event ? { event } : {};
    const docs = await db
      .collection('audit_logs')
      .find(query)
      .sort({ createdAt: -1 })
      .limit(limit)
      .toArray();
    return docs.map((d) => mapDoc(d));
  }

  async function getStats() {
    const [users, notes, messages, auditLogs] = await Promise.all([
      db.collection('users').countDocuments(),
      db.collection('notes').countDocuments(),
      db.collection('messages').countDocuments(),
      db.collection('audit_logs').countDocuments(),
    ]);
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

module.exports = { createMongoStore };
