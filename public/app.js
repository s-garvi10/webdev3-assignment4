let token = localStorage.getItem('scp_token') || '';
let currentUser = null;
let socket = null;
let currentRoom = 'general';
let typingTimeout = null;

const el = (id) => document.getElementById(id);

async function api(path, options = {}) {
  const headers = { 'Content-Type': 'application/json', ...(options.headers || {}) };
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(path, { ...options, headers });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.message || `Request failed (${res.status})`);
  }
  return data;
}

function appendFeed(text) {
  const item = document.createElement('div');
  item.textContent = `[${new Date().toLocaleTimeString()}] ${text}`;
  el('eventFeed').prepend(item);
}

function appendChatMessage(html, cls = '') {
  const div = document.createElement('div');
  if (cls) div.className = cls;
  div.innerHTML = html;
  const box = el('chatMessages');
  box.appendChild(div);
  box.scrollTop = box.scrollHeight;
}

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

async function checkHealth() {
  try {
    const data = await api('/api/health');
    el('dbBadge').textContent = `DB: ${data.database.driver}`;
  } catch {
    el('dbBadge').textContent = 'DB: offline';
  }
}

function setAuthState(user) {
  currentUser = user;
  if (user) {
    el('authCard').classList.add('hidden');
    el('workspace').classList.remove('hidden');
    el('logoutBtn').classList.remove('hidden');
    el('currentUserLabel').textContent = `${user.username} (${user.role})`;
    connectSocket();
    loadNotes();
    loadRoomMessages(currentRoom);
  } else {
    el('authCard').classList.remove('hidden');
    el('workspace').classList.add('hidden');
    el('logoutBtn').classList.add('hidden');
    el('currentUserLabel').textContent = 'Not authenticated';
    el('socketStatusDot').classList.remove('connected');
    if (socket) {
      socket.disconnect();
      socket = null;
    }
  }
}

function connectSocket() {
  if (!token || typeof io !== 'function') return;
  if (socket) socket.disconnect();

  socket = io({ auth: { token } });

  socket.on('connect', () => {
    el('socketStatusDot').classList.add('connected');
    appendFeed('Socket.IO connected with JWT.');
  });

  socket.on('disconnect', () => {
    el('socketStatusDot').classList.remove('connected');
    appendFeed('Socket.IO disconnected.');
  });

  socket.on('connect_error', (err) => {
    appendFeed(`Socket auth error: ${err.message}`);
  });

  socket.on('users:online', (users) => {
    const list = el('onlineUsersList');
    list.innerHTML = '';
    for (const u of users) {
      const li = document.createElement('li');
      li.textContent = `${u.username} (${u.role})`;
      list.appendChild(li);
    }
  });

  socket.on('chat:message', (msg) => {
    if (msg.room !== currentRoom) return;
    appendChatMessage(
      `<strong>${escapeHtml(msg.senderUsername)}</strong> <span class="badge">${escapeHtml(
        msg.senderRole
      )}</span>: ${escapeHtml(msg.content)}`
    );
  });

  socket.on('room:system', (evt) => {
    if (evt.room === currentRoom) {
      appendChatMessage(escapeHtml(evt.message), 'msg-system');
    }
  });

  socket.on('chat:typing', (evt) => {
    if (evt.room !== currentRoom) return;
    el('typingIndicator').textContent = evt.isTyping
      ? `${evt.username} is typing...`
      : '';
  });

  socket.on('notification:event', (evt) => {
    appendFeed(`EventEmitter -> ${evt.message}`);
  });

  socket.on('notification:security', (evt) => {
    appendFeed(`Security Alert -> ${evt.type}: ${evt.data?.actorUsername || 'system'}`);
  });
}

async function loadNotes(search = '') {
  try {
    const q = search ? `?search=${encodeURIComponent(search)}` : '';
    const { notes } = await api(`/api/notes${q}`);
    const list = el('notesList');
    list.innerHTML = '';
    if (notes.length === 0) {
      list.innerHTML = '<p class="msg-system">No notes yet.</p>';
      return;
    }
    for (const note of notes) {
      const div = document.createElement('div');
      div.className = 'note-item';
      const tagsHtml = (note.tags || [])
        .map((t) => `<span class="tag">${escapeHtml(t)}</span>`)
        .join('');
      div.innerHTML = `
        <div>
          <h4>${escapeHtml(note.title)}</h4>
          <p>${escapeHtml(note.content)}</p>
          <div>${tagsHtml}</div>
        </div>
        <div class="row-tight">
          <button class="btn btn-sm" data-edit="${note.id}">Edit</button>
          <button class="btn btn-danger btn-sm" data-del="${note.id}">Delete</button>
        </div>
      `;
      div.querySelector('[data-edit]').onclick = () => {
        el('editingNoteId').value = note.id;
        el('noteTitle').value = note.title;
        el('noteContent').value = note.content;
        el('noteTags').value = (note.tags || []).join(', ');
        el('saveNoteBtn').textContent = 'Update Note';
        el('cancelEditBtn').classList.remove('hidden');
      };
      div.querySelector('[data-del]').onclick = async () => {
        await api(`/api/notes/${note.id}`, { method: 'DELETE' });
        loadNotes(el('noteSearch').value.trim());
      };
      list.appendChild(div);
    }
  } catch (err) {
    appendFeed(`Notes error: ${err.message}`);
  }
}

async function loadRoomMessages(room) {
  el('chatMessages').innerHTML = '';
  try {
    const { messages } = await api(`/api/chat/messages?room=${encodeURIComponent(room)}`);
    for (const msg of messages) {
      appendChatMessage(
        `<strong>${escapeHtml(msg.senderUsername)}</strong> <span class="badge">${escapeHtml(
          msg.senderRole
        )}</span>: ${escapeHtml(msg.content)}`
      );
    }
  } catch (err) {
    appendFeed(`Chat history error: ${err.message}`);
  }
}

