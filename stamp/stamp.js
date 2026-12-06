/*
 * Wave Stamp: gradient stamp brushes over an animated pattern background.
 *
 * Three canvases make every frame:
 *   paint    your strokes, kept between frames (transparent where unpainted)
 *   compose  the background pattern for this moment + the paint on top
 *   view     what you see and what is exported/recorded; optionally seen through ribbed glass
 * Guides and safe zones are drawn on a separate overlay, so they never end up in exports.
 *
 * A stroke is a row of stamps placed every `spacing` pixels. Each stamp's colours shift a
 * little (gradient speed), so the overlapping edges of consecutive stamps form stripes.
 */
(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  const TAU = Math.PI * 2;

  const FORMATS = {
    post: { w: 1080, h: 1350 },
    story: { w: 1080, h: 1920 },
    square: { w: 1080, h: 1080 },
    wide: { w: 1920, h: 1080 }
  };

  const state = {
    format: 'post', overlay: 'none',
    brush: 'halo', eraser: null, letter: 'A',
    size: 320, spacing: 3, bands: 1,
    palette: ['#4b2bff', '#ff7a59', '#35e05a'], gradSpeed: 0.15, phase: 0,
    symmetry: 'both', guides: true,
    pattern: 'dots', patText: 'wave', bgColor: '#7a6cf2', patColor: '#a65f3a', patSize: 18, patSpacing: 30,
    animate: true, waveSpeed: 0.47, waveIntensity: 0.25, paused: false,
    glass: false, reed: 64, glassStrength: 0.6
  };

  const stage = $('stage'), frame = $('frame'), view = $('view'), overlay = $('overlay');
  const vctx = view.getContext('2d');
  let W = 0, H = 0;
  let paint, pctx, compose, cctx, ribShade = null;
  const undoStack = [], redoStack = [];

  /* ---------- notices ---------- */

  let noticeTimer = 0;
  function notice(text, ms = 3500) {
    const hint = $('hint');
    hint.textContent = text;
    hint.classList.remove('gone');
    clearTimeout(noticeTimer);
    noticeTimer = setTimeout(() => hint.classList.add('gone'), ms);
  }

  /* ---------- colour ---------- */

  const hexToRgb = hex => { const n = parseInt(hex.slice(1), 16); return [(n >> 16) & 255, (n >> 8) & 255, n & 255]; };
  const rgbToHex = c => '#' + c.map(v => Math.round(v).toString(16).padStart(2, '0')).join('');
  let paletteRgb = state.palette.map(hexToRgb);

  // Colour at t (0..1) around the palette loop: first → second → third → back to first.
  function paletteAt(t) {
    const n = paletteRgb.length;
    const seg = (((t % 1) + 1) % 1) * n;
    const i = Math.floor(seg), f = seg - i;
    const a = paletteRgb[i % n], b = paletteRgb[(i + 1) % n];
    return [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f, a[2] + (b[2] - a[2]) * f];
  }
  const css = (c, k = 1) => `rgb(${c[0] * k | 0},${c[1] * k | 0},${c[2] * k | 0})`;

  // Fills a gradient with `bands` trips around the palette, offset by phase.
  function addStops(g, phase, bands, rim = false) {
    const steps = Math.max(8, Math.round(bands * 14));
    for (let i = 0; i <= steps; i++) {
      const t = i / steps;
      let c = paletteAt(t * bands + phase);
      let k = 1;
      if (rim) k = t > 0.86 ? Math.max(0.15, 1 - (t - 0.86) / 0.14 * 0.85) : 1; // dark rim on the orb
      g.addColorStop(t, css(c, k));
    }
  }

  function updateGradientBar() {
    $('gradient-bar').style.background = `linear-gradient(90deg, ${state.palette.join(', ')}, ${state.palette[0]})`;
  }

  /* ---------- stamps ---------- */

  const checkerCache = new Map();
  function checkerPattern(ctx, cell) {
    const key = Math.round(cell);
    if (!checkerCache.has(key)) {
      const c = document.createElement('canvas');
      c.width = c.height = key * 2;
      const x = c.getContext('2d');
      x.fillStyle = '#111'; x.fillRect(0, 0, key * 2, key * 2);
      x.fillStyle = '#fafafa'; x.fillRect(0, 0, key, key); x.fillRect(key, key, key, key);
      checkerCache.set(key, c);
      if (checkerCache.size > 40) checkerCache.delete(checkerCache.keys().next().value);
    }
    return ctx.createPattern(checkerCache.get(key), 'repeat');
  }

  function drawStamp(ctx, brush, x, y, s, phase, fx, fy) {
    const h = s / 2;
    ctx.save();
    ctx.translate(x, y);
    ctx.scale(fx ? -1 : 1, fy ? -1 : 1);
    if (brush === 'halo') {
      // A square filled with rings of colour from the centre out.
      const g = ctx.createRadialGradient(0, 0, 0, 0, 0, h * 1.42);
      addStops(g, phase, state.bands);
      ctx.fillStyle = g;
      ctx.fillRect(-h, -h, s, s);
    } else if (brush === 'orb') {
      // A round lens of concentric rings with a dark rim.
      const g = ctx.createRadialGradient(0, 0, 0, 0, 0, h);
      addStops(g, phase, state.bands + 1, true);
      ctx.fillStyle = g;
      ctx.beginPath(); ctx.arc(0, 0, h, 0, TAU); ctx.fill();
    } else if (brush === 'bars') {
      // A square of vertical colour bars.
      const g = ctx.createLinearGradient(-h, 0, h, 0);
      addStops(g, phase, state.bands + 1);
      ctx.fillStyle = g;
      ctx.fillRect(-h, -h, s, s);
    } else if (brush === 'checker') {
      // A checkerboard square; the pattern slides as the stroke goes on.
      const cell = Math.max(2, s / 8);
      const p = checkerPattern(ctx, cell);
      const off = (phase * cell * 2) % (cell * 2);
      p.setTransform(new DOMMatrix([1, 0, 0, 1, off - h, -h]));
      ctx.fillStyle = p;
      ctx.fillRect(-h, -h, s, s);
    }
    ctx.restore();
  }

  function eraseStamp(ctx, shape, x, y, s, fx, fy) {
    const h = s / 2;
    ctx.save();
    ctx.globalCompositeOperation = 'destination-out';
    ctx.translate(x, y);
    ctx.scale(fx ? -1 : 1, fy ? -1 : 1);
    ctx.fillStyle = '#000';
    if (shape === 'square') ctx.fillRect(-h, -h, s, s);
    else if (shape === 'ellipse') { ctx.beginPath(); ctx.ellipse(0, 0, h, h * 0.62, 0, 0, TAU); ctx.fill(); }
    else {
      ctx.font = `900 ${s}px system-ui, -apple-system, "Segoe UI", sans-serif`;
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText(state.letter || 'A', 0, s * 0.04);
    }
    ctx.restore();
  }

  // The symmetric copies of a point: [x, y, flipX, flipY].
  function copies(x, y) {
    const list = [[x, y, false, false]];
    const sym = state.symmetry;
    if (sym === 'lr' || sym === 'both') list.push([W - x, y, true, false]);
    if (sym === 'tb' || sym === 'both') list.push([x, H - y, false, true]);
    if (sym === 'both') list.push([W - x, H - y, true, true]);
    return list;
  }

  function stampAt(x, y, pressure) {
    const s = state.size * pressure;
    for (const [cx, cy, fx, fy] of copies(x, y)) {
      if (state.eraser) eraseStamp(pctx, state.eraser, cx, cy, s, fx, fy);
      else drawStamp(pctx, state.brush, cx, cy, s, state.phase, fx, fy);
    }
    if (!state.eraser) state.phase = (state.phase + state.gradSpeed * Math.max(1, state.spacing) * 0.01) % 1;
  }

  /* ---------- canvas setup ---------- */

  const makeCanvas = (w, h) => { const c = document.createElement('canvas'); c.width = w; c.height = h; return c; };

  function setFormat(key) {
    const f = FORMATS[key];
    const old = paint;
    state.format = key;
    W = f.w; H = f.h;
    view.width = W; view.height = H;
    paint = makeCanvas(W, H); pctx = paint.getContext('2d');
    compose = makeCanvas(W, H); cctx = compose.getContext('2d');
    ribShade = null;
    // Keep the painting, centred on the new canvas.
    if (old) pctx.drawImage(old, Math.round((W - old.width) / 2), Math.round((H - old.height) / 2));
    undoStack.length = 0; redoStack.length = 0;
    syncHistory();
    document.querySelectorAll('#formats [data-format]').forEach(b => b.setAttribute('aria-checked', String(b.dataset.format === key)));
    fit();
  }

  function fit() {
    const r = stage.getBoundingClientRect();
    const pad = 24;
    const k = Math.min((r.width - pad * 2) / W, (r.height - pad * 2) / H);
    const w = Math.max(40, W * k), h = Math.max(40, H * k);
    frame.style.width = `${w}px`; frame.style.height = `${h}px`;
    const dpr = window.devicePixelRatio || 1;
    overlay.width = Math.round(w * dpr); overlay.height = Math.round(h * dpr);
    drawOverlay();
  }

  /* ---------- overlay: guides and safe zones (never exported) ---------- */

  function drawOverlay() {
    const ctx = overlay.getContext('2d');
    const w = overlay.width, h = overlay.height, d = window.devicePixelRatio || 1;
    ctx.clearRect(0, 0, w, h);
    ctx.lineWidth = d;
    ctx.setLineDash([6 * d, 6 * d]);
    if (state.guides && state.symmetry !== 'off') {
      ctx.strokeStyle = 'rgba(255,255,255,.75)';
      ctx.beginPath();
      if (state.symmetry === 'lr' || state.symmetry === 'both') { ctx.moveTo(w / 2, 0); ctx.lineTo(w / 2, h); }
      if (state.symmetry === 'tb' || state.symmetry === 'both') { ctx.moveTo(0, h / 2); ctx.lineTo(w, h / 2); }
      ctx.stroke();
    }
    if (state.overlay === 'thirds') {
      ctx.strokeStyle = 'rgba(0,0,0,.45)';
      ctx.beginPath();
      for (const t of [1 / 3, 2 / 3]) { ctx.moveTo(w * t, 0); ctx.lineTo(w * t, h); ctx.moveTo(0, h * t); ctx.lineTo(w, h * t); }
      ctx.stroke();
    } else if (state.overlay === 'safe') {
      // Instagram covers roughly the top 14% and bottom 20% of a story with its own UI.
      const top = h * (state.format === 'story' ? 0.14 : 0.06), bottom = h * (state.format === 'story' ? 0.2 : 0.1);
      ctx.setLineDash([]);
      ctx.fillStyle = 'rgba(10,10,14,.38)';
      ctx.fillRect(0, 0, w, top); ctx.fillRect(0, h - bottom, w, bottom);
      ctx.setLineDash([6 * d, 6 * d]);
      ctx.strokeStyle = 'rgba(255,255,255,.8)';
      ctx.beginPath(); ctx.moveTo(0, top); ctx.lineTo(w, top); ctx.moveTo(0, h - bottom); ctx.lineTo(w, h - bottom); ctx.stroke();
      ctx.fillStyle = 'rgba(255,255,255,.9)';
      ctx.font = `${11 * d}px system-ui, sans-serif`;
      ctx.fillText('Covered by the app’s buttons and captions', 10 * d, top - 8 * d);
    }
  }

  /* ---------- background ---------- */

  function drawBackground(ctx, t) {
    ctx.fillStyle = state.bgColor;
    ctx.fillRect(0, 0, W, H);
    ctx.fillStyle = state.patColor;
    const sp = state.patSpacing, base = state.patSize, k = state.animate ? state.waveIntensity : 0;
    const ph = t * state.waveSpeed * 2; // one loop lasts π / waveSpeed seconds
    const text = state.patText || 'a';
    if (state.pattern === 'letters') {
      ctx.font = `700 ${base * 1.4}px system-ui, -apple-system, sans-serif`;
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    } else ctx.beginPath();
    let n = 0;
    for (let y = sp / 2; y < H + sp / 2; y += sp) {
      for (let x = sp / 2; x < W + sp / 2; x += sp, n++) {
        // A wave rolls diagonally across the grid: elements swell and bob as it passes.
        const a = ph - (x * 0.6 + y) * 0.011;
        const sz = Math.max(0, base * (1 + k * 1.6 * Math.sin(a)));
        const oy = k * sp * 0.35 * Math.cos(a);
        if (state.pattern === 'dots') { ctx.moveTo(x + sz / 2, y + oy); ctx.arc(x, y + oy, sz / 2, 0, TAU); }
        else if (state.pattern === 'squares') ctx.rect(x - sz / 2, y + oy - sz / 2, sz, sz);
        else {
          const sc = sz / Math.max(1, base);
          ctx.setTransform(sc, 0, 0, sc, x, y + oy);
          ctx.fillText(text[n % text.length], 0, 0);
        }
      }
    }
    if (state.pattern === 'letters') ctx.setTransform(1, 0, 0, 1, 0, 0);
    else ctx.fill();
  }

  /* ---------- ribbed glass ---------- */

  function ribShading() {
    if (ribShade && ribShade.key === `${W}:${H}:${state.reed}`) return ribShade.canvas;
    const c = makeCanvas(W, H), ctx = c.getContext('2d');
    const R = state.reed;
    for (let x0 = 0; x0 < W; x0 += R) {
      const g = ctx.createLinearGradient(x0, 0, x0 + R, 0);
      g.addColorStop(0, 'rgba(0,0,0,.22)');
      g.addColorStop(0.12, 'rgba(255,255,255,0)');
      g.addColorStop(0.24, 'rgba(255,255,255,.28)');
      g.addColorStop(0.34, 'rgba(255,255,255,0)');
      g.addColorStop(0.8, 'rgba(0,0,0,0)');
      g.addColorStop(1, 'rgba(0,0,0,.28)');
      ctx.fillStyle = g;
      ctx.fillRect(x0, 0, R, H);
    }
    ribShade = { key: `${W}:${H}:${R}`, canvas: c };
    return c;
  }

  // Each vertical rib acts like a cylinder lens: the strip behind it is squeezed and flipped.
  function drawGlass(dst, src) {
    const R = state.reed, k = state.glassStrength, step = 2;
    for (let x0 = 0; x0 < W; x0 += R) {
      for (let sx = 0; sx < R && x0 + sx < W; sx += step) {
        const u = ((sx + step / 2) / R) * 2 - 1;
        const off = -k * R * 0.45 * u * (1 + 0.6 * u * u);
        const from = Math.min(W - step, Math.max(0, Math.round(x0 + sx + off)));
        dst.drawImage(src, from, 0, step, H, x0 + sx, 0, step, H);
      }
    }
    dst.drawImage(ribShading(), 0, 0);
  }

  /* ---------- frame loop ---------- */

  let clock = 0, lastNow = performance.now();
  function renderFrame() {
    drawBackground(cctx, clock);
    cctx.drawImage(paint, 0, 0);
    if (state.glass) drawGlass(vctx, compose);
    else vctx.drawImage(compose, 0, 0);
  }
  function tick(now) {
    const dt = Math.min(0.1, (now - lastNow) / 1000);
    lastNow = now;
    if (!state.paused && state.animate) clock += dt;
    renderFrame();
    requestAnimationFrame(tick);
  }

  /* ---------- painting ---------- */

  let drawing = null; // { id, x, y, carry }
  let penSeen = false;
  const toCanvas = e => {
    const r = view.getBoundingClientRect();
    return { x: ((e.clientX - r.left) * W) / r.width, y: ((e.clientY - r.top) * H) / r.height };
  };
  const pressureOf = e => (e.pointerType === 'pen' && e.pressure > 0 ? 0.3 + e.pressure * 0.9 : 1);

  function pushUndo() {
    const c = makeCanvas(W, H);
    c.getContext('2d').drawImage(paint, 0, 0);
    undoStack.push(c);
    if (undoStack.length > 30) undoStack.shift();
    redoStack.length = 0;
    syncHistory();
  }
  function swap(from, to) {
    if (!from.length) return;
    const c = makeCanvas(W, H);
    c.getContext('2d').drawImage(paint, 0, 0);
    to.push(c);
    const prev = from.pop();
    pctx.clearRect(0, 0, W, H);
    pctx.drawImage(prev, 0, 0);
    syncHistory();
  }
  const undo = () => swap(undoStack, redoStack);
  const redo = () => swap(redoStack, undoStack);
  function syncHistory() { $('undo').disabled = !undoStack.length; $('redo').disabled = !redoStack.length; }

  view.addEventListener('pointerdown', e => {
    if (e.button !== 0 && e.pointerType === 'mouse') return;
    if (e.pointerType === 'pen') penSeen = true;
    else if (e.pointerType === 'touch' && penSeen) return; // a resting palm doesn't paint
    if (drawing) return;
    e.preventDefault();
    view.setPointerCapture(e.pointerId);
    pushUndo();
    const p = toCanvas(e);
    drawing = { id: e.pointerId, x: p.x, y: p.y, carry: 0 };
    stampAt(p.x, p.y, pressureOf(e));
    $('hint').classList.add('gone');
  });

  view.addEventListener('pointermove', e => {
    if (!drawing || e.pointerId !== drawing.id) return;
    const events = e.getCoalescedEvents ? e.getCoalescedEvents() : [];
    for (const ev of events.length ? events : [e]) {
      const p = toCanvas(ev);
      const dx = p.x - drawing.x, dy = p.y - drawing.y, len = Math.hypot(dx, dy);
      const sp = Math.max(1, state.spacing);
      let d = sp - drawing.carry;
      while (d <= len) {
        stampAt(drawing.x + (dx * d) / len, drawing.y + (dy * d) / len, pressureOf(ev));
        d += sp;
      }
      drawing.carry = len - (d - sp);
      drawing.x = p.x; drawing.y = p.y;
    }
  });
  const endStroke = e => { if (drawing && e.pointerId === drawing.id) drawing = null; };
  view.addEventListener('pointerup', endStroke);
  view.addEventListener('pointercancel', endStroke);

  /* ---------- saving files ---------- */

  // On claude.ai the page can't start downloads itself, so files go through the viewer's
  // save dialog. Opened locally, an ordinary download link is used.
  const downloadsReady = window.claude && window.claude.use
    ? window.claude.use('downloads').catch(() => null)
    : Promise.resolve(null);

  async function save(blob, name) {
    if (window.claude) {
      const downloads = await downloadsReady;
      if (!downloads) { notice("Saving files isn't available in this view."); return false; }
      try { await downloads.save({ filename: name, data: blob }); return true; }
      catch (err) {
        if (err && err.code === 'declined') return false;
        if (err && err.code === 'host_unavailable') notice('This app cannot save files. Open the page in a browser to export.');
        else if (err && err.code === 'rate_limited') notice('A save is already waiting for your answer.');
        else notice("The file couldn't be saved. Try again.");
        return false;
      }
    }
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob); a.download = name;
    document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
    return true;
  }

  $('export').addEventListener('click', async () => {
    renderFrame();
    const blob = await new Promise(r => view.toBlob(r, 'image/png'));
    if (await save(blob, `wave-stamp-${state.format}.png`)) notice(`Saved a ${W} × ${H} PNG.`);
  });

  // Records exactly one wave cycle, so the video loops without a jump.
  let recording = null;
  $('record').addEventListener('click', () => {
    const btn = $('record');
    if (recording) { recording.stop(); return; }
    if (!view.captureStream || !window.MediaRecorder) { notice('This browser cannot record video from the canvas.'); return; }
    const types = ['video/mp4;codecs=avc1', 'video/mp4', 'video/webm;codecs=vp9', 'video/webm'];
    const mime = types.find(t => MediaRecorder.isTypeSupported(t));
    if (!mime) { notice('This browser cannot record video from the canvas.'); return; }
    const seconds = state.animate ? Math.min(20, Math.max(1.5, Math.PI / state.waveSpeed)) : 4;
    const chunks = [];
    const rec = new MediaRecorder(view.captureStream(30), { mimeType: mime, videoBitsPerSecond: 10e6 });
    rec.ondataavailable = e => { if (e.data.size) chunks.push(e.data); };
    rec.onstop = async () => {
      clearInterval(timer);
      recording = null;
      btn.classList.remove('recording'); btn.textContent = 'Record loop video';
      const ext = mime.startsWith('video/mp4') ? 'mp4' : 'webm';
      const blob = new Blob(chunks, { type: mime.split(';')[0] });
      if (await save(blob, `wave-stamp-loop.${ext}`)) notice(`Saved a ${seconds.toFixed(1)} s loop.`);
    };
    state.paused = false; syncPause();
    clock = 0; // start at the top of the wave so the end meets the beginning
    rec.start(250);
    recording = rec;
    const started = performance.now();
    btn.classList.add('recording');
    const timer = setInterval(() => {
      const left = Math.max(0, seconds - (performance.now() - started) / 1000);
      btn.textContent = `Recording… ${left.toFixed(1)} s (click to stop)`;
    }, 100);
    setTimeout(() => { if (rec.state === 'recording') rec.stop(); }, seconds * 1000);
    if (!state.animate) notice('The background is still, so this records 4 seconds.');
  });

  /* ---------- controls ---------- */

  function radio(groupId, attr, value) {
    document.querySelectorAll(`#${groupId} [data-${attr}]`).forEach(b => b.setAttribute('aria-checked', String(b.dataset[attr] === value)));
  }

  // Brush tiles, each drawn with the brush itself.
  const BRUSHES = { halo: 'Halo square', orb: 'Ringed orb', bars: 'Colour bars', checker: 'Checkerboard' };
  function renderBrushTiles() {
    const box = $('brushes');
    box.textContent = '';
    Object.entries(BRUSHES).forEach(([key, label]) => {
      const b = document.createElement('button');
      b.type = 'button'; b.dataset.brush = key; b.title = label;
      b.setAttribute('role', 'radio'); b.setAttribute('aria-label', label);
      const c = makeCanvas(112, 112);
      const ctx = c.getContext('2d');
      ctx.fillStyle = '#26272b'; ctx.fillRect(0, 0, 112, 112);
      drawStamp(ctx, key, 56, 56, key === 'orb' ? 92 : 84, 0, false, false);
      b.append(c);
      b.addEventListener('click', () => { state.brush = key; state.eraser = null; syncTools(); });
      box.append(b);
    });
  }
  function syncTools() {
    document.querySelectorAll('#brushes [data-brush]').forEach(b => b.setAttribute('aria-checked', String(!state.eraser && b.dataset.brush === state.brush)));
    radio('erasers', 'eraser', state.eraser || '');
    $('letter-field').hidden = state.eraser !== 'letter';
  }
  document.querySelectorAll('#erasers [data-eraser]').forEach(b => b.addEventListener('click', () => {
    state.eraser = state.eraser === b.dataset.eraser ? null : b.dataset.eraser;
    syncTools();
  }));
  $('letter').addEventListener('input', e => { state.letter = e.target.value.trim() || 'A'; });

  const SLIDERS = {
    size: { div: 1, fmt: v => `${v} px` },
    spacing: { div: 1, fmt: v => `${v} px` },
    bands: { div: 1, fmt: v => `${v}`, after: renderBrushTiles },
    gradSpeed: { div: 100, fmt: v => (v / 100).toFixed(2) },
    patSize: { div: 1, fmt: v => `${v} px` },
    patSpacing: { div: 1, fmt: v => `${v} px` },
    waveSpeed: { div: 100, fmt: v => (v / 100).toFixed(2) },
    waveIntensity: { div: 100, fmt: v => (v / 100).toFixed(2) },
    reed: { div: 1, fmt: v => `${v} px`, key: 'reed', after: () => { ribShade = null; } },
    glassStrength: { div: 100, fmt: v => `${v}%` }
  };
  Object.entries(SLIDERS).forEach(([id, c]) => {
    const input = $(id), key = c.key || id;
    const sync = () => {
      state[key] = Number(input.value) / c.div;
      $(id + '-out').textContent = c.fmt(Number(input.value));
      if (c.after) c.after();
    };
    input.value = Math.round(state[key] * c.div);
    input.addEventListener('input', sync);
    sync();
  });

  // Colours.
  function setPalette(colors) {
    state.palette = colors;
    paletteRgb = colors.map(hexToRgb);
    ['c0', 'c1', 'c2'].forEach((id, i) => { $(id).value = colors[i]; });
    updateGradientBar();
    renderBrushTiles(); syncTools();
  }
  ['c0', 'c1', 'c2'].forEach((id, i) => $(id).addEventListener('input', () => {
    const p = state.palette.slice(); p[i] = $(id).value; setPalette(p);
  }));
  function hsl(h, s, l) {
    const a = s * Math.min(l, 1 - l);
    const f = n => { const k = (n + h / 30) % 12; return l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1)); };
    return rgbToHex([f(0) * 255, f(8) * 255, f(4) * 255]);
  }
  $('randomize').addEventListener('click', () => {
    const h = Math.random() * 360, spread = 90 + Math.random() * 60;
    setPalette([0, 1, 2].map(i => hsl((h + i * spread) % 360, 0.75 + Math.random() * 0.25, 0.45 + Math.random() * 0.2)));
  });

  // Symmetry.
  document.querySelectorAll('#symmetry [data-sym]').forEach(b => b.addEventListener('click', () => {
    state.symmetry = b.dataset.sym; radio('symmetry', 'sym', state.symmetry); drawOverlay();
  }));
  $('guides').addEventListener('change', e => { state.guides = e.target.checked; drawOverlay(); });

  // Background.
  document.querySelectorAll('#patterns [data-pattern]').forEach(b => b.addEventListener('click', () => {
    state.pattern = b.dataset.pattern; radio('patterns', 'pattern', state.pattern);
    $('pattext-field').hidden = state.pattern !== 'letters';
  }));
  $('pattext').addEventListener('input', e => { state.patText = e.target.value || 'a'; });
  $('bg-color').value = state.bgColor;
  $('pat-color').value = state.patColor;
  $('bg-color').addEventListener('input', e => { state.bgColor = e.target.value; });
  $('pat-color').addEventListener('input', e => { state.patColor = e.target.value; });
  $('animate').addEventListener('change', e => { state.animate = e.target.checked; });

  function syncPause() { $('pause').textContent = state.paused ? 'Play animation' : 'Pause animation'; }
  $('pause').addEventListener('click', () => { state.paused = !state.paused; syncPause(); });

  // Glass.
  $('glass').addEventListener('change', e => { state.glass = e.target.checked; });

  // Format and overlay.
  document.querySelectorAll('#formats [data-format]').forEach(b => b.addEventListener('click', () => {
    if (b.dataset.format !== state.format) setFormat(b.dataset.format);
  }));
  $('overlay-kind').addEventListener('change', e => { state.overlay = e.target.value; drawOverlay(); });

  $('undo').addEventListener('click', undo);
  $('redo').addEventListener('click', redo);
  $('clear').addEventListener('click', () => { pushUndo(); pctx.clearRect(0, 0, W, H); });

  document.addEventListener('keydown', e => {
    if (e.target.closest('input, select, textarea')) return;
    const mod = e.metaKey || e.ctrlKey;
    if (mod && e.key.toLowerCase() === 'z') { e.preventDefault(); e.shiftKey ? redo() : undo(); }
    else if (mod && e.key.toLowerCase() === 'y') { e.preventDefault(); redo(); }
    else if (e.key === ' ') { e.preventDefault(); state.paused = !state.paused; syncPause(); }
  });
  addEventListener('resize', fit);

  /* ---------- start with an example ---------- */

  // A mirrored sample so the tool opens showing what it does; Clear or Undo removes it.
  function paintExample() {
    pushUndo();
    const pts = [];
    for (let i = 0; i <= 220; i++) {
      const t = i / 220;
      pts.push([W * (0.16 + 0.3 * t), H * (0.1 + 0.42 * t) + Math.sin(t * Math.PI * 1.6) * H * 0.06]);
    }
    const saved = { brush: state.brush, size: state.size };
    const run = (brush, size, from, to) => {
      state.brush = brush; state.size = size;
      for (let i = from; i < to; i += 2) stampAt(pts[i][0], pts[i][1], 1);
    };
    run('halo', 300, 0, 120);
    run('checker', 240, 90, 200);
    run('orb', 160, 180, 221);
    Object.assign(state, saved);
  }

  radio('symmetry', 'sym', state.symmetry);
  radio('patterns', 'pattern', state.pattern);
  setPalette(state.palette);
  syncTools();
  syncPause();
  setFormat(state.format);
  paintExample();
  undoStack.length = 0; syncHistory(); // the example isn't an undo step
  requestAnimationFrame(tick);
  window.waveStamp = { state, get canvas() { return view; } }; // handy for debugging in the console
})();
