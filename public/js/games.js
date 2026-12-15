// Multiplayer game tables: create/join seats, make moves, rematch.

import { h, clear, toast } from './util.js';
import { state, actions, bus } from './store.js';

const LABELS = { tictactoe: 'Tic-Tac-Toe', connect4: 'Connect Four' };
const MARKS = ['X', 'O'];

export function createGamesView() {
  const listEl = h('ul', { class: 'game-list' });
  const boardHost = h('div', { class: 'game-board-host' });
  const newRow = h('div', { class: 'game-new-row' },
    h('span', { class: 'doc-add-label' }, 'New table:'),
    h('button', { class: 'btn ghost small', type: 'button', onclick: () => create('tictactoe') }, '+ Tic-Tac-Toe'),
    h('button', { class: 'btn ghost small', type: 'button', onclick: () => create('connect4') }, '+ Connect Four'));

  const root = h('section', { class: 'view games-view', hidden: true },
    h('aside', { class: 'side-panel' }, h('div', { class: 'panel-title' }, 'Tables'), listEl, newRow),
    boardHost);

  async function create(type) {
    const res = await actions.createGame(type);
    if (res?.error) { toast(res.error, 'error'); return; }
    if (res.game) { state.activeGameId = res.game.id; renderAll(); }
  }

  async function move(gameId, m) {
    const res = await actions.gameMove(gameId, m);
    if (res?.error) toast(res.error, 'error');
  }

  async function seatAt(gameId, seat) {
    const res = await actions.joinGame(gameId, seat);
    if (res?.error) toast(res.error, 'error');
  }

  async function leave(gameId) {
    const res = await actions.leaveGame(gameId);
    if (res?.error) toast(res.error, 'error');
  }

  async function rematch(gameId) {
    const res = await actions.resetGame(gameId);
    if (res?.error) toast(res.error, 'error');
  }

  function activeGame() {
    return state.games.find((g) => g.id === state.activeGameId) ?? null;
  }

  function statusLabel(game) {
    const status = game.state.status;
    if (status === 'waiting') return 'Open seat';
    if (status === 'won') return `${game.players[game.state.winner]?.name ?? 'Player'} won`;
    if (status === 'draw') return 'Draw';
    return 'In progress';
  }

  function turnLine(game) {
    const st = game.state;
    if (st.status === 'waiting') return 'Waiting for a second player to take the open seat.';
    if (st.status === 'won') return `${game.players[st.winner]?.name ?? 'Player'} takes the round.`;
    if (st.status === 'draw') return 'Dead even — it’s a draw.';
    const turn = game.players[st.turn];
    return `${turn?.name ?? 'Player'} (${MARKS[st.turn]}) is up next.`;
  }

  function renderList() {
    clear(listEl);
    if (!state.games.length) {
      listEl.append(h('li', { class: 'empty-note' }, 'No tables yet — start one below.'));
      return;
    }
    for (const game of state.games) {
      const names = game.players.map((p) => (p ? p.name : 'open seat')).join(' vs ');
      listEl.append(h('li', {},
        h('button', {
          class: `game-item${game.id === state.activeGameId ? ' active' : ''}`,
          type: 'button',
          onclick: () => { state.activeGameId = game.id; renderAll(); },
        },
        h('span', { class: 'game-item-title' }, LABELS[game.type] ?? game.type),
        h('span', { class: 'game-item-sub' }, `${names} · ${statusLabel(game)}`))));
    }
  }

  function renderBoard() {
    clear(boardHost);
    const game = activeGame();
    if (!game) {
      boardHost.append(h('div', { class: 'game-empty' },
        h('h2', {}, 'Pick a table'),
        h('p', { class: 'muted' }, 'Start a Tic-Tac-Toe or Connect Four table and a friend in this hub can take the other seat. First seat is X, second is O — the server checks every move.')));
      return;
    }

    const st = game.state;
    const mySeat = game.players.findIndex((p) => p?.id === state.you?.id);
    const bothSeated = Boolean(game.players[0] && game.players[1]);

    const seatsEl = h('div', { class: 'seat-row' });
    const canLeaveSeat = mySeat !== -1 && !(st.status === 'playing' && bothSeated);
    game.players.forEach((player, seat) => {
      const isMe = player?.id === state.you?.id;
      seatsEl.append(h('div', { class: `seat seat-${seat}${isMe ? ' me' : ''}` },
        h('span', { class: `seat-mark mark-${seat}` }, MARKS[seat]),
        h('span', { class: 'seat-name' }, player ? `${player.name}${isMe ? ' (you)' : ''}` : 'Open seat'),
        player && isMe
          ? (canLeaveSeat ? h('button', { class: 'btn ghost small', type: 'button', onclick: () => leave(game.id) }, 'Leave seat') : null)
          : !player && mySeat === -1
            ? h('button', { class: 'btn small', type: 'button', onclick: () => seatAt(game.id, seat) }, 'Take seat')
            : null));
    });

    const boardEl = h('div', { class: `board board-${game.type}` });

    if (game.type === 'tictactoe') {
      st.board.forEach((mark, index) => {
        const seat = mark === 'X' ? 0 : mark === 'O' ? 1 : null;
        const color = seat !== null ? (game.players[seat]?.color ?? (seat === 0 ? '#7c5cff' : '#22d3ee')) : null;
        const playable = st.status === 'playing' && mySeat === st.turn && !mark;
        const cell = h('button', {
          class: `tic-cell${mark ? ' filled' : ''}${st.winning?.includes(index) ? ' win' : ''}${playable ? ' playable' : ''}`,
          type: 'button',
          'aria-label': `Cell ${index + 1}${mark ? `, ${mark}` : ', empty'}`,
          disabled: !playable,
          onclick: () => move(game.id, index),
        });
        if (mark) {
          const seatClass = seat === 0 ? 'mark mark-0' : 'mark mark-1';
          cell.append(h('span', { class: seatClass, style: color ? `color:${color}; text-shadow: 0 0 22px ${color}` : '' }, mark));
        }
        boardEl.append(cell);
      });
    } else {
      for (let col = 0; col < st.cols; col += 1) {
        const full = st.board[col] !== null;
        const playable = st.status === 'playing' && mySeat === st.turn && !full;
        boardEl.append(h('button', {
          class: `c4-drop${playable ? ' playable' : ''}`,
          type: 'button',
          'aria-label': `Drop in column ${col + 1}`,
          disabled: !playable,
          onclick: () => move(game.id, col),
        }, '▼'));
      }
      for (let r = 0; r < st.rows; r += 1) {
        for (let c = 0; c < st.cols; c += 1) {
          const index = r * st.cols + c;
          const mark = st.board[index];
          const seat = mark === 'X' ? 0 : mark === 'O' ? 1 : null;
          const color = seat !== null ? (game.players[seat]?.color ?? (seat === 0 ? '#7c5cff' : '#22d3ee')) : null;
          boardEl.append(h('div', {
            class: `c4-cell${mark ? ' filled' : ''}${st.winning?.includes(index) ? ' win' : ''}`,
            'aria-label': `Row ${r + 1} column ${c + 1}${mark ? `, ${mark}` : ', empty'}`,
          }, mark ? h('span', { class: 'c4-disc', style: `background:${color}; box-shadow: 0 0 16px ${color}` }) : null));
        }
      }
    }

    const settled = st.status === 'won' || st.status === 'draw';
    const canRematch = settled && mySeat !== -1 && bothSeated;
    const footNote = st.status === 'playing' || st.status === 'waiting'
      ? 'Seat 1 plays X, seat 2 plays O. First move is the first seat’s, rematches alternate.'
      : canRematch ? 'Rematch flips who goes first.' : bothSeated ? 'Seated players can start a rematch.' : 'Both seats must be filled before a rematch.';

    const panel = h('div', { class: 'game-panel' },
      h('header', { class: 'game-head' },
        h('h2', {}, LABELS[game.type] ?? game.type),
        h('span', { class: 'badge' }, `Round ${(game.round ?? 0) + 1} · ${statusLabel(game)}`)),
      seatsEl,
      h('div', { class: 'turn-line' }, turnLine(game)),
      boardEl,
      h('div', { class: 'game-foot' },
        h('span', { class: 'muted' }, footNote),
        canRematch ? h('button', { class: 'btn primary small', type: 'button', onclick: () => rematch(game.id) }, 'Rematch') : null));

    boardHost.append(panel);
  }

  function renderAll() {
    if (!activeGame() && state.games.length) state.activeGameId = state.games[0].id;
    renderList();
    renderBoard();
  }

  bus.on('room-state', renderAll);
  bus.on('games', (game) => {
    if (!state.activeGameId) state.activeGameId = game?.id ?? null;
    renderList();
    if (!game || game.id === state.activeGameId) renderBoard();
  });

  return { root, refresh: renderAll };
}
