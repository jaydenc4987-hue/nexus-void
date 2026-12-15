// Client-side state store + Socket.IO wiring for Nexus Void.

import { createBus, loadJson, saveJson, removeKey } from './util.js';

export const bus = createBus();
export const socket = window.io({ path: '/socket.io' });

export const state = {
  connected: socket.connected,
  roomId: null,
  you: null,
  members: [],
  channels: [],
  messages: {},
  docs: [],
  games: [],
  watch: null,
  presence: [],
  typing: {},
  activeTab: 'chat',
  activeChannel: 'general',
  activeDocId: null,
  activeGameId: null,
  unread: {},
  clockOffset: 0,
};

export function activeChatChannel() {
  if (state.activeTab === 'chat') return state.activeChannel;
  if (state.activeTab === 'watch') return 'watch';
  return null;
}

export const actions = {
  emit(event, payload = {}) {
    return new Promise((resolve) => {
      if (!socket.connected) { resolve({ error: 'Still connecting — try again in a second.' }); return; }
      socket.timeout(9000).emit(event, payload, (err, res) => {
        if (err) resolve({ error: 'The server did not respond. Try again.' });
        else resolve(res && typeof res === 'object' ? res : { ok: true });
      });
    });
  },

  sendChat(channelId, text) { return actions.emit('chat:send', { channelId, text }); },
  setTyping(channelId) { if (socket.connected) socket.emit('chat:typing', { channelId }); },

  createDoc(title) { return actions.emit('doc:create', { title }); },
  setDocTitle(docId, title) { return actions.emit('doc:setTitle', { docId, title }); },
  updateBlock(docId, blockId, content) { return actions.emit('doc:updateBlock', { docId, blockId, content }); },
  addBlock(docId, afterBlockId, type) { return actions.emit('doc:addBlock', { docId, afterBlockId, type }); },
  removeBlock(docId, blockId) { return actions.emit('doc:removeBlock', { docId, blockId }); },
  setDocPresence(docId, blockId) { if (socket.connected) socket.emit('doc:presence', { docId: docId ?? null, blockId: blockId ?? null }); },

  createGame(type) { return actions.emit('game:create', { type }); },
  joinGame(gameId, seat) { return actions.emit('game:join', { gameId, seat }); },
  leaveGame(gameId) { return actions.emit('game:leave', { gameId }); },
  gameMove(gameId, move) { return actions.emit('game:move', { gameId, move }); },
  resetGame(gameId) { return actions.emit('game:reset', { gameId }); },

  setWatchSource(url, kind) { return actions.emit('watch:setSource', { url, kind: url ? undefined : (kind ?? 'ambient') }); },
  watchControl(action, time) { return actions.emit('watch:control', { action, time }); },

  joinRoom(roomId, name, memberId) { return actions.emit('room:join', { roomId, name, memberId }); },
  createRoom(name) { return actions.emit('room:create', { name }); },

  setTab(tab) {
    state.activeTab = tab;
    if (tab === 'chat') state.unread[state.activeChannel] = 0;
    if (tab === 'watch') state.unread.watch = 0;
    bus.emit('tab', tab);
    bus.emit('unread');
  },

  leaveHub() {
    if (socket.connected) socket.emit('room:leave', {});
    state.roomId = null;
    state.you = null;
    state.members = [];
    state.messages = {};
    state.docs = [];
    state.games = [];
    state.watch = null;
    state.presence = [];
    state.typing = {};
    state.unread = {};
    state.activeDocId = null;
    state.activeGameId = null;
    removeKey('nv:session');
    bus.emit('left');
  },
};

function resetTyping() { state.typing = {}; }

socket.on('connect', () => {
  state.connected = true;
  bus.emit('connection');
  // Re-joining after a dropped connection (server keeps members in memory).
  if (state.roomId && state.you) {
    actions.emit('room:join', { roomId: state.roomId, name: state.you.name, memberId: state.you.id });
  }
});

socket.on('disconnect', () => {
  state.connected = false;
  bus.emit('connection');
});

