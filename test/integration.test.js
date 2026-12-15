import test from 'node:test';
import assert from 'node:assert/strict';
import { io as ioClient } from 'socket.io-client';
import { createAppServer } from '../server.js';

// Bind the temporary test server the same way the app does (all interfaces), on an ephemeral port.
function listen(server) {
  return new Promise((resolve) => {
    server.listen(0, '0.0.0.0', () => resolve(server.address().port));
  });
}

function once(socket, event, predicate = () => true, timeout = 3000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      socket.off(event, handler);
      reject(new Error(`Timed out waiting for ${event}`));
    }, timeout);
    function handler(payload) {
      if (!predicate(payload)) return;
      clearTimeout(timer);
      socket.off(event, handler);
      resolve(payload);
    }
    socket.on(event, handler);
  });
}

async function connect(url) {
  const socket = ioClient(url, { transports: ['websocket'], forceNew: true });
  await once(socket, 'connect');
  return socket;
}

test('Nexus Void end-to-end: two friends share chat, docs, a game and a watch party', async (t) => {
  const { httpServer } = createAppServer();
  const port = await listen(httpServer);
  const url = `http://localhost:${port}`;

  const ada = await connect(url);
  const grace = await connect(url);
  t.after(() => {
    ada.close();
    grace.close();
    httpServer.close();
  });

  // Health endpoint
  const health = await fetch(`${url}/api/health`).then((r) => r.json());
  assert.equal(health.ok, true);
  assert.equal(health.service, 'nexus-void');

  // Ada creates the hub
  const adaState = once(ada, 'room:state');
  const created = await ada.emitWithAck('room:create', { name: 'Ada' });
  assert.equal(created.ok, true);
  const code = created.roomId;
  assert.equal(code.length, 6);
  const aSnap = await adaState;
  assert.equal(aSnap.roomId, code);
  assert.equal(aSnap.you.name, 'Ada');

  // Grace joins with the invite code
  const graceState = once(grace, 'room:state');
  const roomInfo = await fetch(`${url}/api/rooms/${code}`).then((r) => r.json());
  assert.equal(roomInfo.ok, true);
  const joined = await grace.emitWithAck('room:join', { roomId: code, name: 'Grace' });
  assert.equal(joined.ok, true);
  const gSnap = await graceState;
  assert.equal(gSnap.members.length, 2);
  assert.equal(gSnap.you.name, 'Grace');

  // Shared chat across sockets
  const adaGetsMessage = once(ada, 'chat:message', (p) => p.message.memberId === joined.memberId);
  const sent = await grace.emitWithAck('chat:send', { channelId: 'general', text: 'Nexus looks sharp!' });
  assert.equal(sent.ok, true);
  const got = await adaGetsMessage;
  assert.equal(got.channelId, 'general');
  assert.equal(got.message.text, 'Nexus looks sharp!');
  assert.equal(got.message.name, 'Grace');

  // Collaborative docs
  const docCreated = once(ada, 'doc:created');
  const newDoc = await grace.emitWithAck('doc:create', { title: 'Watch list' });
  assert.equal(newDoc.ok, true);
  const { doc } = await docCreated;
  assert.equal(doc.title, 'Watch list');
  const blockId = doc.blocks[0].id;

  const docOp = once(ada, 'doc:op', (p) => p.docId === doc.id && p.op === 'update');
  const updated = await grace.emitWithAck('doc:updateBlock', { docId: doc.id, blockId, content: 'Dune, then Arrival' });
  assert.equal(updated.ok, true);
  const applied = await docOp;
  assert.equal(applied.block.content, 'Dune, then Arrival');
  assert.equal(applied.block.version, 2);

  // Also edit the seeded welcome doc from Ada's side, then verify a fresh snapshot sees it
  const seedDoc = aSnap.docs[0];
  const seedBlock = seedDoc.blocks.find((b) => b.content.startsWith('This doc is live'));
  const seedDone = await ada.emitWithAck('doc:updateBlock', { docId: seedDoc.id, blockId: seedBlock.id, content: 'Ada was here' });
  assert.equal(seedDone.ok, true);

  // Multiplayer game: Tic-Tac-Toe
  const gameCreated = once(ada, 'game:updated', (p) => p.game.players[0]?.name === 'Ada');
  const tbl = await ada.emitWithAck('game:create', { type: 'tictactoe' });
  assert.equal(tbl.ok, true);
  const gameId = tbl.game.id;
  await gameCreated;

  const playing = once(grace, 'game:updated', (p) => p.game.id === gameId && p.game.players[1]?.name === 'Grace');
  const seated = await grace.emitWithAck('game:join', { gameId, seat: 1 });
  assert.equal(seated.ok, true);
  assert.equal((await playing).game.state.status, 'playing');

  await ada.emitWithAck('game:move', { gameId, move: 4 }); // X center
  await grace.emitWithAck('game:move', { gameId, move: 0 }); // O corner
  await ada.emitWithAck('game:move', { gameId, move: 2 });
  await grace.emitWithAck('game:move', { gameId, move: 1 });
  const winEvent = once(grace, 'game:updated', (p) => p.game.state.status === 'won');
  const win = await ada.emitWithAck('game:move', { gameId, move: 6 });
  assert.equal(win.ok, true);
  assert.equal(win.game.state.winner, 0);
  assert.deepEqual([...win.game.state.winning].sort((x, y) => x - y), [2, 4, 6]);
  assert.equal((await winEvent).game.state.status, 'won');

  // Watch party sync
  const badSource = await ada.emitWithAck('watch:setSource', { url: 'https://evil.example.com/page' });
  assert.ok(badSource.error);
  const watchEvent = once(grace, 'watch:state');
  const setSource = await ada.emitWithAck('watch:setSource', { url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ' });
  assert.equal(setSource.ok, true);
  const played = await watchEvent;
  assert.equal(played.watch.kind, 'youtube');
  assert.equal(played.watch.playing, true);

  const pauseEvent = once(ada, 'watch:state', (p) => p.watch.playing === false);
  const paused = await grace.emitWithAck('watch:control', { action: 'pause', time: 12.5 });
  assert.equal(paused.ok, true);
  assert.equal((await pauseEvent).watch.time, 12.5);

  // A fresh joiner gets the full current state (messages, docs, game result, watch state)
  const late = await connect(url);
  t.after(() => late.close());
  const lateSnap = once(late, 'room:state');
  const lateJoin = await late.emitWithAck('room:join', { roomId: code, name: 'Late' });
  assert.equal(lateJoin.ok, true);
  const ls = await lateSnap;
  assert.ok(ls.messages.general.some((m) => m.text === 'Nexus looks sharp!'));
  assert.ok(ls.docs.some((d) => d.id === doc.id && d.blocks[0].content === 'Dune, then Arrival'));
  assert.ok(ls.docs.some((d) => d.id === seedDoc.id && d.blocks.some((b) => b.content === 'Ada was here')));
  assert.equal(ls.games.find((g) => g.id === gameId).state.winner, 0);
  assert.equal(ls.watch.playing, false);
  assert.equal(ls.watch.time, 12.5);
  assert.equal(ls.members.length, 3);
});

test('abuse guards: bad payloads are rejected without crashing', async (t) => {
  const { httpServer } = createAppServer();
  const port = await listen(httpServer);
  const url = `http://localhost:${port}`;
  const s = await connect(url);
  t.after(() => { s.close(); httpServer.close(); });

  const statePromise = once(s, 'room:state');
  const createBad = await s.emitWithAck('room:create', { name: '<img src=x onerror=alert(1)>' });
  assert.equal(createBad.ok, true);
  const snap = await statePromise;
  assert.equal(/[<>]/.test(snap.you.name), false);

  const emptyChat = await s.emitWithAck('chat:send', { channelId: 'general', text: '   ' });
  assert.equal(emptyChat.error, 'Message is empty.');
  const missing = await s.emitWithAck('watch:control', { action: 'seek', time: 'abc' });
  assert.equal(missing.ok, true);
  const docErr = await s.emitWithAck('doc:updateBlock', { docId: 'nope', blockId: 'x', content: 'y' });
  assert.equal(docErr.error, 'Doc not found.');
  const gameErr = await s.emitWithAck('game:create', { type: 'chess' });
  assert.ok(gameErr.error);

  const res404 = await fetch(`${url}/api/rooms/QQQQQQ`);
  assert.equal(res404.status, 404);
  const page = await fetch(`${url}/`);
  assert.equal(page.status, 200);
  const html = await page.text();
  assert.ok(html.includes('Nexus Void'));
});
