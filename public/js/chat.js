// Shared chat: channel list, member list and reusable message panels.

import { h, clear, initials, formatClock, toast } from './util.js';
import { state, actions, bus } from './store.js';

function renderMessage(msg) {
  if (msg.system) {
    return h('div', { class: 'msg-system' }, msg.text);
  }
  const mine = msg.memberId === state.you?.id;
  const avatar = h('div', { class: 'avatar sm', style: `background:${msg.color}` }, initials(msg.name));
  const nameEl = h('span', { class: 'msg-name' }, msg.name);
  const timeEl = h('span', { class: 'msg-time' }, formatClock(msg.at));
  const text = h('div', { class: 'msg-text', text: msg.text });
  return h('div', { class: `msg${mine ? ' mine' : ''}` }, avatar,
    h('div', { class: 'msg-body' }, h('div', { class: 'msg-head' }, nameEl, timeEl), text));
}

/** Reusable chat panel bound to one channel (used by Chat view and Watch sidebar). */
export function createChatPanel(channelId) {
  const messagesEl = h('div', { class: 'messages', role: 'log', 'aria-live': 'polite' });
  const input = h('input', {
    class: 'composer-input', type: 'text', maxlength: 2000, autocomplete: 'off',
    placeholder: `Message #${channelId}`, 'aria-label': `Message #${channelId}`,
  });
  const form = h('form', { class: 'composer' }, input, h('button', { class: 'btn send', type: 'submit' }, 'Send'));

  let lastTypingSent = 0;

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const text = input.value.trim();
    if (!text) return;
    input.value = '';
    const res = await actions.sendChat(channelId, text);
    if (res?.error) {
      if (!input.value) input.value = text;
      toast(res.error, 'error');
    }
  });

  input.addEventListener('input', () => {
    const now = Date.now();
    if (now - lastTypingSent > 1800 && input.value.trim()) {
      lastTypingSent = now;
      actions.setTyping(channelId);
    }
  });

  function refresh() {
    const list = state.messages[channelId] ?? [];
    const nearBottom = messagesEl.scrollHeight - messagesEl.scrollTop - messagesEl.clientHeight < 120;
    clear(messagesEl);
    if (!list.length) {
      messagesEl.append(h('div', { class: 'empty-note' }, `Nothing in #${channelId} yet. Say hello.`));
    } else {
      for (const msg of list) messagesEl.append(renderMessage(msg));
    }
    if (nearBottom || messagesEl.scrollTop === 0) messagesEl.scrollTop = messagesEl.scrollHeight;
  }

  bus.on('chat-message', (payload) => {
    if (payload.channelId === channelId) refresh();
  });
  bus.on('room-state', refresh);

  // prime
  refresh();

  return {
    root: h('div', { class: 'chat-panel' }, messagesEl, form),
    refresh,
    messagesEl,
    input,
  };
}

export function typingLabel(channelId) {
  const now = Date.now();
  const names = Object.values(state.typing)
    .filter((t) => t.channelId === channelId && now - t.at < 5000)
    .map((t) => t.name);
  if (!names.length) return '';
  if (names.length === 1) return `${names[0]} is typing…`;
  if (names.length === 2) return `${names[0]} and ${names[1]} are typing…`;
  return `${names[0]} and ${names.length - 1} others are typing…`;
}

export function createChatView() {
  const channelList = h('ul', { class: 'channel-list' });
  const memberList = h('ul', { class: 'member-list' });
  const memberCount = h('span', { class: 'count' }, '1');
  const titleEl = h('h2', { class: 'channel-title' });
  const topicEl = h('span', { class: 'channel-topic' });
  const typingEl = h('span', { class: 'typing-indicator' });
  const panelHost = h('div', { class: 'panel-host' });

  const root = h('section', { class: 'view chat-view', hidden: true },
    h('aside', { class: 'side-panel' },
      h('div', { class: 'panel-title' }, 'Channels'),
      channelList,
      h('div', { class: 'panel-title' }, 'In this hub ', memberCount),
      memberList),
    h('div', { class: 'chat-main' },
      h('header', { class: 'channel-head' }, h('div', { class: 'channel-head-text' }, titleEl, topicEl), typingEl),
      panelHost));

  const panels = new Map();
  function panelFor(id) {
    if (!panels.has(id)) panels.set(id, createChatPanel(id));
    return panels.get(id);
  }

  function renderChannels() {
    clear(channelList);
    for (const channel of state.channels) {
      const unread = state.unread[channel.id] ?? 0;
      const isActive = channel.id === state.activeChannel;
      const item = h('li', {},
        h('button', {
          class: `channel-item${isActive ? ' active' : ''}`,
          type: 'button',
          onclick: () => selectChannel(channel.id),
        },
        h('span', { class: 'hash' }, '#'),
        h('span', { class: 'channel-name' }, channel.name),
        unread > 0 ? h('span', { class: 'badge' }, String(unread)) : null));
      channelList.append(item);
    }
  }

  function renderMembers() {
    clear(memberList);
    memberCount.textContent = String(state.members.length);
    for (const member of state.members) {
      memberList.append(h('li', { class: 'member' },
        h('div', { class: 'avatar sm', style: `background:${member.color}` }, initials(member.name)),
        h('span', { class: 'member-name' }, member.name),
        member.id === state.you?.id ? h('span', { class: 'you-tag' }, 'you') : null));
    }
  }

  function showActiveChannel() {
    const channel = state.channels.find((c) => c.id === state.activeChannel) ?? state.channels[0];
    if (!channel) return;
    titleEl.textContent = `# ${channel.name}`;
    topicEl.textContent = channel.topic ?? '';
    const panel = panelFor(channel.id);
    clear(panelHost);
    panelHost.append(panel.root);
    panel.refresh();
    panelHost.querySelector('.chat-panel')?.scrollTo?.(0, 0);
    const messagesEl = panel.messagesEl;
    messagesEl.scrollTop = messagesEl.scrollHeight;
  }

  function refreshTyping() {
    typingEl.textContent = typingLabel(state.activeChannel);
    const now = Date.now();
    for (const [id, t] of Object.entries(state.typing)) {
      if (now - t.at > 5000) delete state.typing[id];
    }
  }

  function selectChannel(id) {
    state.activeChannel = id;
    state.unread[id] = 0;
    renderChannels();
    showActiveChannel();
    bus.emit('unread');
  }

  function activeChatChannelIs() { return true; }

  bus.on('room-state', () => {
    renderChannels();
    renderMembers();
    showActiveChannel();
  });
  bus.on('members', renderMembers);
  bus.on('unread', renderChannels);
  bus.on('typing', refreshTyping);
  bus.on('tab', (tab) => {
    if (tab === 'chat') {
      state.unread[state.activeChannel] = 0;
      renderChannels();
      showActiveChannel();
    }
  });

  const timer = setInterval(refreshTyping, 1500);

  return {
    root,
    refresh() { renderChannels(); renderMembers(); showActiveChannel(); refreshTyping(); },
    destroy() { clearInterval(timer); },
  };
}
