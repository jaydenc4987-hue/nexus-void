// Nexus Void app shell: landing, hub top bar, tab switching, boot/rejoin flow.

import { h, clear, initials, toast, copyText } from './util.js';
import { state, actions, bus, socket, getSavedSession, getSavedName } from './store.js';
import { createChatView } from './chat.js';
import { createDocsView } from './docs.js';
import { createGamesView } from './games.js';
import { createWatchView } from './watch.js';
import { removeKey } from './util.js';

const app = document.getElementById('app');
const TABS = [
  { id: 'chat', label: 'Chat', icon: '💬' },
  { id: 'docs', label: 'Docs', icon: '📝' },
  { id: 'games', label: 'Games', icon: '🎮' },
  { id: 'watch', label: 'Watch', icon: '📺' },
];

let hubMounted = false;
let views = null;
let shell = null;
let tabButtons = new Map();
let bannerRef = null;
let codeRef = null;
let avatarsRef = null;
let toastHost = null;

function ensureToastHost() {
  if (!toastHost || !toastHost.isConnected) {
    toastHost = h('div', { class: 'toasts' });
    document.body.append(toastHost);
  }
}

function normalizeCode(raw) {
  return String(raw ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6);
}

// ------------------------------------------------------------------ landing

function showLanding(opts = {}) {
  clear(app);
  avatarsRef = null;
  codeRef = null;
  bannerRef = null;
  const nameInput = h('input', {
    class: 'field-input', id: 'name-input', type: 'text', maxlength: 24,
    placeholder: 'e.g. Nova', autocomplete: 'off', value: opts.prefillName ?? '',
  });
  const codeInput = h('input', {
    class: 'field-input code', id: 'code-input', type: 'text', maxlength: 6,
    placeholder: 'ABC123', autocomplete: 'off', spellcheck: 'false', value: opts.prefillRoom ?? '',
    'aria-label': 'Hub code',
  });
  codeInput.addEventListener('input', () => { codeInput.value = normalizeCode(codeInput.value); });

  const createBtn = h('button', { class: 'btn primary big', type: 'submit', id: 'create-btn' }, 'Open a new hub');
  const joinBtn = h('button', { class: 'btn ghost big', type: 'button', id: 'join-btn' }, 'Join hub');

  const form = h('form', { class: 'landing-card' },
    h('label', { class: 'field' }, h('span', { class: 'field-label' }, 'Your handle'), nameInput),
    createBtn,
    h('div', { class: 'divider' }, h('span', {}, 'or join a friend’s hub')),
    h('div', { class: 'join-row' }, codeInput, joinBtn),
    h('p', { class: 'landing-note' }, 'Hubs are live while this app runs: shared chat, docs, games and watch sync all live in server memory and reset if the server restarts.'));

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (!socket.connected) { toast('Still connecting — try again in a second.', 'error'); return; }
    const name = nameInput.value.trim() || 'Wanderer';
    createBtn.disabled = true;
    const res = await actions.createRoom(name);
    createBtn.disabled = false;
    if (res?.error) toast(res.error, 'error');
  });

  joinBtn.addEventListener('click', async () => {
    if (!socket.connected) { toast('Still connecting — try again in a second.', 'error'); return; }
    const code = normalizeCode(codeInput.value);
    if (code.length !== 6) { toast('Hub codes are 6 characters.', 'error'); codeInput.focus(); return; }
    const name = nameInput.value.trim() || 'Wanderer';
    const cached = getSavedSession();
    const memberId = cached?.roomId === code ? cached.memberId : undefined;
    joinBtn.disabled = true;
    const res = await actions.joinRoom(code, name, memberId);
    joinBtn.disabled = false;
    if (res?.error) toast(res.error, 'error');
  });

  const features = [
    ['💬', 'Shared chat', 'Channels with typing echoes and live join notices'],
    ['📝', 'Collab docs', 'Block editor where edits land for everyone instantly'],
    ['🎮', 'Game tables', 'Tic-Tac-Toe and Connect Four, moves checked on the server'],
    ['📺', 'Watch area', 'Void Drift ambient stage, synced video and a watch chat'],
  ];

  const landing = h('main', { class: 'landing' },
    h('header', { class: 'landing-head' },
      h('div', { class: 'logo-mark' }, '✦'),
      h('h1', { class: 'logo-word' }, 'NEXUS ', h('span', {}, 'VOID')),
      h('p', { class: 'tagline' }, 'A dark little corner of the internet for you and your friends.')),
    h('ul', { class: 'feature-row' }, features.map(([icon, title, copy]) => h('li', { class: 'feature' },
      h('span', { class: 'f-icon' }, icon),
      h('h3', {}, title),
      h('p', {}, copy)))),
    form,
    opts.notice ? h('p', { class: 'landing-notice' }, opts.notice) : null);

  app.append(landing);
  if (!opts.prefillName) nameInput.focus();
  if (opts.prefillRoom && opts.notice) codeInput.focus();
}

// ------------------------------------------------------------------ hub shell

