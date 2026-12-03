const test = require('node:test');
const assert = require('node:assert/strict');
const { startServer } = require('../src/server');

/**
 * Helper to open a Socket.IO v4 WebSocket connection using Node.js built-in WebSocket.
 */
function connectSocketIO(port, token) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/socket.io/?EIO=4&transport=websocket`);
    const events = [];
    const waiters = [];

    function dispatchEvent(name, data) {
      events.push({ name, data });
      for (let i = waiters.length - 1; i >= 0; i--) {
        if (waiters[i].name === name) {
          const w = waiters.splice(i, 1)[0];
          w.resolve(data);
        }
      }
    }

    function waitForEvent(name, timeoutMs = 3000) {
      const existing = events.find((e) => e.name === name);
      if (existing) return Promise.resolve(existing.data);
      return new Promise((res, rej) => {
        const timer = setTimeout(() => {
          rej(new Error(`Timed out waiting for Socket.IO event "${name}"`));
        }, timeoutMs);
        waiters.push({
          name,
          resolve: (d) => {
            clearTimeout(timer);
            res(d);
          },
        });
      });
    }

    ws.addEventListener('message', (msgEvent) => {
      const raw = String(msgEvent.data);

      // Engine.IO ping -> pong
      if (raw === '2') {
        ws.send('3');
        return;
      }

      // Engine.IO open -> send Socket.IO CONNECT with auth payload
      if (raw.startsWith('0')) {
        const connectPacket = token ? `40${JSON.stringify({ token })}` : '40';
        ws.send(connectPacket);
        return;
      }

      // Socket.IO CONNECT ack
      if (raw.startsWith('40')) {
        resolve({
          ws,
          waitForEvent,
          emitEvent(eventName, payload) {
            ws.send(`42${JSON.stringify([eventName, payload])}`);
          },
          close() {
            ws.close();
          },
        });
        return;
      }

      // Socket.IO CONNECT_ERROR
      if (raw.startsWith('44')) {
        const errPayload = JSON.parse(raw.slice(2));
        ws.close();
        reject(new Error(errPayload.message || 'Socket.IO connection rejected'));
        return;
      }

      // Socket.IO EVENT packet: 42["eventName", data]
      if (raw.startsWith('42')) {
        const [eventName, data] = JSON.parse(raw.slice(2));
        dispatchEvent(eventName, data);
      }
    });

    ws.addEventListener('error', (err) => {
      reject(err);
    });
  });
}

test('Secure Connect Platform End-to-End Flow', async (t) => {
  const srv = await startServer(
    {
      port: 0,
      dbClient: 'sqlite',
      sqlitePath: ':memory:',
      jwtSecret: 'test_secret_key_for_platform_verification_1234',
      bcryptSaltRounds: 4,
      adminInviteCode: 'test-admin-invite',
    },
    { quiet: true }
  );

  const baseUrl = `http://127.0.0.1:${srv.port}`;

  t.after(async () => {
    await srv.stop();
  });

  async function request(path, { method = 'GET', token, body } = {}) {
    const headers = { 'Content-Type': 'application/json' };
    if (token) headers.Authorization = `Bearer ${token}`;
    const res = await fetch(`${baseUrl}${path}`, {
      method,
      headers,
      body: body ? JSON.stringify(body) : undefined,
    });
    const data = await res.json();
    return { status: res.status, data };
  }

  let aliceToken = '';
  let bobToken = '';
  let adminToken = '';
  let aliceNoteId = '';

  await t.test('Health check reports active sqlite driver', async () => {
    const res = await request('/api/health');
    assert.equal(res.status, 200);
    assert.equal(res.data.status, 'ok');
    assert.equal(res.data.database.driver, 'sqlite');
  });

  await t.test('Signup prevents privilege escalation without invite code and hashes passwords', async () => {
    const badSignup = await request('/api/auth/signup', {
      method: 'POST',
      body: {
        username: 'attacker',
        email: 'attacker@example.com',
        password: 'Password123!',
        role: 'admin',
      },
    });
    assert.equal(badSignup.status, 403);

    const aliceRes = await request('/api/auth/signup', {
      method: 'POST',
      body: {
        username: 'alice',
        email: 'alice@example.com',
        password: 'Password123!',
      },
    });
    assert.equal(aliceRes.status, 201);
    assert.ok(aliceRes.data.token);
    assert.equal(aliceRes.data.user.role, 'user');
    assert.equal(aliceRes.data.user.passwordHash, undefined);
    aliceToken = aliceRes.data.token;

    const storedAlice = await srv.db.findUserByEmail('alice@example.com');
    assert.ok(storedAlice.passwordHash.startsWith('$2'));
    assert.notEqual(storedAlice.passwordHash, 'Password123!');

    const bobRes = await request('/api/auth/signup', {
      method: 'POST',
      body: {
        username: 'bob',
        email: 'bob@example.com',
        password: 'Password123!',
      },
    });
    assert.equal(bobRes.status, 201);
    bobToken = bobRes.data.token;

    const adminRes = await request('/api/auth/signup', {
      method: 'POST',
      body: {
        username: 'superadmin',
        email: 'admin@example.com',
        password: 'Password123!',
        role: 'admin',
        inviteCode: 'test-admin-invite',
      },
    });
    assert.equal(adminRes.status, 201);
    assert.equal(adminRes.data.user.role, 'admin');
    adminToken = adminRes.data.token;
  });

  await t.test('Login verifies bcrypt password and protected /api/auth/me rejects unauthenticated access', async () => {
    const noAuth = await request('/api/auth/me');
    assert.equal(noAuth.status, 401);

    const wrongPass = await request('/api/auth/login', {
      method: 'POST',
      body: { email: 'alice@example.com', password: 'WrongPassword!' },
    });
    assert.equal(wrongPass.status, 401);

    const loginOk = await request('/api/auth/login', {
      method: 'POST',
      body: { identifier: 'alice', password: 'Password123!' },
    });
    assert.equal(loginOk.status, 200);
    assert.ok(loginOk.data.token);

    const meRes = await request('/api/auth/me', { token: loginOk.data.token });
    assert.equal(meRes.status, 200);
    assert.equal(meRes.data.user.username, 'alice');
  });

  await t.test('Secure Notes CRUD enforces ownership and emits EventEmitter events', async () => {
    const eventsSeen = [];
    const listener = (rec) => eventsSeen.push(rec.event);
    srv.eventBus.on('note:created', listener);
    srv.eventBus.on('note:updated', listener);

    const createRes = await request('/api/notes', {
      method: 'POST',
      token: aliceToken,
      body: {
        title: 'JWT Architecture',
        content: 'Store signing secrets in .env using dotenv.',
        tags: ['security', 'jwt'],
      },
    });
    assert.equal(createRes.status, 201);
    aliceNoteId = createRes.data.note.id;

    // Bob cannot read or delete Alice's note
    const bobRead = await request(`/api/notes/${aliceNoteId}`, { token: bobToken });
    assert.equal(bobRead.status, 403);

    const bobDelete = await request(`/api/notes/${aliceNoteId}`, {
      method: 'DELETE',
      token: bobToken,
    });
    assert.equal(bobDelete.status, 403);

    // Alice can list, update, and later delete her note
    const listRes = await request('/api/notes?search=JWT', { token: aliceToken });
    assert.equal(listRes.status, 200);
    assert.equal(listRes.data.count, 1);

    const updateRes = await request(`/api/notes/${aliceNoteId}`, {
      method: 'PUT',
      token: aliceToken,
      body: { title: 'JWT & bcrypt Architecture' },
    });
    assert.equal(updateRes.status, 200);
    assert.equal(updateRes.data.note.title, 'JWT & bcrypt Architecture');

    assert.deepEqual(eventsSeen, ['note:created', 'note:updated']);
    srv.eventBus.off('note:created', listener);
    srv.eventBus.off('note:updated', listener);
  });

  await t.test('RBAC restricts admin routes and persists EventEmitter audit logs', async () => {
    const userDenied = await request('/api/admin/users', { token: aliceToken });
    assert.equal(userDenied.status, 403);

    const adminUsers = await request('/api/admin/users', { token: adminToken });
    assert.equal(adminUsers.status, 200);
    assert.equal(adminUsers.data.count, 3);

    const bobUser = adminUsers.data.users.find((u) => u.username === 'bob');
    const promoteRes = await request(`/api/admin/users/${bobUser.id}/role`, {
      method: 'PATCH',
      token: adminToken,
      body: { role: 'moderator' },
    });
    assert.equal(promoteRes.status, 200);
    assert.equal(promoteRes.data.user.role, 'moderator');

    // Moderator can now view audit logs, but still cannot list users
    const modLogs = await request('/api/admin/audit-logs', { token: bobToken });
    assert.equal(modLogs.status, 200);
    assert.ok(modLogs.data.logs.some((l) => l.event === 'rbac:denied'));

    const modUsers = await request('/api/admin/users', { token: bobToken });
    assert.equal(modUsers.status, 403);
  });

  await t.test('Socket.IO authenticates JWT handshake and delivers real-time messages', async () => {
    await assert.rejects(() => connectSocketIO(srv.port, ''), /Authentication token is required/);
    await assert.rejects(() => connectSocketIO(srv.port, 'bad.jwt.token'), /Invalid authentication token/);

    const aliceSocket = await connectSocketIO(srv.port, aliceToken);
    const bobSocket = await connectSocketIO(srv.port, bobToken);

    await aliceSocket.waitForEvent('connection:ready');
    await bobSocket.waitForEvent('connection:ready');

    const incomingPromise = bobSocket.waitForEvent('chat:message');
    aliceSocket.emitEvent('chat:message', {
      room: 'general',
      content: 'Hello from Alice over Socket.IO!',
    });

    const received = await incomingPromise;
    assert.equal(received.senderUsername, 'alice');
    assert.equal(received.content, 'Hello from Alice over Socket.IO!');
    assert.equal(received.room, 'general');

    aliceSocket.close();
    bobSocket.close();

    // Verify message persisted in chat history REST endpoint
    const historyRes = await request('/api/chat/messages?room=general', { token: bobToken });
    assert.equal(historyRes.status, 200);
    assert.equal(historyRes.data.count, 1);
    assert.equal(historyRes.data.messages[0].content, 'Hello from Alice over Socket.IO!');
  });

  await t.test('Logout revokes JWT token immediately', async () => {
    const logoutRes = await request('/api/auth/logout', {
      method: 'POST',
      token: aliceToken,
    });
    assert.equal(logoutRes.status, 200);

    const afterLogout = await request('/api/auth/me', { token: aliceToken });
    assert.equal(afterLogout.status, 401);
  });
});
