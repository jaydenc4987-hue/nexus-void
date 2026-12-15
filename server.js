// Nexus Void server: serves the static SPA and handles all real-time hub events over Socket.IO.

import express from 'express';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Server } from 'socket.io';
import { Hub, LIMITS } from './lib/hub.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(HERE, 'public');

const CSP = [
  "default-src 'self'",
  "img-src 'self' data:",
  "style-src 'self' 'unsafe-inline'",
  "script-src 'self'",
  "font-src 'self'",
  "connect-src 'self' ws: wss:",
  "media-src https: http: blob: data:",
  "frame-src https://www.youtube.com https://www.youtube-nocookie.com",
  "base-uri 'self'",
  "form-action 'self'",
].join('; ');

export function createAppServer() {
  const hub = new Hub();
  const app = express();
  app.disable('x-powered-by');

  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('X-Frame-Options', 'SAMEORIGIN');
    res.setHeader('Content-Security-Policy', CSP);
    next();
  });

  app.use(express.static(PUBLIC_DIR, { etag: true, maxAge: 0 }));

  app.get('/api/health', (req, res) => {
    res.json({
      ok: true,
      service: 'nexus-void',
      rooms: hub.roomCount(),
      members: hub.memberCount(),
      uptime: Math.round(process.uptime()),
      realtime: 'socket.io',
      storage: 'memory',
    });
  });

  app.get('/api/rooms/:code', (req, res) => {
    const info = hub.roomInfo(req.params.code);
    if (!info) return res.status(404).json({ ok: false, error: 'ROOM_NOT_FOUND' });
    return res.json({ ok: true, ...info });
  });

  app.use((req, res) => {
    if (req.path.startsWith('/api/')) return res.status(404).json({ ok: false, error: 'NOT_FOUND' });
    return res.status(404).send('<h1>404</h1><p>Not found. <a href="/">Return to Nexus Void</a></p>');
  });

  app.use((err, req, res, next) => { // eslint-disable-line no-unused-vars
    console.error('[http]', err?.message ?? err);
    if (res.headersSent) return;
    res.status(500).json({ ok: false, error: 'SERVER_ERROR' });
  });

  const httpServer = http.createServer(app);
  const io = new Server(httpServer, {
    serveClient: true,
    path: '/socket.io',
    maxHttpBufferSize: 256 * 1024,
    pingInterval: 20000,
    pingTimeout: 25000,
  });

  hub.broadcast = (roomId, event, payload, exceptSocketId = null) => {
    if (exceptSocketId) io.to(roomId).except(exceptSocketId).emit(event, payload);
    else io.to(roomId).emit(event, payload);
  };

  const sockets = new Map();

  io.on('connection', (socket) => {
    sockets.set(socket.id, { roomId: null, memberId: null });
    const bucket = { tokens: 40, last: Date.now() };

    const allow = (cost) => {
      const now = Date.now();
      const elapsed = Math.max(0, now - bucket.last) / 1000;
      bucket.tokens = Math.min(40, bucket.tokens + elapsed * 15);
      bucket.last = now;
      if (bucket.tokens < cost) return false;
      bucket.tokens -= cost;
      return true;
    };

    const handle = (event, cost, fn) => {
      socket.on(event, (payload, ack) => {
        const reply = typeof ack === 'function' ? ack : () => {};
        if (!allow(cost)) {
          reply({ error: 'Slow down a moment — too many actions at once.' });
          return;
        }
        try {
          const result = fn(payload && typeof payload === 'object' ? payload : {}) ?? { ok: true };
          if (result.error) reply({ error: result.error });
          else reply(result);
        } catch (err) {
          console.error(`[socket] ${event}:`, err?.message ?? err);
          reply({ error: 'Something went wrong on the server.' });
        }
      });
    };

    const enter = (room, member, isRejoin) => {
      const prev = sockets.get(socket.id);
      if (prev?.roomId && (prev.roomId !== room.id || prev.memberId !== member.id)) {
        hub.leaveRoom(prev.roomId, prev.memberId, socket.id);
      }
      socket.join(room.id);
      sockets.set(socket.id, { roomId: room.id, memberId: member.id });
      socket.emit('room:state', hub.snapshot(room, member));
      hub.broadcast(room.id, 'room:members', hub.membersView(room), socket.id);
      if (!isRejoin) {
        hub.broadcast(room.id, 'chat:system', { text: `${member.name} joined the hub`, at: hub.now() }, socket.id);
      }
      return { ok: true, roomId: room.id, memberId: member.id };
    };

    const withMember = (fn) => (payload) => {
      const info = sockets.get(socket.id);
      if (!info?.roomId || !info?.memberId) return { error: 'Join a hub first.' };
      return fn(payload, info);
    };

    handle('room:create', 5, ({ name }) => {
      const created = hub.createRoom();
      if (created.error) return created;
      const joined = hub.joinRoom(created.room.id, { name, socketId: socket.id });
      if (joined.error) return joined;
      return enter(joined.room, joined.member, false);
    });

    handle('room:join', 3, ({ roomId, name, memberId }) => {
      const joined = hub.joinRoom(roomId, { name, memberId, socketId: socket.id });
      if (joined.error) return joined;
      const isRejoin = Boolean(memberId && joined.member.id === memberId);
      return enter(joined.room, joined.member, isRejoin);
    });

    handle('room:leave', 1, (payload) => {
      const info = sockets.get(socket.id);
      if (info?.roomId) {
        socket.leave(info.roomId);
        hub.leaveRoom(info.roomId, info.memberId, socket.id);
        sockets.set(socket.id, { roomId: null, memberId: null });
      }
      return { ok: true };
    });

    handle('chat:send', 1, withMember((p, info) => hub.sendMessage(info.roomId, info.memberId, String(p.channelId ?? ''), p.text)));
    handle('chat:typing', 1, withMember((p, info) => hub.typing(info.roomId, info.memberId, String(p.channelId ?? ''))));

    handle('doc:create', 2, withMember((p, info) => hub.createDoc(info.roomId, info.memberId, p.title)));
    handle('doc:presence', 1, withMember((p, info) => hub.setDocPresence(info.roomId, info.memberId, p.docId ?? null, p.blockId ?? null)));
    handle('doc:updateBlock', 1, withMember((p, info) => hub.updateBlock(info.roomId, info.memberId, String(p.docId ?? ''), String(p.blockId ?? ''), p.content)));
    handle('doc:addBlock', 1, withMember((p, info) => hub.addBlock(info.roomId, info.memberId, String(p.docId ?? ''), p.afterBlockId ?? null, p.type)));
    handle('doc:removeBlock', 1, withMember((p, info) => hub.removeBlock(info.roomId, info.memberId, String(p.docId ?? ''), String(p.blockId ?? ''))));
    handle('doc:setTitle', 1, withMember((p, info) => hub.setDocTitle(info.roomId, info.memberId, String(p.docId ?? ''), p.title)));

    handle('game:create', 2, withMember((p, info) => hub.createGame(info.roomId, info.memberId, String(p.type ?? ''))));
    handle('game:join', 1, withMember((p, info) => hub.joinGame(info.roomId, info.memberId, String(p.gameId ?? ''), p.seat)));
    handle('game:leave', 1, withMember((p, info) => hub.leaveGame(info.roomId, info.memberId, String(p.gameId ?? ''))));
    handle('game:move', 1, withMember((p, info) => hub.moveGame(info.roomId, info.memberId, String(p.gameId ?? ''), p.move)));
    handle('game:reset', 1, withMember((p, info) => hub.resetGame(info.roomId, info.memberId, String(p.gameId ?? ''))));

    handle('watch:setSource', 2, withMember((p, info) => hub.setWatchSource(info.roomId, info.memberId, { kind: p.kind, url: p.url, title: p.title })));
    handle('watch:control', 1, withMember((p, info) => hub.watchControl(info.roomId, info.memberId, String(p.action ?? ''), p.time)));

    socket.on('disconnect', () => {
      const info = sockets.get(socket.id);
      sockets.delete(socket.id);
      if (info?.roomId) hub.leaveRoom(info.roomId, info.memberId, socket.id);
    });
  });

  const pruner = setInterval(() => hub.prune(), 120000);
  pruner.unref();

  return { app, httpServer, io, hub, LIMITS };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMain) {
  const port = Number(process.env.PORT) || 3000;
  const { httpServer } = createAppServer();
  httpServer.listen(port, '0.0.0.0', () => {
    console.log(`Nexus Void listening on http://0.0.0.0:${port}`);
  });
}
