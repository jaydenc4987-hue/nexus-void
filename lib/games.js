// Pure rules for the hub's multiplayer games. No I/O, no timers.

export const GAME_TYPES = {
  TICTACTOE: 'tictactoe',
  CONNECT4: 'connect4',
};

export const GAME_LABELS = {
  tictactoe: 'Tic-Tac-Toe',
  connect4: 'Connect Four',
};

export const TIC_LINES = [
  [0, 1, 2], [3, 4, 5], [6, 7, 8],
  [0, 3, 6], [1, 4, 7], [2, 5, 8],
  [0, 4, 8], [2, 4, 6],
];

export const C4_COLS = 7;
export const C4_ROWS = 6;

export function isValidGameType(type) {
  return type === GAME_TYPES.TICTACTOE || type === GAME_TYPES.CONNECT4;
}

export function seatMark(seat) {
  return seat === 0 ? 'X' : 'O';
}

export function createGameState(type) {
  if (type === GAME_TYPES.TICTACTOE) {
    return { type, board: Array(9).fill(null), turn: 0, moves: 0, status: 'waiting', winner: null, winning: [], round: 0 };
  }
  if (type === GAME_TYPES.CONNECT4) {
    return { type, cols: C4_COLS, rows: C4_ROWS, board: Array(C4_COLS * C4_ROWS).fill(null), turn: 0, moves: 0, status: 'waiting', winner: null, winning: [], round: 0 };
  }
  throw new Error(`Unknown game type: ${type}`);
}

export function resetGameState(state) {
  const fresh = createGameState(state.type);
  const round = (state.round ?? 0) + 1;
  Object.assign(state, fresh);
  state.round = round;
  state.turn = round % 2;
  state.status = 'playing';
  return state;
}

/**
 * Apply a move for a seat (0 or 1). Mutates state in place.
 * @returns {{ ok: boolean, error?: string }}
 */
export function applyMove(state, seat, move) {
  if (!state || state.status !== 'playing') return { ok: false, error: 'This game is not in progress.' };
  if (seat !== 0 && seat !== 1) return { ok: false, error: 'Take a seat to play.' };
  if (seat !== state.turn) return { ok: false, error: 'It is not your turn.' };

  const mark = seatMark(seat);
  let index = -1;
  let winning = [];

  if (state.type === GAME_TYPES.TICTACTOE) {
    if (!Number.isInteger(move) || move < 0 || move > 8) return { ok: false, error: 'That square does not exist.' };
    if (state.board[move]) return { ok: false, error: 'That square is already taken.' };
    index = move;
    state.board[index] = mark;
    winning = findTicWin(state.board, index, mark);
  } else if (state.type === GAME_TYPES.CONNECT4) {
    const col = move;
    if (!Number.isInteger(col) || col < 0 || col >= state.cols) return { ok: false, error: 'That column does not exist.' };
    let row = -1;
    for (let r = state.rows - 1; r >= 0; r -= 1) {
      if (state.board[r * state.cols + col] === null) { row = r; break; }
    }
    if (row === -1) return { ok: false, error: 'That column is full.' };
    index = row * state.cols + col;
    state.board[index] = mark;
    winning = findC4Win(state.board, state.cols, state.rows, index, mark);
  } else {
    return { ok: false, error: 'Unknown game type.' };
  }

  state.moves += 1;

  if (winning.length) {
    state.status = 'won';
    state.winner = seat;
    state.winning = winning;
    return { ok: true };
  }

  const capacity = state.type === GAME_TYPES.TICTACTOE ? 9 : state.cols * state.rows;
  if (state.moves >= capacity) {
    state.status = 'draw';
    state.winner = null;
    state.winning = [];
    return { ok: true };
  }

  state.turn = 1 - seat;
  return { ok: true };
}

function findTicWin(board, index, mark) {
  for (const line of TIC_LINES) {
    if (!line.includes(index)) continue;
    if (line.every((i) => board[i] === mark)) return line;
  }
  return [];
}

function findC4Win(board, cols, rows, index, mark) {
  const row = Math.floor(index / cols);
  const col = index % cols;
  const directions = [[1, 0], [0, 1], [1, 1], [1, -1]];
  for (const [dx, dy] of directions) {
    const cells = [[row, col]];
    for (const sign of [1, -1]) {
      let r = row + dy * sign;
      let c = col + dx * sign;
      while (r >= 0 && r < rows && c >= 0 && c < cols && board[r * cols + c] === mark) {
        cells.push([r, c]);
        r += dy * sign;
        c += dx * sign;
      }
    }
    if (cells.length >= 4) return cells.map(([r, c]) => r * cols + c);
  }
  return [];
}