socket.on('room:state', (data) => {
  state.roomId = data.roomId;
  state.clockOffset = data.serverNow - Date.now();
  state.you = data.you;
  state.members = data.members ?? [];
  state.channels = data.channels ?? [];
  state.messages = data.messages ?? {};
  state.docs = data.docs ?? [];
  state.games = data.games ?? [];
  state.watch = data.watch ?? null;
  state.presence = (data.presence ?? []).map((p) => ({ ...p, _local: Date.now() }));
  resetTyping();
  state.unread = {};
  if (!state.channels.some((c) => c.id === state.activeChannel)) {
    state.activeChannel = state.channels[0]?.id ?? 'general';
  }
  if (!state.docs.some((d) => d.id === state.activeDocId)) state.activeDocId = state.docs[0]?.id ?? null;
  if (!state.games.some((g) => g.id === state.activeGameId)) state.activeGameId = null;
  saveJson('nv:session', { roomId: data.roomId, memberId: data.you.id, name: data.you.name });
  saveJson('nv:name', data.you.name);
  bus.emit('room-state', data);
});

socket.on('room:members', (members) => {
  state.members = members ?? [];
  bus.emit('members');
});

socket.on('chat:message', ({ channelId, message }) => {
  if (!state.messages[channelId]) state.messages[channelId] = [];
  state.messages[channelId].push(message);
  if (state.messages[channelId].length > 250) state.messages[channelId].splice(0, state.messages[channelId].length - 250);
  if (activeChatChannel() !== channelId) {
    state.unread[channelId] = (state.unread[channelId] ?? 0) + 1;
    bus.emit('unread');
  }
  bus.emit('chat-message', { channelId, message });
});

socket.on('chat:system', (payload) => {
  state.messages.general?.push({
    id: `sys-${payload.at}-${Math.random().toString(36).slice(2, 7)}`,
    system: true,
    channelId: 'general',
    text: payload.text,
    at: payload.at,
  });
  bus.emit('chat-message', { channelId: 'general', message: state.messages.general.at(-1) });
});

socket.on('chat:typing', (payload) => {
  if (!payload?.memberId) return;
  if (payload.memberId === state.you?.id) return;
  state.typing[payload.memberId] = { channelId: payload.channelId, name: payload.name, color: payload.color, at: Date.now() };
  bus.emit('typing');
});

socket.on('doc:created', ({ doc }) => {
  if (!doc) return;
  if (!state.docs.some((d) => d.id === doc.id)) state.docs.push(doc);
  bus.emit('docs');
});

socket.on('doc:op', (payload) => {
  const doc = state.docs.find((d) => d.id === payload.docId);
  if (!doc) return;
  if (payload.op === 'update' && payload.block) {
    const block = doc.blocks.find((b) => b.id === payload.block.id);
    if (block) Object.assign(block, payload.block);
  } else if (payload.op === 'add' && payload.block) {
    if (!doc.blocks.some((b) => b.id === payload.block.id)) {
      const index = payload.afterBlockId ? doc.blocks.findIndex((b) => b.id === payload.afterBlockId) : -1;
      if (index === -1) doc.blocks.push(payload.block);
      else doc.blocks.splice(index + 1, 0, payload.block);
    }
  } else if (payload.op === 'remove') {
    doc.blocks = doc.blocks.filter((b) => b.id !== payload.blockId);
  } else if (payload.op === 'title') {
    doc.title = payload.title;
  }
  bus.emit('doc:op', payload);
});

socket.on('doc:presence', (payload) => {
  if (!payload?.memberId) return;
  if (payload.left || !payload.docId) {
    state.presence = state.presence.filter((p) => p.memberId !== payload.memberId);
  } else {
    const entry = { ...payload, _local: Date.now() };
    const index = state.presence.findIndex((p) => p.memberId === payload.memberId);
    if (index === -1) state.presence.push(entry);
    else state.presence[index] = entry;
  }
  bus.emit('presence');
});

socket.on('game:updated', ({ game }) => {
  if (!game) return;
  const index = state.games.findIndex((g) => g.id === game.id);
  if (index === -1) state.games.push(game);
  else state.games[index] = game;
  if (!state.activeGameId) state.activeGameId = game.id;
  bus.emit('games', game);
});

socket.on('watch:state', ({ watch }) => {
  if (!watch) return;
  state.watch = watch;
  state.clockOffset = watch.now - Date.now();
  bus.emit('watch', watch);
});

export function getSavedSession() {
  return loadJson('nv:session', null);
}

export function getSavedName() {
  const session = getSavedSession();
  return loadJson('nv:name', '') || session?.name || '';
}
