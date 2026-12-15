// Collaborative docs: block-based editor synced over Socket.IO.

import { h, clear, initials, toast } from './util.js';
import { state, actions, bus } from './store.js';

const PRESENCE_TTL = 15000;

function autoGrow(ta) {
  ta.style.height = 'auto';
  const next = Math.min(Math.max(ta.scrollHeight + 2, 28), 900);
  ta.style.height = `${next}px`;
}

export function createDocsView() {
  const root = h('section', { class: 'view docs-view', hidden: true });
  const docList = h('ul', { class: 'doc-list' });
  const newDocBtn = h('button', { class: 'btn small', type: 'button' }, '+ New doc');
  const titleInput = h('input', { class: 'doc-title', type: 'text', maxlength: 80, placeholder: 'Untitled doc', 'aria-label': 'Doc title' });
  const presenceEl = h('div', { class: 'doc-presence' });
  const blocksEl = h('div', { class: 'doc-blocks' });
  const addRow = h('div', { class: 'doc-add-row' },
    h('span', { class: 'doc-add-label' }, 'Add block:'),
    blockBtn('Text', 'text'), blockBtn('Heading', 'heading'), blockBtn('Code', 'code'));

  const docPane = h('div', { class: 'doc-main' },
    h('div', { class: 'doc-head' }, titleInput, presenceEl),
    blocksEl, addRow);

  root.append(
    h('aside', { class: 'side-panel' },
      h('div', { class: 'panel-title' }, 'Docs'),
      docList,
      newDocBtn),
    docPane);

  /** @type {Map<string, any>} blockId -> record */
  const records = new Map();
  let titleTimer = null;
  let blockType = 'text';

  function blockBtn(label, type) {
    return h('button', {
      class: 'btn ghost small', type: 'button',
      onclick: () => { blockType = type; addBlock(type); },
    }, `+ ${label}`);
  }

  function activeDoc() {
    return state.docs.find((d) => d.id === state.activeDocId) ?? null;
  }

  function renderDocList() {
    clear(docList);
    for (const doc of state.docs) {
      const preview = doc.blocks.find((b) => b.content?.trim())?.content?.trim().slice(0, 42) ?? 'Empty doc';
      docList.append(h('li', {},
        h('button', {
          class: `doc-item${doc.id === state.activeDocId ? ' active' : ''}`,
          type: 'button',
          onclick: () => openDoc(doc.id),
        },
        h('span', { class: 'doc-item-title' }, doc.title),
        h('span', { class: 'doc-item-preview' }, preview))));
    }
  }

  function openDoc(id) {
    flushAll();
    state.activeDocId = id;
    actions.setDocPresence(id, null);
    renderDocList();
    renderDoc(true);
  }

  function renderDoc(rebuild) {
    const doc = activeDoc();
    if (!doc) {
      clear(blocksEl);
      records.clear();
      titleInput.value = '';
      blocksEl.append(h('div', { class: 'empty-note' }, 'No doc selected. Create one with “+ New doc”.'));
      return;
    }
    if (document.activeElement !== titleInput) titleInput.value = doc.title;
    if (rebuild) rebuildBlocks(doc);
  }

  function rebuildBlocks(doc) {
    clear(blocksEl);
    records.clear();
    for (const block of doc.blocks) {
      const rec = makeBlock(doc, block);
      records.set(block.id, rec);
      blocksEl.append(rec.el);
    }
    renderPresence();
  }

  function makeBlock(doc, block) {
    const ta = h('textarea', {
      class: 'block-input', rows: 1, spellcheck: 'true',
      'aria-label': `${block.type} block`, placeholder: block.type === 'text' ? 'Write something…' : '',
    });
    ta.value = block.content ?? '';

    const del = h('button', {
      class: 'block-del', type: 'button', title: 'Delete block', 'aria-label': 'Delete block',
      disabled: doc.blocks.length <= 1,
    }, '×');
    const editorsEl = h('div', { class: 'block-editors' });
    const el = h('div', { class: `doc-block type-${block.type}`, dataset: { id: block.id } },
      h('div', { class: 'block-tools' },
        h('span', { class: 'block-type-tag' }, block.type),
        h('span', { class: 'block-owner' }),
        del),
      ta, editorsEl);

    const rec = {
      el, ta, editorsEl, ownerEl: el.querySelector('.block-owner'),
      blockId: block.id, docId: doc.id, type: block.type,
      timer: null, dirty: false, remote: null,
    };

    del.addEventListener('click', async () => {
      if (doc.blocks.length <= 1) { toast('A doc needs at least one block.', 'error'); return; }
      const res = await actions.removeBlock(doc.id, block.id);
      if (res?.error) toast(res.error, 'error');
    });

    ta.addEventListener('input', () => {
      autoGrow(ta);
      rec.dirty = true;
      clearTimeout(rec.timer);
      rec.timer = setTimeout(() => flush(rec), 220);
    });

    ta.addEventListener('focus', () => {
      actions.setDocPresence(doc.id, block.id);
      if (rec.remote !== null && !rec.dirty) {
        ta.value = rec.remote;
        rec.remote = null;
        autoGrow(ta);
      }
    });

    ta.addEventListener('blur', () => {
      actions.setDocPresence(doc.id, null);
      clearTimeout(rec.timer);
      flush(rec).then(() => {
        if (rec.remote !== null && !rec.dirty) {
          ta.value = rec.remote;
          rec.remote = null;
          autoGrow(ta);
        }
      });
    });

    // initial sizing once in DOM
    requestAnimationFrame(() => autoGrow(ta));
    return rec;
  }

  function flush(rec) {
    if (!rec || !rec.dirty) return Promise.resolve();
    rec.dirty = false;
    clearTimeout(rec.timer);
    const content = rec.ta.value;
    return actions.updateBlock(rec.docId, rec.blockId, content).then((res) => {
      if (res?.error) {
        rec.dirty = true;
        toast(res.error, 'error');
      }
    });
  }

  function flushAll() {
    for (const rec of records.values()) {
      clearTimeout(rec.timer);
      if (rec.dirty) flush(rec);
    }
  }

  async function addBlock(type) {
    const doc = activeDoc();
    if (!doc) return;
    flushAll();
    const after = doc.blocks.at(-1)?.id ?? null;
    const res = await actions.addBlock(doc.id, after, type);
    if (res?.error) toast(res.error, 'error');
  }

  newDocBtn.addEventListener('click', async () => {
    flushAll();
    const res = await actions.createDoc('Untitled doc');
    if (res?.error) { toast(res.error, 'error'); return; }
    if (res.doc) {
      state.activeDocId = res.doc.id;
      actions.setDocPresence(res.doc.id, null);
      renderDocList();
      renderDoc(true);
      titleInput.focus();
      titleInput.select();
    }
  });

  titleInput.addEventListener('input', () => {
    const doc = activeDoc();
    if (!doc) return;
    clearTimeout(titleTimer);
    const value = titleInput.value;
    titleTimer = setTimeout(async () => {
      const res = await actions.setDocTitle(doc.id, value);
      if (res?.error) toast(res.error, 'error');
    }, 400);
  });

  titleInput.addEventListener('focus', () => {
    const doc = activeDoc();
    if (doc) actions.setDocPresence(doc.id, null);
  });

  function activeOthers(docId) {
    const now = Date.now();
    return state.presence.filter((p) => p.docId === docId && p.memberId !== state.you?.id && now - (p._local ?? 0) < PRESENCE_TTL);
  }

  function renderPresence() {
    const doc = activeDoc();
    if (!doc) { presenceEl.textContent = ''; return; }
    const others = activeOthers(doc.id);
    clear(presenceEl);
    if (others.length) {
      presenceEl.append(h('span', { class: 'presence-label' }, 'Here now:'));
      for (const p of others) {
        presenceEl.append(h('span', { class: 'presence-chip', style: `border-color:${p.color}`, title: p.name }, initials(p.name)));
      }
    }
    for (const rec of records.values()) {
      const onBlock = others.filter((p) => p.blockId === rec.blockId);
      clear(rec.editorsEl);
      for (const p of onBlock) {
        rec.editorsEl.append(h('span', { class: 'editor-dot', style: `background:${p.color}`, title: `${p.name} is editing here` }, initials(p.name)));
      }
      rec.el.classList.toggle('has-editor', onBlock.length > 0);
      const lastBy = rec.ownerEl;
      const block = doc.blocks.find((b) => b.id === rec.blockId);
      if (lastBy) lastBy.textContent = '';
      if (block?.by && block.by !== state.you?.id) {
        const member = state.members.find((m) => m.id === block.by);
        if (member && lastBy) lastBy.textContent = `edited by ${member.name}`;
      }
    }
  }

  // ---------------------------------------------------------------- events

  bus.on('room-state', () => {
    records.clear();
    renderDocList();
    renderDoc(true);
    const doc = activeDoc();
    if (doc) actions.setDocPresence(doc.id, null);
  });

  bus.on('docs', () => {
    if (!activeDoc()) state.activeDocId = state.docs[0]?.id ?? null;
    renderDocList();
    renderDoc(true);
  });

  bus.on('doc:op', (payload) => {
    renderDocList();
    const doc = activeDoc();
    if (!doc || payload.docId !== doc.id) return;

    if (payload.op === 'title') {
      if (document.activeElement !== titleInput) titleInput.value = doc.title;
      return;
    }

    if (payload.op === 'add') {
      rebuildBlocks(doc);
      if (payload.by?.id === state.you?.id) {
        const rec = records.get(payload.block.id);
        if (rec) { rec.ta.focus(); autoGrow(rec.ta); }
      }
      return;
    }

    if (payload.op === 'remove') {
      rebuildBlocks(doc);
      return;
    }

    if (payload.op === 'update') {
      const rec = records.get(payload.block.id);
      if (!rec) return;
      if (payload.by?.id === state.you?.id) return;
      const focused = document.activeElement === rec.ta;
      if (focused || rec.dirty) {
        rec.remote = payload.block.content;
      } else {
        rec.ta.value = payload.block.content;
        autoGrow(rec.ta);
      }
      renderPresence();
    }
  });

  bus.on('presence', () => {
    const doc = activeDoc();
    if (doc) return renderPresence();
    return undefined;
  });

  bus.on('members', renderPresence);
  bus.on('tab', (tab) => {
    if (tab === 'docs') {
      const doc = activeDoc();
      if (doc) actions.setDocPresence(doc.id, null);
      renderDoc(true);
    }
  });

  const timer = setInterval(() => { const doc = activeDoc(); if (doc) renderPresence(); }, 3000);

  return {
    root,
    refresh() {
      records.clear();
      renderDocList();
      renderDoc(true);
      const doc = activeDoc();
      if (doc) actions.setDocPresence(doc.id, null);
    },
    destroy() { clearInterval(timer); flushAll(); },
  };
}
