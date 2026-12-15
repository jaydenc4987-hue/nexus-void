// Synced watch area: shared stage (ambient void drift, direct video files, YouTube embeds)
// with server-timed playback plus the #watch chat channel.

import { h, clear, formatDuration, toast } from './util.js';
import { state, actions, bus } from './store.js';
import { createChatPanel } from './chat.js';

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function createWatchView() {
  const stageEl = h('div', { class: 'stage', dataset: { kind: 'ambient' } });
  const titleEl = h('strong', { class: 'watch-title' }, 'Void Drift');
  const byEl = h('span', { class: 'watch-by' }, '');
  const playBtn = h('button', { class: 'btn small', type: 'button' }, '❚❚ Pause');
  const backBtn = h('button', { class: 'btn ghost small', type: 'button', title: 'Back 15 seconds' }, '−15s');
  const fwdBtn = h('button', { class: 'btn ghost small', type: 'button', title: 'Forward 15 seconds' }, '+15s');
  const muteBtn = h('button', { class: 'btn ghost small', type: 'button' }, '🔇 Muted');
  const timeEl = h('span', { class: 'watch-time' }, '0:00');
  const urlInput = h('input', {
    class: 'watch-url', type: 'text', maxlength: 500, autocomplete: 'off',
    placeholder: 'Paste a direct video link (.mp4/.webm/.ogg) or a YouTube link',
    'aria-label': 'Watch source URL',
  });
  const sourceForm = h('form', { class: 'watch-source' },
    urlInput,
    h('button', { class: 'btn primary small', type: 'submit' }, 'Set source'),
    h('button', { class: 'btn ghost small', type: 'button', onclick: () => setSource('', 'ambient') }, 'Void Drift'));

  const chatPanel = createChatPanel('watch');
  const root = h('section', { class: 'view watch-view', hidden: true },
    h('div', { class: 'watch-main' },
      stageEl,
      h('div', { class: 'watch-bar' },
        h('div', { class: 'now-playing' }, titleEl, byEl),
        h('div', { class: 'watch-controls' }, playBtn, backBtn, fwdBtn, muteBtn),
        timeEl),
      sourceForm,
      h('p', { class: 'muted watch-hint' }, 'Playback is synced from server time — play, pause and seek apply for everyone in the hub. YouTube embeds need a browser that allows autoplay.')),
    h('aside', { class: 'watch-chat' },
      h('div', { class: 'watch-chat-head' }, '# watch'),
      chatPanel.root));

  let mode = 'ambient';
  let stageKey = '';
  let video = null;
  let iframe = null;
  let canvas = null;
  let ctx = null;
  let raf = 0;
  let stars = [];
  let sizeW = 0;
  let sizeH = 0;
  let ytInfo = null;
  let ytOrigin = '';
  let muted = true;
  let tapOverlay = null;
  let noticeEl = null;

  const serverNow = () => Date.now() + state.clockOffset;

  function expectedTime() {
    const w = state.watch;
    if (!w) return 0;
    return Math.max(0, (w.time ?? 0) + (w.playing ? Math.max(0, serverNow() - w.at) / 1000 : 0));
  }

  function localTime() {
    if (state.watch?.kind === 'file' && video && Number.isFinite(video.currentTime)) return video.currentTime;
    return expectedTime();
  }

  // ------------------------------------------------------------ stage setup

  function showNotice(message) {
    if (!noticeEl) {
      noticeEl = h('div', { class: 'stage-notice' });
      stageEl.append(noticeEl);
    }
    noticeEl.textContent = message;
  }

  function hideNotice() {
    if (noticeEl) { noticeEl.remove(); noticeEl = null; }
  }

  function hideTapOverlay() {
    if (tapOverlay) { tapOverlay.remove(); tapOverlay = null; }
  }

  function showTapOverlay() {
    if (tapOverlay || !video) return;
    tapOverlay = h('button', {
      class: 'tap-overlay', type: 'button',
      onclick: () => {
        hideTapOverlay();
        video?.play().catch(() => {});
      },
    }, '▶ Tap to watch');
    stageEl.append(tapOverlay);
  }

  function postYt(message) {
    try {
      if (iframe?.contentWindow) iframe.contentWindow.postMessage(JSON.stringify(message), ytOrigin || '*');
    } catch { /* iframe not ready */ }
  }

  function stopCanvas() {
    if (raf) cancelAnimationFrame(raf);
    raf = 0;
    canvas = null;
    ctx = null;
  }

  function resizeCanvas() {
    if (!canvas || !ctx) return;
    const rect = stageEl.getBoundingClientRect();
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    sizeW = Math.max(1, rect.width);
    sizeH = Math.max(1, rect.height);
    canvas.width = Math.max(1, Math.floor(sizeW * dpr));
    canvas.height = Math.max(1, Math.floor(sizeH * dpr));
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  function drawFrame() {
    if (!ctx || !canvas) { raf = 0; return; }
    const t = expectedTime();
    const W = sizeW;
    const H = sizeH;
    ctx.fillStyle = '#04050a';
    ctx.fillRect(0, 0, W, H);

    const g1 = ctx.createRadialGradient(W * 0.25 + Math.sin(t * 0.05) * W * 0.05, H * 0.3, 0, W * 0.25, H * 0.3, Math.max(W, H) * 0.7);
    g1.addColorStop(0, 'rgba(88, 60, 220, 0.30)');
    g1.addColorStop(1, 'rgba(4, 5, 10, 0)');
    ctx.fillStyle = g1;
    ctx.fillRect(0, 0, W, H);

    const g2 = ctx.createRadialGradient(W * 0.8, H * 0.75 + Math.cos(t * 0.04) * H * 0.05, 0, W * 0.8, H * 0.75, Math.max(W, H) * 0.6);
    g2.addColorStop(0, 'rgba(20, 150, 190, 0.22)');
    g2.addColorStop(1, 'rgba(4, 5, 10, 0)');
    ctx.fillStyle = g2;
    ctx.fillRect(0, 0, W, H);

    // slow vortex rings
    ctx.save();
    ctx.translate(W / 2, H / 2);
    ctx.rotate(t * 0.06);
    for (let i = 0; i < 3; i += 1) {
      ctx.beginPath();
      ctx.ellipse(0, 0, Math.min(W, H) * (0.22 + i * 0.07), Math.min(W, H) * (0.12 + i * 0.04), i * 0.9, 0, Math.PI * 2);
      ctx.strokeStyle = `rgba(140, 120, 255, ${0.16 - i * 0.04})`;
      ctx.lineWidth = 1.2;
      ctx.stroke();
    }
    ctx.restore();

    // drifting stars (deterministic positions, motion from server time)
    for (const s of stars) {
      const y = (s.y + t * 0.012 * s.z) % 1;
      const tw = 0.55 + 0.45 * Math.sin(t * 1.3 + s.tw);
      ctx.globalAlpha = Math.min(1, tw * (0.35 + s.z * 0.65));
      ctx.fillStyle = `hsl(${s.hue} 95% ${72 + s.z * 12}%)`;
      ctx.beginPath();
      ctx.arc(s.x * W, y * H, s.r * (0.6 + s.z * 0.6), 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalAlpha = 1;
    raf = requestAnimationFrame(drawFrame);
  }

  function startCanvas() {
    canvas = h('canvas', { class: 'stage-canvas', 'aria-hidden': 'true' });
    stageEl.append(canvas);
    ctx = canvas.getContext('2d');
    if (!ctx) { stageEl.append(h('div', { class: 'stage-notice' }, 'Void Drift needs canvas support.')); return; }
    const rand = mulberry32(918273);
    stars = Array.from({ length: 170 }, () => ({
      x: rand(), y: rand(), z: 0.25 + rand() * 0.75,
      r: 0.6 + rand() * 1.8, hue: 210 + rand() * 90, tw: rand() * 6.28,
    }));
    resizeCanvas();
    stageEl.append(h('div', { class: 'ambient-label' }, 'VOID DRIFT', h('span', {}, 'ambient · synced drift')));
    drawFrame();
  }

  function buildStage() {
    const w = state.watch;
    if (!w) return;
    const key = `${w.kind}:${w.url}`;
    if (key === stageKey) return;
    stageKey = key;
    mode = w.kind;
    stopCanvas();
    hideTapOverlay();
    hideNotice();
    clear(stageEl);
    video = null;
    iframe = null;
    ytInfo = null;
    stageEl.dataset.kind = w.kind;

    if (w.kind === 'file') {
      video = h('video', { class: 'stage-video', preload: 'auto', playsinline: true });
      video.muted = muted;
      video.src = w.url;
      video.addEventListener('error', () => showNotice('Couldn’t load this video. Use a direct .mp4/.webm link, or switch back to Void Drift.'));
      video.addEventListener('loadedmetadata', () => syncPlayer(true));
      stageEl.append(video);
    } else if (w.kind === 'youtube') {
      try { ytOrigin = new URL(w.url).origin; } catch { ytOrigin = 'https://www.youtube.com'; }
      iframe = h('iframe', {
        class: 'stage-video', src: w.url, title: w.title || 'YouTube video',
        allow: 'autoplay; encrypted-media; picture-in-picture; fullscreen',
        allowfullscreen: true, referrerpolicy: 'strict-origin-when-cross-origin',
      });
      iframe.addEventListener('load', () => {
        postYt({ event: 'listening', id: 'nv', channel: 'widget' });
        syncPlayer(true);
        setTimeout(() => syncPlayer(true), 700);
        setTimeout(() => syncPlayer(false), 1600);
      });
      stageEl.append(iframe);
      setTimeout(() => { postYt({ event: 'listening', id: 'nv', channel: 'widget' }); syncPlayer(true); }, 500);
    } else {
      startCanvas();
    }
  }

  // ------------------------------------------------------------ playback sync

  function syncPlayer(force) {
    const w = state.watch;
    if (!w) return;
    const target = expectedTime();

    if (w.kind === 'file' && video) {
      if (force && Number.isFinite(target)) {
        try {
          if (Math.abs(video.currentTime - target) > 0.4 || force === true) video.currentTime = target;
        } catch { /* not seekable yet */ }
      } else if (!force && video.readyState >= 1 && Math.abs(video.currentTime - target) > 1.2) {
        try { video.currentTime = target; } catch { /* ignore */ }
      }
      if (w.playing) {
        if (video.paused) {
          const attempt = video.play();
          if (attempt?.catch) attempt.catch(() => showTapOverlay());
        }
      } else if (!video.paused) {
        video.pause();
      }
    } else if (w.kind === 'youtube' && iframe) {
      if (force) {
        postYt({ event: 'command', func: 'seekTo', args: [Math.max(0, Math.floor(target)), true] });
      } else if (ytInfo && typeof ytInfo.currentTime === 'number' && Math.abs(ytInfo.currentTime - target) > 2.5) {
        postYt({ event: 'command', func: 'seekTo', args: [Math.max(0, Math.floor(target)), true] });
      }
      postYt({ event: 'command', func: w.playing ? 'playVideo' : 'pauseVideo', args: [] });
    }
  }

  function onYtMessage(event) {
    if (!iframe || event.source !== iframe.contentWindow) return;
    let data = event.data;
    if (typeof data === 'string') {
      try { data = JSON.parse(data); } catch { return; }
    }
    if (data?.event === 'infoDelivery' && data.info) ytInfo = data.info;
    else if (data?.info && typeof data.info === 'object') ytInfo = data.info;
  }
  window.addEventListener('message', onYtMessage);

  // ------------------------------------------------------------ control events

  async function setSource(url, kind) {
    const res = await actions.setWatchSource(url, kind);
    if (res?.error) { toast(res.error, 'error'); return; }
    urlInput.value = '';
  }

  sourceForm.addEventListener('submit', (event) => {
    event.preventDefault();
    const url = urlInput.value.trim();
    if (!url) { toast('Paste a video link first.', 'error'); return; }
    setSource(url);
  });

  playBtn.addEventListener('click', () => {
    const w = state.watch;
    if (!w) return;
    actions.watchControl(w.playing ? 'pause' : 'play', localTime()).then((res) => {
      if (res?.error) toast(res.error, 'error');
    });
  });

  backBtn.addEventListener('click', () => {
    actions.watchControl('seek', Math.max(0, expectedTime() - 15)).then((res) => {
      if (res?.error) toast(res.error, 'error');
    });
  });

  fwdBtn.addEventListener('click', () => {
    actions.watchControl('seek', expectedTime() + 15).then((res) => {
      if (res?.error) toast(res.error, 'error');
    });
  });

  muteBtn.addEventListener('click', () => {
    muted = !muted;
    if (video) video.muted = muted;
    muteBtn.textContent = muted ? '🔇 Muted' : '🔊 Sound on';
  });

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && state.watch) syncPlayer(true);
  });

  window.addEventListener('resize', resizeCanvas);

  // ------------------------------------------------------------ state binding

  function applyWatch() {
    const w = state.watch;
    if (!w) { clear(stageEl); stageKey = ''; return; }
    buildStage();
    titleEl.textContent = w.title || 'Nothing playing';
    byEl.textContent = w.by ? `set by ${w.by.name}` : '';
    muteBtn.hidden = w.kind !== 'file';
    syncPlayer(true);
  }

  bus.on('watch', applyWatch);
  bus.on('room-state', applyWatch);
  bus.on('tab', (tab) => {
    if (tab === 'watch' && state.watch) {
      resizeCanvas();
      if (canvas && !raf && !root.hidden) drawFrame();
      syncPlayer(true);
    }
  });

  const ticker = setInterval(() => {
    const w = state.watch;
    if (!w) return;
    titleEl.textContent = w.title || 'Nothing playing';
    playBtn.textContent = w.playing ? '❚❚ Pause' : '▶ Play';
    timeEl.textContent = formatDuration(localTime());
    if (w.kind === 'ambient' && canvas && !raf && !root.hidden) drawFrame();
    if (w.playing || w.kind === 'file') syncPlayer(false);
  }, 400);

  bus.on('room-state', () => {
    // stage may have re-rendered while hidden; make sure size is current once visible
    requestAnimationFrame(resizeCanvas);
  });

  return {
    root,
    refresh() { applyWatch(); requestAnimationFrame(resizeCanvas); },
    destroy() {
      clearInterval(ticker);
      stopCanvas();
      window.removeEventListener('message', onYtMessage);
    },
  };
}
