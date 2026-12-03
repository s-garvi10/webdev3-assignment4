# Secure Connect & Communication Platform

Backend security and real-time communication lab built strictly with **Node.js**, **Express.js**, **JWT (`jsonwebtoken`)**, **bcrypt**, **dotenv**, **Socket.IO**, and **MongoDB** (with a zero-dependency Node.js `node:sqlite` fallback when `DB_CLIENT=auto` and MongoDB is not running).

## Features
- **Custom Signup & Login (`bcrypt` + `jsonwebtoken`)**: Password hashing with configurable salt rounds, credential verification, signed JWTs with `jti` revocation on logout, and invite-code protection against role escalation.
- **Protected Routes & RBAC**: `authenticateToken` JWT middleware + `authorizeRoles('admin', 'moderator')` role-based access control.
- **Secure Notes API**: Full CRUD (`/api/notes`) with per-user ownership enforcement, search/tag filtering, and admin oversight.
- **Real-Time Communication (`Socket.IO`)**: JWT-authenticated WebSocket handshake, room chat (`#general`, `#engineering`, custom rooms), typing indicators, online user presence, private DMs, and persisted message history.
- **Event-Driven Architecture (`EventEmitter`)**: Centralized `AppEventBus` emitting `auth:*`, `rbac:*`, `note:*`, and `chat:*` events to audit-log persistence and real-time Socket.IO notification listeners.
- **Interactive Test Client**: Served at `http://localhost:3000/` using Express static files and `/socket.io/socket.io.js`.
