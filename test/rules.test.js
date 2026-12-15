import test from 'node:test';
import assert from 'node:assert/strict';
import { applyMove, createGameState, isValidGameType, resetGameState } from '../lib/games.js';

test('tictactoe: detects a win, rejects wrong turn and taken squares', () => {
  const s = createGameState('tictactoe');
  s.status = 'playing';
  assert.equal(applyMove(s, 1, 0).ok, false); // wrong turn
  assert.equal(applyMove(s, 0, 0).ok, true);
  assert.equal(applyMove(s, 1, 0).error, 'That square is already taken.');
  assert.equal(applyMove(s, 1, 3).ok, true);
  assert.equal(applyMove(s, 0, 1).ok, true);
  assert.equal(applyMove(s, 1, 4).ok, true);
  assert.equal(applyMove(s, 0, 2).ok, true);
  assert.equal(s.status, 'won');
  assert.equal(s.winner, 0);
  assert.deepEqual([...s.winning].sort(), [0, 1, 2]);
  assert.equal(applyMove(s, 1, 8).ok, false); // finished
});

test('tictactoe: full board without a line is a draw', () => {
  const s = createGameState('tictactoe');
  s.status = 'playing';
  for (const m of [0, 1, 2, 4, 3, 5, 7, 6, 8]) {
    assert.equal(applyMove(s, s.turn, m).ok, true);
  }
  assert.equal(s.status, 'draw');
  assert.equal(s.winner, null);
});

test('connect4: discs stack, four in a column wins, full column is rejected', () => {
  const s = createGameState('connect4');
  s.status = 'playing';
  for (let i = 0; i < 6; i += 1) {
    assert.equal(applyMove(s, s.turn, 0).ok, true);
  }
  // Column 0 is full: bottom cell is row 5 -> index 5*7+0
  assert.equal(applyMove(s, s.turn, 0).error, 'That column is full.');
  // Fresh board for a horizontal win
  const b = createGameState('connect4');
  b.status = 'playing';
  const moves = [0, 0, 1, 1, 2, 2, 3]; // seat 0 plays cols 0,1,2,3 -> horizontal four on bottom row
  for (const col of moves) assert.equal(applyMove(b, b.turn, col).ok, true);
  assert.equal(b.status, 'won');
  assert.equal(b.winner, 0);
  assert.equal(b.winning.length, 4);
});

test('resetGameState increments round and alternates the starting seat', () => {
  const s = createGameState('tictactoe');
  resetGameState(s);
  assert.equal(s.round, 1);
  assert.equal(s.turn, 1);
  resetGameState(s);
  assert.equal(s.round, 2);
  assert.equal(s.turn, 0);
  assert.equal(isValidGameType('chess'), false);
});
