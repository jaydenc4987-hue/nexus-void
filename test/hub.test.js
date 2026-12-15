import test from 'node:test';
import assert from 'node:assert/strict';
import { Hub, LIMITS } from '../lib/hub.js';

function makeHub() {
  const events = [];
  let clock = 1_000_000;
  const hub = new Hub({
    broadcast: (roomId, event, payload, except) => events.push({ roomId, event, payload, except }),
    now: () => clock,
  });
  return { hub, events, tick: (ms) => { clock += ms; } };
}

function roomWithTwo(hub) {
  const { room } = hub.createRoom();
  const a = hub.joinRoom(room.id, { name: 'Ada' }).member;
  const b = hub.joinRoom(room.id, { name: 'Grace' }).member;
  return { code: room.id, a, b };
}

test('rooms: create, join with unique names, snapshot shape', () => {
  const { hub } = makeHub();
  const { code, a, b } = roomWithTwo(hub);
  assert.equal(code.length, 6);
  const { room, member: duplicate } = hub.joinRoom(code, { name: 'Ada' });
  assert.equal(duplicate.name, 'Ada 2');
  assert.notEqual(duplicate.color, a.color);
  const snap = hub.snapshot(room, a);
  assert.equal(snap.roomId, code);
  assert.equal(snap.you.id, a.id);
  assert.deepEqual(snap.members.map((m) => m.name), ['Ada', 'Grace', 'Ada 2']);
  assert.equal(snap.channels.length, 3);
  assert.ok(snap.messages.general);
  assert.equal(snap.docs.length, 1);
  assert.equal(snap.watch.kind, 'ambient');
  assert.equal(b.id !== a.id, true);
});

test('names: angle brackets and control characters are stripped, blank falls back', () => {
  const { hub } = makeHub();
  const { room } = hub.createRoom();
  const a = hub.joinRoom(room.id, { name: '<img src=x onerror=1>\u0000 Ada' }).member;
  assert.equal(/[<>]/.test(a.name), false);
  const b = hub.joinRoom(room.id, { name: '   ' }).member;
  assert.equal(b.name, 'Wanderer');
});

test('rooms: unknown code returns ROOM_NOT_FOUND', () => {
  const { hub } = makeHub();
  const res = hub.joinRoom('ZZZZZZ', { name: 'Ada' });
  assert.equal(res.code, 'ROOM_NOT_FOUND');
});

test('chat: messages are delivered, sanitized, and limited', () => {
  const { hub, events } = makeHub();
  const { code, a } = roomWithTwo(hub);
  const res = hub.sendMessage(code, a.id, 'general', '  hello\u0000\u0007 world  ');
  assert.equal(res.ok, true);
  assert.equal(res.message.text.trim(), 'hello world');
  assert.equal(res.message.text.trim(), res.message.text);
  const delivered = events.filter((e) => e.event === 'chat:message');
  assert.equal(delivered.length, 1);
  assert.equal(delivered[0].payload.channelId, 'general');

  assert.equal(hub.sendMessage(code, a.id, 'general', '   ').error, 'Message is empty.');
  assert.equal(hub.sendMessage(code, a.id, 'nope', 'hi').error, 'Unknown channel.');
  const long = hub.sendMessage(code, a.id, 'general', 'x'.repeat(LIMITS.maxMessageLength + 50));
  assert.equal(long.message.text.length, LIMITS.maxMessageLength);

  for (let i = 0; i < LIMITS.maxMessagesPerChannel + 20; i += 1) {
    hub.sendMessage(code, a.id, 'general', `m${i}`);
  }
  const room = hub.getRoom(code);
  assert.equal(room.messages.get('general').length, LIMITS.maxMessagesPerChannel);
});

test('docs: create, update, add and remove blocks with versioning', () => {
  const { hub, events } = makeHub();
  const { code, a, b } = roomWithTwo(hub);
  const { doc } = hub.createDoc(code, a.id, 'Party plan');
  assert.equal(doc.blocks.length, 1);
  const blockId = doc.blocks[0].id;

  const first = hub.updateBlock(code, a.id, doc.id, blockId, 'bring snacks');
  assert.equal(first.ok, true);
  assert.equal(first.block.version, 2);
  assert.equal(first.block.by, a.id);

  const added = hub.addBlock(code, a.id, doc.id, blockId, 'heading');
  assert.equal(added.ok, true);
  assert.equal(added.block.type, 'heading');

  assert.equal(hub.removeBlock(code, a.id, doc.id, blockId).ok, true);
  const lastBlock = hub.getRoom(code).docs.get(doc.id).blocks[0].id;
  assert.equal(hub.removeBlock(code, a.id, doc.id, lastBlock).error, 'A doc needs at least one block.');

  const title = hub.setDocTitle(code, b.id, doc.id, 'Friday night');
  assert.equal(title.ok, true);
  assert.ok(events.some((e) => e.event === 'doc:op' && e.payload.op === 'add'));
  assert.equal(hub.updateBlock(code, a.id, 'missing', blockId, 'x').error, 'Doc not found.');
});