async function copyInvite() {
  if (!state.roomId) return;
  const url = `${location.origin}/?room=${state.roomId}`;
  const ok = await copyText(url);
  if (ok) toast('Invite link copied — send it to a friend', 'ok');
  else toast(`Invite link: ${url}`, 'info');
}

function updateTopbar() {
  if (!hubMounted) return;
  if (codeRef) codeRef.textContent = state.roomId ?? '';
  if (avatarsRef) {
    clear(avatarsRef);
    avatarsRef.append(h('span', { class: 'room-members-label' }, `${state.members.length} online`));
    const shown = state.members.slice(0, 8);
    for (const member of shown) {
      avatarsRef.append(h('span', {
        class: 'avatar sm', title: member.name, style: `background:${member.color}`,
      }, initials(member.name)));
    }
    if (state.members.length > shown.length) {
      avatarsRef.append(h('span', { class: 'avatar sm more' }, `+${state.members.length - shown.length}`));
    }
  }
}

function applyTab(tabId) {
  for (const [id, btn] of tabButtons) {
    const active = id === tabId;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-selected', String(active));
  }
  if (views) {
    for (const [id, view] of Object.entries(views)) view.root.hidden = id !== tabId;
  }
}

function buildShell() {
  const brand = h('div', { class: 'brand' },
    h('span', { class: 'brand-mark' }, '✦'),
    h('span', { class: 'brand-word' }, 'NEXUS', h('em', {}, 'VOID')));
  codeRef = h('button', { class: 'room-code', type: 'button', title: 'Copy invite link', onclick: copyInvite }, '…');
  avatarsRef = h('div', { class: 'member-avatars' });
  bannerRef = h('div', { class: 'conn-banner', hidden: true }, 'Connection lost — reconnecting…');

  const topbar = h('header', { class: 'topbar' },
    brand,
    h('div', { class: 'topbar-mid' },
      h('span', { class: 'room-label' }, 'Hub'),
      codeRef,
      h('button', { class: 'btn ghost small', type: 'button', onclick: copyInvite }, 'Invite'),
      avatarsRef),
    h('button', { class: 'btn ghost small leave', type: 'button', onclick: () => actions.leaveHub() }, 'Leave'));

  const tabsEl = h('nav', { class: 'tabs', role: 'tablist', 'aria-label': 'Hub sections' });
  tabButtons = new Map();
  for (const tab of TABS) {
    const btn = h('button', {
      class: 'tab', type: 'button', role: 'tab', dataset: { tab: tab.id },
      onclick: () => actions.setTab(tab.id),
    }, h('span', { class: 'tab-icon' }, tab.icon), h('span', {}, tab.label));
    tabButtons.set(tab.id, btn);
    tabsEl.append(btn);
  }

  const viewHost = h('main', { class: 'view-host' });
  for (const view of Object.values(views)) viewHost.append(view.root);

  shell = h('div', { class: 'shell' }, bannerRef, topbar, tabsEl, viewHost);
}

function mountHub() {
  if (hubMounted) return;
  hubMounted = true;
  clear(app);
  const byId = { chat: createChatView(), docs: createDocsView(), games: createGamesView(), watch: createWatchView() };
  views = byId;
  buildShell();
  app.append(shell);
  applyTab(state.activeTab);
  updateTopbar();
  for (const view of Object.values(byId)) view.refresh?.();
  if (location.search !== `?room=${state.roomId}`) {
    history.replaceState(null, '', `?room=${state.roomId}`);
  }
}

function teardownHub() {
  if (!hubMounted) return;
  hubMounted = false;
  if (views) for (const view of Object.values(views)) view.destroy?.();
  views = null;
  shell = null;
  tabButtons = new Map();
}

// ------------------------------------------------------------------ events

bus.on('room-state', () => {
  if (!hubMounted) mountHub();
  updateTopbar();
});

bus.on('members', updateTopbar);

bus.on('connection', () => {
  if (bannerRef) bannerRef.hidden = state.connected;
});

bus.on('tab', applyTab);

bus.on('left', () => {
  teardownHub();
  history.replaceState(null, '', '/');
  showLanding({ prefillName: getSavedName() });
});

// ------------------------------------------------------------------ boot

function boot() {
  const params = new URLSearchParams(location.search);
  const urlRoom = normalizeCode(params.get('room'));
  const session = getSavedSession();
  const savedName = getSavedName();

  ensureToastHost();

  if (urlRoom) {
    const memberId = session?.roomId === urlRoom ? session.memberId : undefined;
    actions.joinRoom(urlRoom, savedName || 'Wanderer', memberId).then((res) => {
      if (res?.error) {
        showLanding({ notice: res.error, prefillRoom: urlRoom, prefillName: savedName });
      }
    });
  } else if (session?.roomId && session?.memberId) {
    actions.joinRoom(session.roomId, savedName, session.memberId).then((res) => {
      if (res?.error) {
        removeKey('nv:session');
        showLanding({ notice: res.error, prefillName: savedName });
      }
    });
  } else {
    showLanding({ prefillName: savedName });
  }
}

if (socket.connected) boot();
else socket.once('connect', boot);
