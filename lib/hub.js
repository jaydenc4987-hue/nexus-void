// In-memory state for Nexus Void hubs: members, chat, docs, games and watch sync.
// All real-time state lives in server memory for the lifetime of the process.

import { randomUUID } from 'node:crypto';
import { applyMove, createGameState, isValidGameType, resetGameState } from './games.js';
import { parseMediaUrl } from './media.js';

export const LIMITS = {
  maxRooms: 200,
  maxMembers: 16,
  maxChannels: 6,
  maxMessagesPerChannel: 250,
  maxMessageLength: 2000,
  maxNameLength: 24,
  maxDocs: 24,
  maxDocTitle: 80,
  maxBlocks: 200,
  maxBlockContent: 6000,
  maxGames: 12,
  maxTitleLength: 90,
};

const PALETTE = ['#7c5cff', '#22d3ee', '#f472b6', '#34d399', '#fbbf24', '#fb7185', '#60a5fa', '#a3e635'];
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const BLOCK_TYPES = new Set(['text', 'heading', 'code']);

export function sanitizeName(raw) {
  const cleaned = String(raw ?? '')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/[<>"'`\\]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, LIMITS.maxNameLength)
    .trim();
  return cleaned || 'Wanderer';
}

export function sanitizeText(raw, max) {
  // Strip control characters (keeping newlines and tabs for docs/code) and cap length.
  // Output is always rendered as text, never as HTML, on the client.
  // eslint-disable-next-line no-control-regex
  return String(raw ?? '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').slice(0, max);
}

function newId(prefix) {
  return `${prefix}-${randomUUID().slice(0, 8)}`;
}

export class Hub {
  constructor({ broadcast, now } = {}) {
    this.rooms = new Map();
    this.broadcast = broadcast ?? (() => {});
    this.now = now ?? (() => Date.now());
  }

  roomCount() { return this.rooms.size; }

  memberCount() {
    let total = 0;
    for (const room of this.rooms.values()) total += room.members.size;
    return total;
  }

  getRoom(code) {
    if (typeof code !== 'string') return null;
    return this.rooms.get(code.trim().toUpperCase()) ?? null;
  }

  roomInfo(code) {
    const room = this.getRoom(code);
    if (!room) return null;
    return {
      code: room.id,
      members: room.members.size,
      channels: room.channels.map((c) => c.name),
      docs: room.docs.size,
      games: room.games.size,
    };
  }

  _emit(room, event, payload, exceptSocketId = null) {
    this.broadcast(room.id, event, payload, exceptSocketId ?? null);
  }

  _member(code, memberId) {
    const room = this.getRoom(code);
    if (!room) return { error: 'This hub no longer exists.' };
    const member = room.members.get(memberId);
    if (!member) return { error: 'You are not in this hub.' };
    return { room, member };
  }

  createRoom() {
    if (this.rooms.size >= LIMITS.maxRooms) {
      return { error: 'Too many hubs are active right now — try again in a moment.' };
    }
    let id;
    do {
      id = Array.from({ length: 6 }, () => CODE_ALPHABET[Math.floor(Math.random() * CODE_ALPHABET.length)]).join('');
    } while (this.rooms.has(id));

    const now = this.now();
    const room = {
      id,
      created: now,
      touched: now,
      emptySince: now,
      members: new Map(),
      channels: [
        { id: 'general', name: 'general', topic: 'Hub-wide chatter' },
        { id: 'hangout', name: 'hangout', topic: 'Chill lounge' },
        { id: 'watch', name: 'watch', topic: 'Live watch-party chat' },
      ],
      messages: new Map(),
      docs: new Map(),
      games: new Map(),
      typing: new Map(),
      presence: new Map(),
      watch: { kind: 'ambient', url: '', title: 'Void Drift', playing: true, time: 0, at: now, by: null },
      colorCursor: 0,
    };
    for (const channel of room.channels) room.messages.set(channel.id, []);

    const doc = this._blankDoc('Welcome to Nexus Void', 'system', now);
    doc.blocks = [
      { id: newId('b'), type: 'heading', content: 'Welcome to Nexus Void', version: 1, by: null, at: now },
      { id: newId('b'), type: 'text', content: 'This doc is live. Everyone in the hub can edit it at the same time — open the invite link in a second browser to see it sync.', version: 1, by: null, at: now },
      { id: newId('b'), type: 'text', content: 'Use the buttons under the page to add notes, headings or code blocks.', version: 1, by: null, at: now },
    ];
    room.docs.set(doc.id, doc);

    this.rooms.set(id, room);
    return { room };
  }

  joinRoom(code, { name, memberId, socketId } = {}) {
    const room = this.getRoom(code);
    if (!room) {
      return { error: 'That hub code was not found. It may have expired after a restart — create a new hub.', code: 'ROOM_NOT_FOUND' };
    }
    const now = this.now();
    room.touched = now;

    let member = memberId ? room.members.get(memberId) : null;
    if (member) {
      member.name = sanitizeName(name) || member.name;
      if (socketId) member.socketId = socketId;
      member.online = true;
      member.lastSeen = now;
      room.emptySince = null;
      return { room, member };
    }

    if (room.members.size >= LIMITS.maxMembers) {
      return { error: `This hub is full (${LIMITS.maxMembers} members max).`, code: 'ROOM_FULL' };
    }

    const base = sanitizeName(name);
    const taken = new Set([...room.members.values()].map((m) => m.name));
    let unique = base;
    let suffix = 2;
    while (taken.has(unique)) {
      unique = `${base} ${suffix}`.slice(0, LIMITS.maxNameLength);
      suffix += 1;
    }

    const usedColors = new Set([...room.members.values()].map((m) => m.color));
    const color = PALETTE.find((c) => !usedColors.has(c)) ?? PALETTE[room.colorCursor++ % PALETTE.length];

    member = { id: newId('m'), name: unique, color, socketId: socketId ?? null, joinedAt: now, lastSeen: now, online: true };
    room.members.set(member.id, member);
    room.emptySince = null;
    return { room, member };
  }

  leaveRoom(code, memberId, socketId = null) {
    const room = this.getRoom(code);
    if (!room) return;
    const member = room.members.get(memberId);
    if (!member) return;
    if (socketId && member.socketId && member.socketId !== socketId) return;

    room.members.delete(memberId);
    room.typing.delete(memberId);
    room.presence.delete(memberId);

    for (const game of room.games.values()) {
      const seat = game.players.indexOf(memberId);
      if (seat === -1) continue;
      game.players[seat] = null;
      const fresh = createGameState(game.type);
      Object.assign(game.state, fresh, { round: game.round, status: 'waiting' });
      this._emit(room, 'game:updated', { game: this.gameView(game, room) });
    }

    this._emit(room, 'doc:presence', { memberId, docId: null, blockId: null, name: member.name, color: member.color, left: true });
    this._emit(room, 'room:members', this.membersView(room));

    room.touched = this.now();
    if (room.members.size === 0) room.emptySince = room.touched;
  }

  // ---------------------------------------------------------------- chat

  sendMessage(code, memberId, channelId, text) {
    const { room, member, error } = this._member(code, memberId);
    if (error) return { error };
    if (!room.messages.has(channelId)) return { error: 'Unknown channel.' };

    const clean = sanitizeText(text, LIMITS.maxMessageLength).trim();
    if (!clean) return { error: 'Message is empty.' };

    const now = this.now();
    const message = { id: newId('msg'), channelId, memberId: member.id, name: member.name, color: member.color, text: clean, at: now };
    const list = room.messages.get(channelId);
    list.push(message);
    if (list.length > LIMITS.maxMessagesPerChannel) list.splice(0, list.length - LIMITS.maxMessagesPerChannel);

    room.typing.delete(memberId);
    room.touched = now;
    this._emit(room, 'chat:message', { channelId, message });
    return { ok: true, message };
  }

  typing(code, memberId, channelId) {
    const { room, member, error } = this._member(code, memberId);
    if (error) return { error };
    if (!room.messages.has(channelId)) return { error: 'Unknown channel.' };
    room.typing.set(memberId, { channelId, at: this.now() });
    this._emit(room, 'chat:typing', { channelId, memberId: member.id, name: member.name, color: member.color, typing: true }, member.socketId);
    return { ok: true };
  }

  typingList(room, channelId) {
    const now = this.now();
    return [...room.typing.values()]
      .filter((t) => t.channelId === channelId && now - t.at < 5000)
      .map((t) => t.memberId);
  }

  // ---------------------------------------------------------------- docs

  _blankDoc(title, ownerId, now) {
    return {
      id: newId('doc'),
      title: sanitizeText(title, LIMITS.maxDocTitle).trim() || 'Untitled doc',
      ownerId,
      created: now,
      blocks: [{ id: newId('b'), type: 'text', content: '', version: 1, by: null, at: now }],
    };
  }

  createDoc(code, memberId, title) {
    const { room, member, error } = this._member(code, memberId);
    if (error) return { error };
    if (room.docs.size >= LIMITS.maxDocs) return { error: `This hub already has ${LIMITS.maxDocs} docs.` };

    const now = this.now();
    const doc = this._blankDoc(title || 'Untitled doc', member.id, now);
    room.docs.set(doc.id, doc);
    room.touched = now;
    this._emit(room, 'doc:created', { doc: this.publicDoc(doc) });
    return { ok: true, doc: this.publicDoc(doc) };
  }

  setDocPresence(code, memberId, docId, blockId) {
    const { room, member, error } = this._member(code, memberId);
    if (error) return { error };
    if (docId && !room.docs.has(docId)) return { error: 'Doc not found.' };

    const entry = { memberId: member.id, name: member.name, color: member.color, docId: docId ?? null, blockId: blockId ?? null, at: this.now() };
    room.presence.set(member.id, entry);
    this._emit(room, 'doc:presence', entry, member.socketId);
    return { ok: true };
  }

  updateBlock(code, memberId, docId, blockId, content) {
    const { room, member, error } = this._member(code, memberId);
    if (error) return { error };
    const doc = room.docs.get(docId);
    if (!doc) return { error: 'Doc not found.' };
    const block = doc.blocks.find((b) => b.id === blockId);
    if (!block) return { error: 'That block no longer exists.' };

    const now = this.now();
    block.content = sanitizeText(content, LIMITS.maxBlockContent);
    block.version += 1;
    block.by = member.id;
    block.at = now;
    room.touched = now;

    const payload = {
      docId,
      op: 'update',
      block: { ...block },
      by: { id: member.id, name: member.name, color: member.color },
    };
    this._emit(room, 'doc:op', payload);
    return { ok: true, block: payload.block };
  }

  addBlock(code, memberId, docId, afterBlockId, type) {
    const { room, member, error } = this._member(code, memberId);
    if (error) return { error };
    const doc = room.docs.get(docId);
    if (!doc) return { error: 'Doc not found.' };
    if (doc.blocks.length >= LIMITS.maxBlocks) return { error: 'This doc is full — add blocks in a new doc.' };

    const now = this.now();
    const block = { id: newId('b'), type: BLOCK_TYPES.has(type) ? type : 'text', content: '', version: 1, by: member.id, at: now };
    const index = afterBlockId ? doc.blocks.findIndex((b) => b.id === afterBlockId) : -1;
    if (index === -1) doc.blocks.push(block);
    else doc.blocks.splice(index + 1, 0, block);
    room.touched = now;

    this._emit(room, 'doc:op', {
      docId,
      op: 'add',
      block: { ...block },
      afterBlockId: index === -1 ? null : afterBlockId,
      by: { id: member.id, name: member.name, color: member.color },
    });
    return { ok: true, block: { ...block } };
  }

  removeBlock(code, memberId, docId, blockId) {
    const { room, error } = this._member(code, memberId);
    if (error) return { error };
    const doc = room.docs.get(docId);
    if (!doc) return { error: 'Doc not found.' };
    if (doc.blocks.length <= 1) return { error: 'A doc needs at least one block.' };
    const index = doc.blocks.findIndex((b) => b.id === blockId);
    if (index === -1) return { error: 'That block no longer exists.' };

    doc.blocks.splice(index, 1);
    room.touched = this.now();
    this._emit(room, 'doc:op', { docId, op: 'remove', blockId, by: { id: memberId } });
    return { ok: true };
  }

  setDocTitle(code, memberId, docId, title) {
    const { room, member, error } = this._member(code, memberId);
    if (error) return { error };
    const doc = room.docs.get(docId);
    if (!doc) return { error: 'Doc not found.' };

    doc.title = sanitizeText(title, LIMITS.maxDocTitle).trim() || 'Untitled doc';
    room.touched = this.now();
    this._emit(room, 'doc:op', { docId, op: 'title', title: doc.title, by: { id: member.id, name: member.name, color: member.color } });
    return { ok: true, title: doc.title };
  }

  // ---------------------------------------------------------------- games

  createGame(code, memberId, type) {
    const { room, member, error } = this._member(code, memberId);
    if (error) return { error };
    if (!isValidGameType(type)) return { error: 'Unknown game type.' };

    if (room.games.size >= LIMITS.maxGames) {
      const cutoff = this.now() - 20 * 60 * 1000;
      for (const [id, game] of room.games) {
        const bothSeated = game.players[0] && game.players[1];
        const settled = game.state.status === 'won' || game.state.status === 'draw';
        if (settled && game.created < cutoff && !bothSeated) room.games.delete(id);
      }
      if (room.games.size >= LIMITS.maxGames) return { error: 'This hub has too many open tables right now.' };
    }

    const now = this.now();
    const game = {
      id: newId('g'),
      type,
      state: createGameState(type),
      players: [member.id, null],
      round: 0,
      created: now,
      creatorId: member.id,
    };
    room.games.set(game.id, game);
    room.touched = now;
    const view = this.gameView(game, room);
    this._emit(room, 'game:updated', { game: view });
    return { ok: true, game: view };
  }

  joinGame(code, memberId, gameId, seat) {
    const { room, member, error } = this._member(code, memberId);
    if (error) return { error };
    const game = room.games.get(gameId);
    if (!game) return { error: 'That table is gone.' };
    if (game.players.includes(member.id)) return { error: 'You already have a seat at this table.' };

    let target = Number.isInteger(seat) ? seat : -1;
    if (target < 0 || target > 1 || game.players[target]) {
      target = game.players[0] === null ? 0 : game.players[1] === null ? 1 : -1;
    }
    if (target === -1) return { error: 'Both seats are taken — you can watch this one.' };

    game.players[target] = member.id;
    if (game.players[0] && game.players[1]) {
      Object.assign(game.state, createGameState(game.type), {
        round: game.round,
        status: 'playing',
        turn: game.round % 2,
      });
    }
    room.touched = this.now();
    const view = this.gameView(game, room);
    this._emit(room, 'game:updated', { game: view });
    return { ok: true, game: view };
  }

  leaveGame(code, memberId, gameId) {
    const { room, member, error } = this._member(code, memberId);
    if (error) return { error };
    const game = room.games.get(gameId);
    if (!game) return { error: 'That table is gone.' };
    const seat = game.players.indexOf(member.id);
    if (seat === -1) return { error: 'You do not have a seat here.' };

    game.players[seat] = null;
    Object.assign(game.state, createGameState(game.type), { round: game.round, status: 'waiting' });
    room.touched = this.now();
    const view = this.gameView(game, room);
    this._emit(room, 'game:updated', { game: view });
    return { ok: true, game: view };
  }

  moveGame(code, memberId, gameId, move) {
    const { room, member, error } = this._member(code, memberId);
    if (error) return { error };
    const game = room.games.get(gameId);
    if (!game) return { error: 'That table is gone.' };
    const seat = game.players.indexOf(member.id);
    if (seat === -1) return { error: 'Take a seat to play.' };

    const result = applyMove(game.state, seat, Number(move));
    if (!result.ok) return { error: result.error };

    room.touched = this.now();
    const view = this.gameView(game, room);
    this._emit(room, 'game:updated', { game: view });
    return { ok: true, game: view };
  }

  resetGame(code, memberId, gameId) {
    const { room, member, error } = this._member(code, memberId);
    if (error) return { error };
    const game = room.games.get(gameId);
    if (!game) return { error: 'That table is gone.' };
    if (!game.players.includes(member.id)) return { error: 'Only seated players can start a rematch.' };
    if (game.players[0] === null || game.players[1] === null) return { error: 'Both seats need a player first.' };

    resetGameState(game.state);
    game.round = game.state.round;
    room.touched = this.now();
    const view = this.gameView(game, room);
    this._emit(room, 'game:updated', { game: view });
    return { ok: true, game: view };
  }

  // ---------------------------------------------------------------- watch

  watchSnapshot(watch, now) {
    return {
      kind: watch.kind,
      url: watch.url,
      title: watch.title,
      playing: watch.playing,
      time: Math.round(watch.time * 100) / 100,
      at: watch.at,
      now,
      by: watch.by,
    };
  }

  currentWatchTime(watch, now) {
    const base = Number.isFinite(watch.time) ? watch.time : 0;
    return watch.playing ? base + Math.max(0, now - watch.at) / 1000 : base;
  }

  setWatchSource(code, memberId, payload = {}) {
    const { room, member, error } = this._member(code, memberId);
    if (error) return { error };

    const now = this.now();
    const watch = room.watch;

    if (payload.kind === 'ambient' || !payload.url) {
      if (!payload.url && payload.kind !== 'ambient') return { error: 'Paste a video link first.' };
      watch.kind = 'ambient';
      watch.url = '';
      watch.title = 'Void Drift';
    } else {
      const parsed = parseMediaUrl(payload.url);
      if (!parsed) return { error: 'Use a direct video link (.mp4, .webm, .ogg) or a YouTube link.' };
      watch.kind = parsed.kind;
      watch.url = parsed.url;
      watch.title = payload.title ? sanitizeText(payload.title, LIMITS.maxTitleLength).trim() || parsed.title : parsed.title;
    }

    watch.playing = true;
    watch.time = 0;
    watch.at = now;
    watch.by = { id: member.id, name: member.name, color: member.color };
    room.touched = now;

    const snapshot = this.watchSnapshot(watch, now);
    this._emit(room, 'watch:state', { watch: snapshot });
    return { ok: true, watch: snapshot };
  }

  watchControl(code, memberId, action, time) {
    const { room, member, error } = this._member(code, memberId);
    if (error) return { error };
    if (!['play', 'pause', 'seek'].includes(action)) return { error: 'Unknown watch action.' };

    const now = this.now();
    const watch = room.watch;
    const requested = Number(time);
    let position = Number.isFinite(requested) && requested >= 0
      ? Math.min(requested, 60 * 60 * 12)
      : this.currentWatchTime(watch, now);

    if (action === 'play') {
      watch.playing = true;
      watch.time = position;
    } else if (action === 'pause') {
      watch.playing = false;
      watch.time = position;
    } else {
      position = Number.isFinite(requested) && requested >= 0 ? position : 0;
      watch.time = position;
    }

    watch.at = now;
    watch.by = { id: member.id, name: member.name, color: member.color };
    room.touched = now;

    const snapshot = this.watchSnapshot(watch, now);
    this._emit(room, 'watch:state', { watch: snapshot });
    return { ok: true, watch: snapshot };
  }

  // ---------------------------------------------------------------- views

  membersView(room) {
    return [...room.members.values()].map((m) => ({ id: m.id, name: m.name, color: m.color, joinedAt: m.joinedAt }));
  }

  publicDoc(doc) {
    return {
      id: doc.id,
      title: doc.title,
      ownerId: doc.ownerId,
      created: doc.created,
      blocks: doc.blocks.map((b) => ({ ...b })),
    };
  }

  gameView(game, room) {
    const players = game.players.map((playerId) => {
      const m = playerId ? room.members.get(playerId) : null;
      return m ? { id: m.id, name: m.name, color: m.color } : null;
    });
    return {
      id: game.id,
      type: game.type,
      state: { ...game.state, board: [...game.state.board], winning: [...(game.state.winning ?? [])] },
      players,
      round: game.round,
      created: game.created,
      creatorId: game.creatorId,
    };
  }

  snapshot(room, member) {
    const now = this.now();
    const messages = {};
    for (const channel of room.channels) {
      messages[channel.id] = (room.messages.get(channel.id) ?? []).slice(-120).map((m) => ({ ...m }));
    }
    const presence = [...room.presence.values()].filter((p) => now - p.at < 30000).map((p) => ({ ...p }));
    return {
      roomId: room.id,
      serverNow: now,
      you: { id: member.id, name: member.name, color: member.color },
      members: this.membersView(room),
      channels: room.channels.map((c) => ({ ...c })),
      messages,
      docs: [...room.docs.values()].map((d) => this.publicDoc(d)),
      games: [...room.games.values()].map((g) => this.gameView(g, room)),
      watch: this.watchSnapshot(room.watch, now),
      presence,
    };
  }

  prune() {
    const now = this.now();
    for (const [id, room] of this.rooms) {
      if (room.members.size === 0 && room.emptySince && now - room.emptySince > 30 * 60 * 1000) {
        this.rooms.delete(id);
      }
    }
  }
}