test('games: seats, turns, winning move and rematch', () => {
  const { hub, events } = makeHub();
  const { code, a, b } = roomWithTwo(hub);
  const created = hub.createGame(code, a.id, 'tictactoe');
  assert.equal(created.ok, true);
  const gameId = created.game.id;
  assert.equal(created.game.state.status, 'waiting');

  assert.equal(hub.moveGame(code, a.id, gameId, 0).error, 'This game is not in progress.');
  assert.equal(hub.joinGame(code, b.id, gameId, 1).ok, true);
  assert.equal(hub.joinGame(code, a.id, gameId, 1).error !== undefined, true); // seat 1 taken
  assert.equal(hub.gameView(hub.getRoom(code).games.get(gameId), hub.getRoom(code)).state.status, 'playing');

  assert.equal(hub.moveGame(code, a.id, gameId, 4).ok, true);
  assert.equal(hub.moveGame(code, a.id, gameId, 5).error, 'It is not your turn.');
  assert.equal(hub.moveGame(code, b.id, gameId, 0).ok, true);
  assert.equal(hub.moveGame(code, a.id, gameId, 2).ok, true);
  assert.equal(hub.moveGame(code, b.id, gameId, 1).ok, true);
  const win = hub.moveGame(code, a.id, gameId, 6);
  assert.equal(win.game.state.status, 'won');
  assert.equal(win.game.state.winner, 0);

  assert.equal(hub.resetGame(code, a.id, gameId).ok, true);
  const after = hub.gameView(hub.getRoom(code).games.get(gameId), hub.getRoom(code));
  assert.equal(after.state.status, 'playing');
  assert.equal(after.state.turn, 1);
  assert.ok(events.some((e) => e.event === 'game:updated'));
});

test('watch: source validation, sync clock and controls', () => {
  const { hub, tick } = makeHub();
  const { code, a, b } = roomWithTwo(hub);
  assert.equal(hub.setWatchSource(code, a.id, { url: 'https://evil.example.com/page' }).error !== undefined, true);
  const set = hub.setWatchSource(code, a.id, { url: 'https://cdn.example.com/space.mp4', title: 'Space' });
  assert.equal(set.ok, true);
  assert.equal(set.watch.kind, 'file');
  assert.equal(set.watch.title, 'Space');
  assert.equal(set.watch.playing, true);

  tick(5000);
  const paused = hub.watchControl(code, b.id, 'pause');
  assert.equal(paused.watch.playing, false);
  assert.ok(Math.abs(paused.watch.time - 5) < 0.01, `expected ~5s, got ${paused.watch.time}`);

  tick(3000);
  const snap = hub.snapshot(hub.getRoom(code), a).watch;
  assert.ok(Math.abs(snap.time - 5) < 0.01, 'paused watch time does not drift');

  const seeked = hub.watchControl(code, a.id, 'seek', 42);
  assert.equal(seeked.watch.time, 42);
  const played = hub.watchControl(code, b.id, 'play', 42);
  assert.equal(played.watch.playing, true);
  assert.equal(hub.watchControl(code, a.id, 'rewind', 0).error, 'Unknown watch action.');
});

test('leaving: member removal hands off and empty rooms prune', () => {
  const { hub, tick } = makeHub();
  const { code, a, b } = roomWithTwo(hub);
  const game = hub.createGame(code, a.id, 'connect4').game;
  hub.joinGame(code, b.id, game.id, 1);
  hub.moveGame(code, a.id, game.id, 0);
  hub.leaveGame(code, a.id, game.id);
  const view = hub.gameView(hub.getRoom(code).games.get(game.id), hub.getRoom(code));
  assert.equal(view.players[0], null);
  assert.equal(view.state.status, 'waiting');

  hub.leaveRoom(code, a.id);
  assert.equal(hub.getRoom(code).members.size, 1);
  hub.leaveRoom(code, b.id);
  assert.equal(hub.snapshot(hub.getRoom(code), { ...b, id: 'x', name: 'x', color: '#fff' }).members.length, 0);
  tick(31 * 60 * 1000);
  hub.prune();
  assert.equal(hub.getRoom(code), null);
});