// Auth tabs
document.querySelectorAll('[data-auth-tab]').forEach((btn) => {
  btn.onclick = () => {
    document.querySelectorAll('[data-auth-tab]').forEach((b) => b.classList.remove('active'));
    btn.classList.add('active');
    const mode = btn.dataset.authTab;
    el('loginForm').classList.toggle('hidden', mode !== 'login');
    el('signupForm').classList.toggle('hidden', mode !== 'signup');
  };
});

el('loginForm').onsubmit = async (e) => {
  e.preventDefault();
  el('authMessage').className = 'feedback';
  try {
    const data = await api('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({
        identifier: el('loginIdentifier').value.trim(),
        password: el('loginPassword').value,
      }),
    });
    token = data.token;
    localStorage.setItem('scp_token', token);
    setAuthState(data.user);
  } catch (err) {
    el('authMessage').className = 'feedback error';
    el('authMessage').textContent = err.message;
  }
};

el('signupForm').onsubmit = async (e) => {
  e.preventDefault();
  el('authMessage').className = 'feedback';
  try {
    const data = await api('/api/auth/signup', {
      method: 'POST',
      body: JSON.stringify({
        username: el('signupUsername').value.trim(),
        email: el('signupEmail').value.trim(),
        password: el('signupPassword').value,
        role: el('signupRole').value,
        inviteCode: el('signupInviteCode').value.trim(),
      }),
    });
    token = data.token;
    localStorage.setItem('scp_token', token);
    setAuthState(data.user);
  } catch (err) {
    el('authMessage').className = 'feedback error';
    el('authMessage').textContent = err.message;
  }
};

el('logoutBtn').onclick = async () => {
  try {
    await api('/api/auth/logout', { method: 'POST' });
  } catch {}
  token = '';
  localStorage.removeItem('scp_token');
  setAuthState(null);
};

el('noteForm').onsubmit = async (e) => {
  e.preventDefault();
  const id = el('editingNoteId').value;
  const payload = {
    title: el('noteTitle').value.trim(),
    content: el('noteContent').value.trim(),
    tags: el('noteTags')
      .value.split(',')
      .map((t) => t.trim())
      .filter(Boolean),
  };
  if (id) {
    await api(`/api/notes/${id}`, { method: 'PUT', body: JSON.stringify(payload) });
  } else {
    await api('/api/notes', { method: 'POST', body: JSON.stringify(payload) });
  }
  el('noteForm').reset();
  el('editingNoteId').value = '';
  el('saveNoteBtn').textContent = 'Add Note';
  el('cancelEditBtn').classList.add('hidden');
  loadNotes(el('noteSearch').value.trim());
};

el('cancelEditBtn').onclick = () => {
  el('noteForm').reset();
  el('editingNoteId').value = '';
  el('saveNoteBtn').textContent = 'Add Note';
  el('cancelEditBtn').classList.add('hidden');
};

el('noteSearch').oninput = () => loadNotes(el('noteSearch').value.trim());

el('roomSelect').onchange = () => {
  currentRoom = el('roomSelect').value;
  if (socket) socket.emit('room:join', { room: currentRoom });
  loadRoomMessages(currentRoom);
};

el('joinRoomBtn').onclick = () => {
  const custom = el('customRoomInput').value.trim();
  if (!custom) return;
  if (![...el('roomSelect').options].some((o) => o.value === custom)) {
    const opt = new Option(`#${custom}`, custom);
    el('roomSelect').add(opt);
  }
  el('roomSelect').value = custom;
  currentRoom = custom;
  el('customRoomInput').value = '';
  if (socket) socket.emit('room:join', { room: currentRoom });
  loadRoomMessages(currentRoom);
};

el('chatInput').oninput = () => {
  if (!socket) return;
  socket.emit('chat:typing', { room: currentRoom, isTyping: true });
  clearTimeout(typingTimeout);
  typingTimeout = setTimeout(() => {
    socket.emit('chat:typing', { room: currentRoom, isTyping: false });
  }, 1000);
};

el('chatForm').onsubmit = (e) => {
  e.preventDefault();
  const content = el('chatInput').value.trim();
  if (!content || !socket) return;
  socket.emit('chat:message', { room: currentRoom, content }, (ack) => {
    if (ack && !ack.ok) appendFeed(`Chat error: ${ack.error}`);
  });
  socket.emit('chat:typing', { room: currentRoom, isTyping: false });
  el('chatInput').value = '';
};

el('refreshAdminBtn').onclick = async () => {
  const out = el('adminOutput');
  out.innerHTML = '';
  try {
    const logs = await api('/api/admin/audit-logs?limit=10');
    const summary = document.createElement('div');
    summary.innerHTML = `<strong>Audit Logs (${logs.count}):</strong>`;
    out.appendChild(summary);
    for (const log of logs.logs) {
      const row = document.createElement('div');
      row.textContent = `${log.event} | ${log.actorUsername || 'anon'} (${log.role || '-'})`;
      out.appendChild(row);
    }
  } catch (err) {
    out.innerHTML = `<div class="feedback error">RBAC Denied: ${escapeHtml(err.message)}</div>`;
  }
};

(async function init() {
  await checkHealth();
  if (token) {
    try {
      const { user } = await api('/api/auth/me');
      setAuthState(user);
    } catch {
      token = '';
      localStorage.removeItem('scp_token');
    }
  }
})();
