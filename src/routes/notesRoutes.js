const express = require('express');

function normalizeTags(tags) {
  if (!Array.isArray(tags)) return [];
  return [...new Set(tags.map((t) => String(t).trim()).filter(Boolean))].slice(0, 10);
}

function createNotesRoutes({ db, eventBus, authenticateToken }) {
  const router = express.Router();

  // All Notes routes require valid JWT authentication
  router.use(authenticateToken);

  // POST /api/notes - Create note
  router.post('/', async (req, res, next) => {
    try {
      const { title, content, tags, isPrivate = true } = req.body || {};

      if (typeof title !== 'string' || !title.trim() || title.trim().length > 150) {
        return res.status(400).json({
          error: 'Validation Error',
          message: 'Note title is required and must be at most 150 characters.',
        });
      }

      if (typeof content !== 'string' || !content.trim()) {
        return res.status(400).json({
          error: 'Validation Error',
          message: 'Note content is required.',
        });
      }

      const note = await db.createNote({
        userId: req.user.id,
        title: title.trim(),
        content: content.trim(),
        tags: normalizeTags(tags),
        isPrivate: Boolean(isPrivate),
      });

      eventBus.publish('note:created', {
        actorId: req.user.id,
        actorUsername: req.user.username,
        role: req.user.role,
        targetId: note.id,
        details: { title: note.title },
      });

      return res.status(201).json({ note });
    } catch (err) {
      return next(err);
    }
  });

  // GET /api/notes - List own notes (admins can pass ?all=true)
  router.get('/', async (req, res, next) => {
    try {
      const includeAll = req.query.all === 'true' && req.user.role === 'admin';
      const search = typeof req.query.search === 'string' ? req.query.search.trim() : '';
      const tag = typeof req.query.tag === 'string' ? req.query.tag.trim() : '';

      const notes = await db.listNotes({
        userId: req.user.id,
        includeAll,
        search,
        tag,
      });

      return res.json({ count: notes.length, notes });
    } catch (err) {
      return next(err);
    }
  });

  // GET /api/notes/:id - Get single note (owner or admin)
  router.get('/:id', async (req, res, next) => {
    try {
      const note = await db.findNoteById(req.params.id);
      if (!note) {
        return res.status(404).json({
          error: 'Not Found',
          message: 'Note not found.',
        });
      }

      if (note.userId !== req.user.id && req.user.role !== 'admin') {
        eventBus.publish('rbac:denied', {
          actorId: req.user.id,
          actorUsername: req.user.username,
          role: req.user.role,
          targetId: note.id,
          details: { reason: 'Attempted to access another user note' },
        });
        return res.status(403).json({
          error: 'Forbidden',
          message: 'You do not have permission to view this note.',
        });
      }

      return res.json({ note });
    } catch (err) {
      return next(err);
    }
  });

  // PUT / PATCH /api/notes/:id - Update note (owner or admin)
  async function handleUpdate(req, res, next) {
    try {
      const existing = await db.findNoteById(req.params.id);
      if (!existing) {
        return res.status(404).json({
          error: 'Not Found',
          message: 'Note not found.',
        });
      }

      if (existing.userId !== req.user.id && req.user.role !== 'admin') {
        eventBus.publish('rbac:denied', {
          actorId: req.user.id,
          actorUsername: req.user.username,
          role: req.user.role,
          targetId: existing.id,
          details: { reason: 'Attempted to modify another user note' },
        });
        return res.status(403).json({
          error: 'Forbidden',
          message: 'You do not have permission to update this note.',
        });
      }

      const { title, content, tags, isPrivate } = req.body || {};
      const updates = {};

      if (title !== undefined) {
        if (typeof title !== 'string' || !title.trim() || title.trim().length > 150) {
          return res.status(400).json({
            error: 'Validation Error',
            message: 'Note title must be a non-empty string up to 150 characters.',
          });
        }
        updates.title = title.trim();
      }

      if (content !== undefined) {
        if (typeof content !== 'string' || !content.trim()) {
          return res.status(400).json({
            error: 'Validation Error',
            message: 'Note content must be a non-empty string.',
          });
        }
        updates.content = content.trim();
      }

      if (tags !== undefined) {
        updates.tags = normalizeTags(tags);
      }

      if (isPrivate !== undefined) {
        updates.isPrivate = Boolean(isPrivate);
      }

      if (Object.keys(updates).length === 0) {
        return res.status(400).json({
          error: 'Validation Error',
          message: 'Provide at least one field to update (title, content, tags, isPrivate).',
        });
      }

      const note = await db.updateNote(req.params.id, updates);

      eventBus.publish('note:updated', {
        actorId: req.user.id,
        actorUsername: req.user.username,
        role: req.user.role,
        targetId: note.id,
        details: { title: note.title },
      });

      return res.json({ note });
    } catch (err) {
      return next(err);
    }
  }

  router.put('/:id', handleUpdate);
  router.patch('/:id', handleUpdate);

  // DELETE /api/notes/:id - Delete note (owner or admin)
  router.delete('/:id', async (req, res, next) => {
    try {
      const existing = await db.findNoteById(req.params.id);
      if (!existing) {
        return res.status(404).json({
          error: 'Not Found',
          message: 'Note not found.',
        });
      }

      if (existing.userId !== req.user.id && req.user.role !== 'admin') {
        eventBus.publish('rbac:denied', {
          actorId: req.user.id,
          actorUsername: req.user.username,
          role: req.user.role,
          targetId: existing.id,
          details: { reason: 'Attempted to delete another user note' },
        });
        return res.status(403).json({
          error: 'Forbidden',
          message: 'You do not have permission to delete this note.',
        });
      }

      await db.deleteNote(req.params.id);

      eventBus.publish('note:deleted', {
        actorId: req.user.id,
        actorUsername: req.user.username,
        role: req.user.role,
        targetId: existing.id,
        details: { title: existing.title },
      });

      return res.json({
        message: 'Note deleted successfully.',
        id: existing.id,
      });
    } catch (err) {
      return next(err);
    }
  });

  return router;
}

module.exports = { createNotesRoutes };
