/* Glass Brush UI: input, controls, layers, history, symmetry, zoom, background, brushes and export. */
(() => {
  'use strict';
  const { Engine, MATERIALS, DISPLACEMENTS, hexToRgb } = window.GlassBrush;
  const $ = id => document.getElementById(id);

  const stage = $('stage'), board = $('board');
  const strokeCanvas = $('strokes'), backdropCanvas = $('backdrop'), guideCanvas = $('guides');

  /* ---------- storage (per browser, optional) ---------- */

  const store = {
    get(key, fallback) { try { const v = localStorage.getItem('glassbrush:' + key); return v ? JSON.parse(v) : fallback; } catch { return fallback; } },
    set(key, value) { try { localStorage.setItem('glassbrush:' + key, JSON.stringify(value)); } catch { /* storage unavailable */ } }
  };

  /* ---------- canvas size ---------- */

  // Internal resolution follows the screen, capped so shading stays fast.
  const stageRect = stage.getBoundingClientRect();
  let cssW = Math.max(320, Math.floor(stageRect.width - 32));
  let cssH = Math.max(240, Math.floor(stageRect.height - 32));
  let scale = Math.min(window.devicePixelRatio || 1, 2);
  const MAX_PIXELS = 3.2e6;
  if (cssW * cssH * scale * scale > MAX_PIXELS) scale = Math.sqrt(MAX_PIXELS / (cssW * cssH));
  let W = Math.round(cssW * scale), H = Math.round(cssH * scale);
  let aspect = W / H;

  const engine = new Engine(strokeCanvas, W, H, { unit: scale });
  backdropCanvas.width = W; backdropCanvas.height = H;

  function fitBoard() {
    const r = stage.getBoundingClientRect();
    let w = r.width - 32, h = w / aspect;
    if (h > r.height - 32) { h = r.height - 32; w = h * aspect; }
    board.style.width = `${Math.max(50, w)}px`;
    board.style.height = `${Math.max(50, h)}px`;
    updateShadow();
    drawGuides();
  }

  /* ---------- state ---------- */

  const savedColors = store.get('colors', {});
  const state = {
    material: 'glass',
    colors: Object.fromEntries(Object.entries(MATERIALS).map(([k, m]) => [k, savedColors[k] || m.color || '#ffffff'])),
    mode: 'fuse',
    size: 20, relief: 1, grain: 1, convexity: 1, chaos: 0, rough: 0,
    disp: 'none', dispAmt: 0.5, dispScale: 14, dents: 0,
    taperStart: 'round', taperEnd: 'round', taperLen: 0.5,
    mirrorX: false, mirrorY: false, radial: 1, center: null, pickingCenter: false,
    backdrop: 'dots', bgColor: '#eeeae2', image: null,
    art: { scale: 1, x: 0, y: 0, opacity: 1 }, movingArt: false, // artwork placement: x, y as fractions of the canvas
    exportScope: 'strokes', exportFormat: 'png', exportSize: 2
  };
  const STYLE_KEYS = ['material', 'color', 'mode', 'relief', 'grain', 'convexity', 'chaos', 'rough', 'dents', 'disp', 'dispAmt', 'dispScale', 'taperStart', 'taperEnd', 'taperLen', 'scale', 'hidden'];
  const undoStack = [], redoStack = [];
  let selected = null;     // layer being edited, or null when the controls set up the next stroke
  let pendingEdit = null;  // { stroke, before } while a slider drag or move is in progress

  const hasMaterial = s => s.mode !== 'erase' && s.mode !== 'press';

  /* ---------- notices ---------- */

  let noticeTimer = 0;
  function notice(text, ms = 3500) {
    const hint = $('hint');
    hint.textContent = text;
    hint.classList.remove('gone');
    clearTimeout(noticeTimer);
    noticeTimer = setTimeout(() => hint.classList.add('gone'), ms);
  }

  /* ---------- background ---------- */

  function patternColor(hex) {
    const [r, g, b] = hexToRgb(hex);
    const light = r * 0.3 + g * 0.59 + b * 0.11 > 128;
    const f = light ? 0.84 : 1.35, a = light ? 0 : 18;
    return `rgb(${Math.min(255, r * f + a)},${Math.min(255, g * f + a)},${Math.min(255, b * f + a)})`;
  }

  // How big the artwork is drawn on a w × h canvas, before the user's own size setting.
  function artBaseScale(kind, w, h, image) {
    if (kind === 'image') return Math.max(w / image.width, h / image.height); // cover
    const fill = kind === 'framed' ? 0.72 : kind === 'sketch' ? 0.92 : 1;
    return Math.min((w * fill) / image.width, (h * fill) / image.height);    // whole artwork visible
  }
  const isArt = kind => kind === 'image' || kind === 'fit' || kind === 'framed' || kind === 'sketch';

  function paintBackdrop(ctx, w, h, kind, unit, image, bg, art = state.art) {
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, w, h);
    if (kind === 'dots') {
      ctx.fillStyle = patternColor(bg);
      const gap = 18 * unit;
      for (let y = gap / 2; y < h; y += gap) for (let x = gap / 2; x < w; x += gap) {
        ctx.beginPath(); ctx.arc(x, y, 1.6 * unit, 0, Math.PI * 2); ctx.fill();
      }
    } else if (kind === 'stripes') {
      ctx.fillStyle = patternColor(bg);
      const gap = 22 * unit;
      for (let x = 0; x < w; x += gap) ctx.fillRect(x, 0, gap * 0.45, h);
    } else if (isArt(kind) && image) {
      const s = artBaseScale(kind, w, h, image) * art.scale;
      const iw = image.width * s, ih = image.height * s;
      const x = (w - iw) / 2 + art.x * w, y = (h - ih) / 2 + art.y * h;
      ctx.save();
      ctx.imageSmoothingQuality = 'high';
      if (kind === 'image' || kind === 'fit') {
        ctx.globalAlpha = art.opacity;
        ctx.drawImage(image, x, y, iw, ih);
      } else if (kind === 'framed') {
        // A mounted print: white mat and a soft shadow.
        const mat = Math.min(w, h) * 0.035;
        ctx.save();
        ctx.shadowColor = 'rgba(30,24,16,.28)'; ctx.shadowBlur = 24 * unit; ctx.shadowOffsetY = 8 * unit;
        ctx.fillStyle = '#fbfaf7';
        ctx.fillRect(x - mat, y - mat, iw + mat * 2, ih + mat * 2);
        ctx.restore();
        ctx.globalAlpha = art.opacity;
        ctx.drawImage(image, x, y, iw, ih);
      } else {
        // A faint sketch to trace over; it is left out of exports.
        ctx.globalAlpha = 0.45 * art.opacity;
        ctx.drawImage(image, x, y, iw, ih);
      }
      ctx.restore();
    }
  }

  const backdropPixels = (ctx, w, h) => ctx.getImageData(0, 0, w, h).data;

  let backdropFrame = 0;
  function scheduleBackdrop() {
    if (backdropFrame) return;
    backdropFrame = requestAnimationFrame(() => { backdropFrame = 0; applyBackdrop(); });
  }

  function applyBackdrop() {
    const ctx = backdropCanvas.getContext('2d', { willReadFrequently: true });
    paintBackdrop(ctx, W, H, state.backdrop, scale, state.image, state.bgColor);
    engine.setBackdrop(hexToRgb(state.bgColor), backdropPixels(ctx, W, H));
    engine.rebuild(); // glass and emboss depend on the background
  }

  /* ---------- shadow and symmetry guides ---------- */

  function shadowParams(pxPerUnit) {
    const [lx, ly, lz] = engine.lightVector();
    const len = (1 - lz) * 14 + 3;
    return { dx: -lx * len * pxPerUnit, dy: -ly * len * pxPerUnit, blur: (6 + (1 - lz) * 8) * pxPerUnit };
  }
  function updateShadow() {
    const cssPerUnit = board.offsetWidth / cssW; // layout size, so zoom doesn't count twice
    const s = shadowParams(cssPerUnit);
    strokeCanvas.style.filter =
      `drop-shadow(${s.dx.toFixed(1)}px ${s.dy.toFixed(1)}px ${s.blur.toFixed(1)}px rgba(20,16,10,.32))`;
  }

  // Dashed lines showing the mirror axes and radial repeats; never exported.
  function drawGuides() {
    const dpr = window.devicePixelRatio || 1;
    const w = board.offsetWidth, h = board.offsetHeight;
    guideCanvas.width = Math.round(w * dpr); guideCanvas.height = Math.round(h * dpr);
    const ctx = guideCanvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    const n = state.radial, R = Math.hypot(w, h) * 2;
    const cx = state.center ? (state.center.x / W) * w : w / 2, cy = state.center ? (state.center.y / H) * h : h / 2;
    if (!state.mirrorX && !state.mirrorY && n < 2) return;
    ctx.strokeStyle = 'rgba(60,150,185,.55)';
    ctx.lineWidth = 1;
    ctx.setLineDash([5, 5]);
    ctx.beginPath();
    if (state.mirrorX) { ctx.moveTo(cx, 0); ctx.lineTo(cx, h); }
    if (state.mirrorY) { ctx.moveTo(0, cy); ctx.lineTo(w, cy); }
    if (n > 1) {
      for (let k = 0; k < n; k++) {
        const a = -Math.PI / 2 + (k * 2 * Math.PI) / n;
        ctx.moveTo(cx, cy); ctx.lineTo(cx + Math.cos(a) * R, cy + Math.sin(a) * R);
      }
    }
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.fillStyle = 'rgba(60,150,185,.8)';
    ctx.beginPath(); ctx.arc(cx, cy, 3, 0, Math.PI * 2); ctx.fill();
  }

  /* ---------- previews for materials and saved brushes ---------- */

  function renderPreview(spec) {
    const c = document.createElement('canvas');
    const pw = 128, ph = 60;
    const mini = new Engine(c, pw, ph, { unit: 1 });
    const bctx = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
    bctx.canvas.width = pw; bctx.canvas.height = ph;
    paintBackdrop(bctx, pw, ph, 'dots', 1, null, '#eeeae2');
    mini.setBackdrop(hexToRgb('#eeeae2'), backdropPixels(bctx, pw, ph));
    if (spec.disp === 'image' && engine.dispImage) mini.setDisplacementImage(engine.dispImage);
    const stroke = mini.beginStroke({ ...spec, mode: hasMaterial(spec) ? spec.mode : 'fuse', mirrorX: false, mirrorY: false, radial: 1 });
    const r = spec.size ? Math.min(11, Math.max(4, spec.size / 2.8)) : 7;
    for (let i = 0; i <= 40; i++) {
      const t = i / 40;
      mini.addPoint(stroke, { x: 14 + t * 100, y: 30 + Math.sin(t * Math.PI * 2) * 12, r, s: 0.5 });
    }
    stroke.done = true;
    mini.finish(stroke);
    mini.present();
    bctx.drawImage(c, 0, 0); // flatten onto the backdrop so glass shows refraction
    return bctx.canvas.toDataURL();
  }

  const materialButtons = {};
  Object.entries(MATERIALS).forEach(([key, m]) => {
    const b = document.createElement('button');
    b.type = 'button'; b.className = 'material';
    b.setAttribute('role', 'radio');
    b.innerHTML = `<img alt="" src="${renderPreview({ material: key, color: state.colors[key] })}"><span>${m.label}</span>`;
    b.addEventListener('click', () => pickMaterial(key));
    $('material-list').append(b);
    materialButtons[key] = b;
  });

  /* ---------- controls ---------- */

  const SLIDERS = {
    relief: { div: 100, fmt: v => `${v}%` },
    convexity: { div: 100, fmt: v => `${v}%` },
    grain: { div: 100, fmt: v => `${v}%` },
    chaos: { div: 100, fmt: v => `${v}%` },
    rough: { div: 100, fmt: v => `${v}%` },
    dents: { div: 100, fmt: v => `${v}%` },
    taperLen: { div: 100, fmt: v => `${v}%` },
    dispAmt: { div: 100, fmt: v => `${v}%` },
    dispScale: { div: 1, fmt: v => `${v}px` }
  };
  const showValue = (id, fmt) => { $(id + '-out').textContent = fmt(Number($(id).value)); };

  const dispSelect = $('disp');
  Object.entries(DISPLACEMENTS).forEach(([key, label]) => {
    const o = document.createElement('option');
    o.value = key; o.textContent = label;
    if (key === 'image') o.disabled = true;
    dispSelect.append(o);
  });

  const currentMaterial = () => (selected && hasMaterial(selected) ? selected.material : state.material);
  const currentColor = () => (selected && hasMaterial(selected) ? selected.color : state.colors[state.material]);

  // Puts either the selected layer's style or the next-stroke settings into the controls.
  function syncControls() {
    const s = selected;
    const src = s || state;
    $('edit-banner').hidden = !s;
    $('edit-note').hidden = !s;
    $('brush-heading').textContent = s ? 'Layer' : 'Brush';
    if (s) $('edit-label').textContent = `Editing ${layerName(s, engine.strokes.indexOf(s))}`;
    const material = currentMaterial();
    Object.entries(materialButtons).forEach(([k, b]) => b.setAttribute('aria-checked', String(k === material && (!s || hasMaterial(s)))));
    document.querySelectorAll('#modes [data-mode]').forEach(b => b.setAttribute('aria-checked', String(b.dataset.mode === src.mode)));
    $('color').value = currentColor() || '#ffffff';
    $('color').disabled = !!MATERIALS[material].paper || !!(s && !hasMaterial(s));
    $('size').value = s ? Math.round((s.baseSize * s.scale) / scale) : state.size;
    showValue('size', v => `${v}px`);
    Object.entries(SLIDERS).forEach(([key, c]) => {
      $(key).value = Math.round((src[key] ?? state[key]) * c.div);
      $(key).disabled = !!(s && !hasMaterial(s)) && key !== 'convexity' && key !== 'relief';
      showValue(key, c.fmt);
    });
    dispSelect.value = src.disp || 'none';
    document.querySelectorAll('#taper-start [data-end]').forEach(b => b.setAttribute('aria-checked', String(b.dataset.end === (src.taperStart || 'round'))));
    document.querySelectorAll('#taper-end [data-end]').forEach(b => b.setAttribute('aria-checked', String(b.dataset.end === (src.taperEnd || 'round'))));
    renderSwatches();
  }

  let rebuildFrame = 0;
  function scheduleRebuild() {
    if (rebuildFrame) return;
    rebuildFrame = requestAnimationFrame(() => { rebuildFrame = 0; engine.rebuild(); });
  }

  const pick = s => {
    const o = {};
    STYLE_KEYS.forEach(k => { o[k] = s[k]; });
    o.offset = { ...(s.offset || { x: 0, y: 0 }) };
    return o;
  };

  function editSelected(mutate) {
    if (!selected) return;
    if (!pendingEdit || pendingEdit.stroke !== selected) { commitEdit(); pendingEdit = { stroke: selected, before: pick(selected) }; }
    mutate(selected);
    scheduleRebuild();
  }
  function commitEdit() {
    if (!pendingEdit) return;
    const { stroke, before } = pendingEdit;
    pendingEdit = null;
    const after = pick(stroke);
    if (JSON.stringify(before) !== JSON.stringify(after)) commit({ type: 'restyle', stroke, before, after });
  }

  // Changes either the selected layer or the settings for the next stroke.
  function setStyle(key, value, { commitNow = false } = {}) {
    if (selected) { editSelected(s => { s[key] = value; }); if (commitNow) commitEdit(); }
    else state[key] = value;
  }

  $('size').addEventListener('input', () => {
    const v = Number($('size').value);
    if (selected) editSelected(s => { s.scale = (v * scale) / s.baseSize; });
    else state.size = v;
    showValue('size', x => `${x}px`);
  });
  Object.entries(SLIDERS).forEach(([key, c]) => {
    $(key).addEventListener('input', () => { setStyle(key, Number($(key).value) / c.div); showValue(key, c.fmt); });
    $(key).addEventListener('change', commitEdit);
  });
  $('size').addEventListener('change', commitEdit);
  dispSelect.addEventListener('change', () => {
    setStyle('disp', dispSelect.value, { commitNow: true });
    if (dispSelect.value !== 'none' && (selected ? selected.dispAmt : state.dispAmt) === 0) setStyle('dispAmt', 0.5, { commitNow: true });
    syncControls();
  });

  $('disp-input').addEventListener('change', e => {
    const file = e.target.files && e.target.files[0];
    if (!file) return;
    const img = new Image();
    img.onload = () => {
      // Keep a small greyscale copy; the pattern tiles it across the canvas.
      const s = Math.min(1, 512 / Math.max(img.width, img.height));
      const c = document.createElement('canvas');
      c.width = Math.max(1, Math.round(img.width * s)); c.height = Math.max(1, Math.round(img.height * s));
      const ctx = c.getContext('2d', { willReadFrequently: true });
      ctx.drawImage(img, 0, 0, c.width, c.height);
      engine.setDisplacementImage({ width: c.width, height: c.height, data: ctx.getImageData(0, 0, c.width, c.height).data });
      dispSelect.querySelector('[value=image]').disabled = false;
      setStyle('disp', 'image', { commitNow: true });
      syncControls();
      engine.rebuild();
      URL.revokeObjectURL(img.src);
      notice('Pattern image loaded. Light areas rise, dark areas sink.');
    };
    img.src = URL.createObjectURL(file);
    e.target.value = '';
  });

  // Colour: picker, five presets per material, and your own kept colours.
  function applyColor(hex) {
    $('color').value = hex;
    if (selected) { if (hasMaterial(selected)) { editSelected(s => { s.color = hex; }); commitEdit(); } }
    else { state.colors[state.material] = hex; store.set('colors', state.colors); }
    renderSwatches();
    renderLayers();
  }
  $('color').addEventListener('input', () => {
    const v = $('color').value;
    if (selected) editSelected(s => { s.color = v; });
    else state.colors[state.material] = v;
  });
  $('color').addEventListener('change', () => { commitEdit(); if (!selected) store.set('colors', state.colors); renderSwatches(); renderLayers(); });

  let myColors = store.get('my-colors', []);
  function swatchButton(hex, title) {
    const b = document.createElement('button');
    b.type = 'button'; b.className = 'swatch'; b.title = title;
    b.style.background = hex;
    b.setAttribute('aria-pressed', String((currentColor() || '').toLowerCase() === hex.toLowerCase()));
    return b;
  }
  function renderSwatches() {
    const presets = $('swatches');
    presets.textContent = '';
    (MATERIALS[currentMaterial()].swatches || []).forEach(hex => {
      const b = swatchButton(hex, `Use ${hex}`);
      b.addEventListener('click', () => applyColor(hex));
      presets.append(b);
    });
    const mine = $('my-colors');
    mine.querySelectorAll('.swatch').forEach(b => b.remove());
    myColors.forEach(hex => {
      const b = swatchButton(hex, `Use ${hex}. Alt-click or right-click to remove.`);
      b.addEventListener('click', e => { if (e.altKey) removeColor(hex); else applyColor(hex); });
      b.addEventListener('contextmenu', e => { e.preventDefault(); removeColor(hex); });
      mine.insertBefore(b, $('add-color'));
    });
  }
  function removeColor(hex) { myColors = myColors.filter(c => c !== hex); store.set('my-colors', myColors); renderSwatches(); }
  $('add-color').addEventListener('click', () => {
    const hex = $('color').value;
    myColors = [hex, ...myColors.filter(c => c !== hex)].slice(0, 12);
    store.set('my-colors', myColors);
    renderSwatches();
  });

  // Stroke ends.
  [['taper-start', 'taperStart'], ['taper-end', 'taperEnd']].forEach(([id, key]) => {
    document.querySelectorAll(`#${id} [data-end]`).forEach(b => b.addEventListener('click', () => {
      setStyle(key, b.dataset.end, { commitNow: true });
      syncControls();
    }));
  });

  // Draw modes.
  document.querySelectorAll('#modes [data-mode]').forEach(b => b.addEventListener('click', () => setMode(b.dataset.mode)));
  function setMode(mode) {
    if (selected) setStyle('mode', mode, { commitNow: true });
    else state.mode = mode;
    syncControls();
    renderLayers();
  }

  function pickMaterial(key) {
    if (selected && hasMaterial(selected)) {
      editSelected(s => { s.material = key; s.color = state.colors[key]; });
      commitEdit();
      syncControls();
      renderLayers();
      return;
    }
    if (selected) select(null);
    state.material = key;
    if (!hasMaterial(state)) state.mode = 'fuse';
    syncControls();
  }

  // Light.
  let lightFrame = 0;
  function relight() {
    if (lightFrame) return;
    lightFrame = requestAnimationFrame(() => {
      lightFrame = 0;
      engine.shade(0, 0, W - 1, H - 1); engine.flush(0, 0, W - 1, H - 1);
      updateShadow();
    });
  }
  [['angle', v => `${v}°`, v => { engine.light.angle = v; }],
   ['elev', v => `${v}°`, v => { engine.light.elevation = v; }],
   ['glow', v => `${v}%`, v => { engine.light.glow = v / 100; }]].forEach(([id, fmt, apply]) => {
    $(id).addEventListener('input', () => { apply(Number($(id).value)); showValue(id, fmt); relight(); });
    apply(Number($(id).value)); showValue(id, fmt);
  });

  // Symmetry (applies to new strokes).
  function toggle(id, key) {
    const b = $(id);
    b.addEventListener('click', () => { state[key] = !state[key]; b.setAttribute('aria-pressed', String(state[key])); drawGuides(); });
  }
  toggle('mirror-x', 'mirrorX');
  toggle('mirror-y', 'mirrorY');
  $('radial').addEventListener('input', () => {
    state.radial = Number($('radial').value);
    $('radial-out').textContent = state.radial === 1 ? 'Off' : `${state.radial}×`;
    drawGuides();
  });
  $('radial-out').textContent = 'Off';
  $('set-center').addEventListener('click', () => {
    state.pickingCenter = !state.pickingCenter;
    $('set-center').setAttribute('aria-pressed', String(state.pickingCenter));
    if (state.pickingCenter) notice('Click the canvas where the centre of symmetry should go.', 5000);
  });
  $('reset-center').addEventListener('click', () => { state.center = null; drawGuides(); });

  $('edit-done').addEventListener('click', () => select(null));

  // Background.
  $('backdrop-kind').addEventListener('change', e => { state.backdrop = e.target.value; syncArtControls(); applyBackdrop(); });
  $('bg-color').addEventListener('input', () => { state.bgColor = $('bg-color').value; applyBackdrop(); });
  function loadArtwork(file) {
    if (!file || !/^image\//.test(file.type)) { notice('That file is not an image. Use a PNG, JPG, WebP or GIF.'); return; }
    const img = new Image();
    img.onload = () => {
      state.image = img;
      state.art = { scale: 1, x: 0, y: 0, opacity: 1 };
      const sel = $('backdrop-kind');
      sel.querySelectorAll('[value=image],[value=fit],[value=framed],[value=sketch]').forEach(o => { o.disabled = false; });
      $('export-size').querySelector('[value=art]').disabled = false;
      if (!isArt(state.backdrop)) state.backdrop = 'fit';
      sel.value = state.backdrop;
      // An empty canvas takes the artwork's shape straight away.
      if (!engine.strokes.length) reshapeCanvas(img.width / img.height);
      else applyBackdrop();
      syncArtControls();
      URL.revokeObjectURL(img.src);
      notice(engine.strokes.length
        ? 'Artwork loaded. Use “Match canvas shape” to give the canvas its proportions.'
        : 'Artwork loaded. Draw on top, then export the drawing alone or on your artwork.', 5000);
    };
    img.onerror = () => notice("That image couldn't be opened. Try saving it as PNG or JPG.");
    img.src = URL.createObjectURL(file);
  }

  $('image-input').addEventListener('change', e => {
    loadArtwork(e.target.files && e.target.files[0]);
    e.target.value = '';
  });

  // Drop an image onto the canvas, or paste one.
  let dragDepth = 0;
  const hasFiles = e => [...(e.dataTransfer?.types || [])].includes('Files');
  stage.addEventListener('dragenter', e => { if (!hasFiles(e)) return; e.preventDefault(); dragDepth++; $('drop-zone').hidden = false; });
  stage.addEventListener('dragover', e => { if (hasFiles(e)) e.preventDefault(); });
  stage.addEventListener('dragleave', () => { dragDepth = Math.max(0, dragDepth - 1); if (!dragDepth) $('drop-zone').hidden = true; });
  stage.addEventListener('drop', e => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    dragDepth = 0; $('drop-zone').hidden = true;
    loadArtwork(e.dataTransfer.files[0]);
  });
  document.addEventListener('paste', e => {
    const item = [...(e.clipboardData?.items || [])].find(i => i.type.startsWith('image/'));
    if (item) { e.preventDefault(); loadArtwork(item.getAsFile()); }
  });

  function syncArtControls() {
    const show = !!state.image && isArt(state.backdrop);
    $('art-controls').hidden = !state.image;
    $('artScale').value = Math.round(state.art.scale * 100);
    $('artOpacity').value = Math.round(state.art.opacity * 100);
    $('artScale-out').textContent = `${$('artScale').value}%`;
    $('artOpacity-out').textContent = `${$('artOpacity').value}%`;
    ['artScale', 'artOpacity', 'move-art', 'center-art'].forEach(id => { $(id).disabled = !show; });
    if (!show && state.movingArt) setMovingArt(false);
    if (state.image) {
      const ratio = state.image.width / state.image.height, canvasRatio = W / H;
      const same = Math.abs(ratio - canvasRatio) / ratio < 0.01;
      $('match-art').disabled = same;
      $('art-info').textContent = `Your artwork: ${state.image.width} × ${state.image.height} px.` +
        (same ? ' The canvas has the same shape.' : '');
    }
  }

  $('artScale').addEventListener('input', () => { state.art.scale = Number($('artScale').value) / 100; syncArtControls(); scheduleBackdrop(); });
  $('artOpacity').addEventListener('input', () => { state.art.opacity = Number($('artOpacity').value) / 100; syncArtControls(); scheduleBackdrop(); });
  $('center-art').addEventListener('click', () => { state.art = { ...state.art, scale: 1, x: 0, y: 0 }; syncArtControls(); applyBackdrop(); });
  function setMovingArt(on) {
    state.movingArt = on;
    $('move-art').setAttribute('aria-pressed', String(on));
    strokeCanvas.classList.toggle('moving-art', on);
    if (on) { select(null); notice('Drag on the canvas to move your artwork. Click “Move artwork” again when done.', 5000); }
  }
  $('move-art').addEventListener('click', () => setMovingArt(!state.movingArt));
  $('match-art').addEventListener('click', () => {
    if (!state.image) return;
    reshapeCanvas(state.image.width / state.image.height);
    notice('The canvas now has the same proportions as your artwork.');
  });
  $('remove-art').addEventListener('click', () => {
    state.image = null;
    if (state.movingArt) setMovingArt(false);
    if (isArt(state.backdrop)) state.backdrop = 'plain';
    const sel = $('backdrop-kind');
    sel.querySelectorAll('[value=image],[value=fit],[value=framed],[value=sketch]').forEach(o => { o.disabled = true; });
    sel.value = state.backdrop;
    const size = $('export-size');
    size.querySelector('[value=art]').disabled = true;
    if (size.value === 'art') { size.value = '2'; state.exportSize = 2; }
    syncArtControls();
    applyBackdrop();
  });

  /*
   * Gives the canvas a new shape (width ÷ height). The drawing keeps its size on screen:
   * every stroke is scaled and centred to fit the new canvas, history included.
   */
  function reshapeCanvas(newAspect) {
    commitEdit();
    const r = stage.getBoundingClientRect();
    const boxW = Math.max(320, Math.floor(r.width - 32)), boxH = Math.max(240, Math.floor(r.height - 32));
    let w = boxW, h = w / newAspect;
    if (h > boxH) { h = boxH; w = h * newAspect; }
    let nW = Math.round(w * scale), nH = Math.round(h * scale);
    const cap = Math.sqrt(MAX_PIXELS / (nW * nH));
    if (cap < 1) { nW = Math.round(nW * cap); nH = Math.round(nH * cap); }
    if (nW === W && nH === H) { applyBackdrop(); return; }

    const k = Math.min(nW / W, nH / H);
    const ox = W / 2, oy = H / 2, nx = nW / 2, ny = nH / 2;
    const moveX = x => (x - ox) * k + nx, moveY = y => (y - oy) * k + ny;
    const all = new Set(engine.strokes);
    [...undoStack, ...redoStack].forEach(a => { if (a.stroke) all.add(a.stroke); (a.strokes || []).forEach(t => all.add(t)); });
    all.forEach(st => {
      st.points.forEach(p => { p.x = moveX(p.x); p.y = moveY(p.y); p.r *= k; });
      if (st.offset) st.offset = { x: st.offset.x * k, y: st.offset.y * k };
      if (st.center) st.center = { x: moveX(st.center.x), y: moveY(st.center.y) };
      if (st.baseSize) st.baseSize *= k;
    });
    [...undoStack, ...redoStack].forEach(a => {
      [a.before, a.after].forEach(v => { if (v && v.offset) v.offset = { x: v.offset.x * k, y: v.offset.y * k }; });
    });
    if (state.center) state.center = { x: moveX(state.center.x), y: moveY(state.center.y) };

    W = nW; H = nH; aspect = W / H;
    cssW = W / scale; cssH = H / scale;
    engine.resize(W, H);
    if (engine.dispImage) engine.setDisplacementImage(engine.dispImage);
    backdropCanvas.width = W; backdropCanvas.height = H;
    fitView();
    fitBoard();
    applyBackdrop();
    syncArtControls();
  }

  // Export settings.
  $('export-scope').addEventListener('change', e => { state.exportScope = e.target.value; });
  $('export-format').addEventListener('change', e => { state.exportFormat = e.target.value; });
  $('export-size').addEventListener('change', e => { state.exportSize = e.target.value === 'art' ? 'art' : Number(e.target.value); });

  /* ---------- saved brushes ---------- */

  let myBrushes = store.get('brushes', []);
  function renderBrushes() {
    const list = $('brush-list');
    list.textContent = '';
    $('brush-empty').hidden = myBrushes.length > 0;
    myBrushes.forEach((spec, i) => {
      const tile = document.createElement('div');
      tile.className = 'brush-tile';
      tile.setAttribute('role', 'button'); tile.tabIndex = 0;
      tile.innerHTML = `<img alt=""><span></span><button type="button" title="Remove this brush">×</button>`;
      tile.querySelector('img').src = renderPreview(spec);
      tile.querySelector('span').textContent = spec.name;
      tile.addEventListener('click', e => {
        if (e.target.closest('button')) { myBrushes.splice(i, 1); store.set('brushes', myBrushes); renderBrushes(); return; }
        loadBrush(spec);
      });
      tile.addEventListener('keydown', e => { if (e.key === 'Enter') loadBrush(spec); });
      list.append(tile);
    });
  }
  function loadBrush(spec) {
    if (selected) select(null);
    ['material', 'mode', 'size', 'relief', 'grain', 'convexity', 'chaos', 'rough', 'dents', 'disp', 'dispAmt', 'dispScale', 'taperStart', 'taperEnd', 'taperLen'].forEach(k => {
      if (spec[k] !== undefined) state[k] = spec[k];
    });
    if (spec.disp === 'image' && !engine.dispImage) state.disp = 'none';
    state.colors[state.material] = spec.color;
    syncControls();
    notice(`Brush “${spec.name}” ready.`);
  }
  $('save-brush').addEventListener('click', () => {
    const src = selected && hasMaterial(selected) ? { ...selected, size: Math.round((selected.baseSize * selected.scale) / scale) } : { ...state, color: state.colors[state.material] };
    const spec = {
      name: `${MATERIALS[src.material].label} ${myBrushes.filter(b => b.material === src.material).length + 1}`,
      material: src.material, color: src.color, mode: hasMaterial(src) ? src.mode : 'fuse', size: src.size,
      relief: src.relief, grain: src.grain, convexity: src.convexity, chaos: src.chaos, rough: src.rough, dents: src.dents,
      disp: src.disp, dispAmt: src.dispAmt, dispScale: src.dispScale,
      taperStart: src.taperStart, taperEnd: src.taperEnd, taperLen: src.taperLen
    };
    myBrushes.unshift(spec);
    myBrushes = myBrushes.slice(0, 24);
    store.set('brushes', myBrushes);
    renderBrushes();
    notice(`Saved “${spec.name}”.`);
  });

  /* ---------- layers ---------- */

  function layerName(stroke, index) {
    if (stroke.mode === 'erase') return `${index + 1}. Eraser`;
    if (stroke.mode === 'press') return `${index + 1}. Press`;
    return `${index + 1}. ${MATERIALS[stroke.material].label}${stroke.mode === 'plate' ? ' plate' : ''}`;
  }

  function select(stroke) {
    commitEdit();
    selected = stroke;
    strokeCanvas.classList.toggle('moving', !!stroke);
    syncControls();
    renderLayers();
  }

  function renderLayers() {
    const list = $('layers');
    list.textContent = '';
    const strokes = engine.strokes;
    $('layers-empty').hidden = strokes.length > 0;
    for (let i = strokes.length - 1; i >= 0; i--) {
      const s = strokes[i];
      const li = document.createElement('li');
      li.className = 'layer' + (s === selected ? ' selected' : '') + (s.hidden ? ' is-hidden' : '');
      const dot = !hasMaterial(s) ? 'transparent' : MATERIALS[s.material].paper ? state.bgColor : s.color;
      li.innerHTML =
        `<span class="layer-dot"></span><span class="layer-name"></span>` +
        `<button type="button" data-act="hide" title="${s.hidden ? 'Show' : 'Hide'}">${s.hidden ? '○' : '◉'}</button>` +
        `<button type="button" data-act="up" title="Move up" ${i === strokes.length - 1 ? 'disabled' : ''}>↑</button>` +
        `<button type="button" data-act="down" title="Move down" ${i === 0 ? 'disabled' : ''}>↓</button>` +
        `<button type="button" data-act="delete" title="Delete">×</button>`;
      li.querySelector('.layer-dot').style.background = dot;
      li.querySelector('.layer-name').textContent = layerName(s, i);
      li.addEventListener('click', e => layerAction(s, e.target.closest('button')?.dataset.act));
      list.append(li);
    }
  }

  function layerAction(s, act) {
    if (!act) { select(selected === s ? null : s); return; }
    commitEdit();
    const index = engine.strokes.indexOf(s);
    if (act === 'hide') {
      const before = pick(s); s.hidden = !s.hidden;
      commit({ type: 'restyle', stroke: s, before, after: pick(s) });
    } else if (act === 'up' || act === 'down') {
      const to = index + (act === 'up' ? 1 : -1);
      if (to < 0 || to >= engine.strokes.length) return;
      moveStroke(index, to);
      commit({ type: 'move', from: index, to });
    } else if (act === 'delete') {
      engine.strokes.splice(index, 1);
      if (selected === s) { selected = null; strokeCanvas.classList.remove('moving'); }
      commit({ type: 'delete', stroke: s, index });
    }
    engine.rebuild();
    syncControls();
    renderLayers();
  }

  function moveStroke(from, to) {
    const [s] = engine.strokes.splice(from, 1);
    engine.strokes.splice(to, 0, s);
  }

  /* ---------- history ---------- */

  function syncHistoryButtons() {
    $('undo').disabled = !undoStack.length;
    $('redo').disabled = !redoStack.length;
  }
  function commit(action) { undoStack.push(action); redoStack.length = 0; syncHistoryButtons(); renderLayers(); }

  function apply(action, forward) {
    const strokes = engine.strokes;
    switch (action.type) {
      case 'add':
        if (forward) strokes.push(action.stroke); else strokes.splice(strokes.indexOf(action.stroke), 1);
        break;
      case 'clear':
        engine.strokes = forward ? [] : action.strokes.slice();
        break;
      case 'restyle': {
        const v = forward ? action.after : action.before;
        Object.assign(action.stroke, v, { offset: { ...v.offset } });
        break;
      }
      case 'delete':
        if (forward) strokes.splice(action.index, 1); else strokes.splice(action.index, 0, action.stroke);
        break;
      case 'move':
        if (forward) moveStroke(action.from, action.to); else moveStroke(action.to, action.from);
        break;
    }
    if (selected && !engine.strokes.includes(selected)) { selected = null; strokeCanvas.classList.remove('moving'); }
    engine.rebuild();
    syncControls();
    renderLayers();
  }
  function undo() { commitEdit(); const a = undoStack.pop(); if (a) { apply(a, false); redoStack.push(a); syncHistoryButtons(); } }
  function redo() { commitEdit(); const a = redoStack.pop(); if (a) { apply(a, true); undoStack.push(a); syncHistoryButtons(); } }

  $('undo').addEventListener('click', undo);
  $('redo').addEventListener('click', redo);
  $('clear').addEventListener('click', () => {
    commitEdit();
    if (!engine.strokes.length) return;
    const strokes = engine.strokes.slice();
    engine.strokes = []; selected = null; strokeCanvas.classList.remove('moving');
    engine.rebuild();
    commit({ type: 'clear', strokes });
    syncControls();
  });

  /* ---------- zoom, pan and full screen ---------- */

  const view = { s: 1, tx: 0, ty: 0 };
  const applyView = () => { board.style.transform = `translate(${view.tx}px, ${view.ty}px) scale(${view.s})`; };
  function boardOrigin() {
    const r = stage.getBoundingClientRect();
    return { x: r.left + board.offsetLeft, y: r.top + board.offsetTop };
  }
  // Zoom so the content under (cx, cy) stays under it.
  function zoomTo(s, cx, cy, from = view) {
    s = Math.max(0.5, Math.min(8, s));
    const o = boardOrigin();
    const qx = (cx - o.x - from.tx) / from.s, qy = (cy - o.y - from.ty) / from.s;
    view.s = s; view.tx = cx - o.x - qx * s; view.ty = cy - o.y - qy * s;
    applyView();
  }
  function fitView() { view.s = 1; view.tx = 0; view.ty = 0; applyView(); }
  $('fit').addEventListener('click', fitView);

  stage.addEventListener('wheel', e => {
    e.preventDefault();
    if (e.ctrlKey || e.metaKey) {
      // Trackpad pinches send small deltas, mouse wheels large ones.
      const k = Math.abs(e.deltaY) > 40 ? 0.0025 : 0.01;
      zoomTo(view.s * Math.exp(-e.deltaY * k), e.clientX, e.clientY);
    } else { view.tx -= e.deltaX; view.ty -= e.deltaY; applyView(); }
  }, { passive: false });

  const fsButton = $('fullscreen');
  if (!document.fullscreenEnabled) fsButton.hidden = true;
  function toggleFullscreen() {
    const p = document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen();
    if (p && p.catch) p.catch(() => notice('Full screen is not available here.'));
  }
  fsButton.addEventListener('click', toggleFullscreen);
  document.addEventListener('fullscreenchange', () => { fsButton.textContent = document.fullscreenElement ? 'Exit full screen' : 'Full screen'; });

  // Two fingers zoom and pan; one finger or the pen draws. No mode to switch.
  const touches = new Map();
  let pinch = null;
  const midpoint = () => {
    const [a, b] = [...touches.values()];
    return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, d: Math.hypot(a.x - b.x, a.y - b.y) || 1 };
  };
  stage.addEventListener('pointerdown', e => {
    if (e.pointerType !== 'touch') return;
    touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (touches.size === 2) {
      if (active && active.type === 'touch') cancelActive();
      if (moving) endMove();
      pinch = { start: midpoint(), view: { ...view } };
    }
  }, true);
  stage.addEventListener('pointermove', e => {
    if (!touches.has(e.pointerId)) return;
    touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (!pinch || touches.size < 2) return;
    const m = midpoint(), st = pinch.start;
    zoomTo(pinch.view.s * (m.d / st.d), st.x, st.y, pinch.view);
    view.tx += m.x - st.x; view.ty += m.y - st.y;
    applyView();
  }, true);
  const liftTouch = e => { touches.delete(e.pointerId); if (touches.size < 2) pinch = null; };
  stage.addEventListener('pointerup', liftTouch, true);
  stage.addEventListener('pointercancel', liftTouch, true);

  /* ---------- drawing and moving ---------- */

  let active = null; // { id, stroke, x, y, t, speed, r, type, straight }
  let moving = null; // { id, start, offset } while dragging the selected layer
  let artDrag = null; // { id, start, x, y } while dragging the artwork
  let penSeen = false;
  let frame = 0;

  const toCanvas = e => {
    const r = strokeCanvas.getBoundingClientRect(); // includes zoom and pan
    return { x: ((e.clientX - r.left) * W) / r.width, y: ((e.clientY - r.top) * H) / r.height };
  };
  const schedule = () => { if (!frame) frame = requestAnimationFrame(() => { frame = 0; engine.present(); }); };

  function radiusFor(e, speed) {
    const base = (state.size * scale) / 2;
    const pressure = e.pointerType === 'pen' && e.pressure > 0 ? 0.35 + e.pressure * 0.9 : 1;
    const slow = 1 - Math.min(1, speed / (1.3 * scale)); // px per ms
    return { r: base * pressure * (0.8 + 0.5 * slow), slow };
  }

  function endMove() {
    moving = null;
    commitEdit();
  }

  strokeCanvas.addEventListener('pointerdown', e => {
    if (e.button !== 0 && e.pointerType === 'mouse') return;
    if (pinch) return;
    if (e.pointerType === 'pen') {
      penSeen = true;
      if (active && active.type === 'touch') cancelActive(); // the palm landed first
    } else if (e.pointerType === 'touch' && (penSeen || active || moving)) return;
    if (active || moving || artDrag) return;
    e.preventDefault();
    strokeCanvas.setPointerCapture(e.pointerId);
    const p = toCanvas(e);

    if (state.movingArt) {
      artDrag = { id: e.pointerId, start: p, x: state.art.x, y: state.art.y };
      return;
    }

    if (state.pickingCenter) {
      state.center = { x: p.x, y: p.y };
      state.pickingCenter = false;
      $('set-center').setAttribute('aria-pressed', 'false');
      drawGuides();
      return;
    }

    if (selected) {
      // With a layer selected, dragging moves it.
      moving = { id: e.pointerId, start: p, offset: { ...(selected.offset || { x: 0, y: 0 }) } };
      return;
    }

    const stroke = engine.beginStroke({
      material: state.material, color: state.colors[state.material], mode: state.mode,
      relief: state.relief, grain: state.grain, convexity: state.convexity, chaos: state.chaos, rough: state.rough, dents: state.dents,
      disp: state.disp, dispAmt: state.dispAmt, dispScale: state.dispScale,
      taperStart: state.taperStart, taperEnd: state.taperEnd, taperLen: state.taperLen,
      mirrorX: state.mirrorX, mirrorY: state.mirrorY, radial: state.radial, center: state.center
    });
    stroke.baseSize = state.size * scale;
    const { r, slow } = radiusFor(e, 0.6 * scale); // a moderate start avoids a knob
    active = { id: e.pointerId, stroke, x: p.x, y: p.y, t: e.timeStamp, speed: 0.6 * scale, r, type: e.pointerType, straight: false };
    engine.addPoint(stroke, { x: p.x, y: p.y, r, s: slow });
    schedule();
    $('hint').classList.add('gone');
  });

  strokeCanvas.addEventListener('pointermove', e => {
    if (artDrag && e.pointerId === artDrag.id) {
      const p = toCanvas(e);
      state.art.x = artDrag.x + (p.x - artDrag.start.x) / W;
      state.art.y = artDrag.y + (p.y - artDrag.start.y) / H;
      scheduleBackdrop();
      return;
    }
    if (moving && e.pointerId === moving.id) {
      const p = toCanvas(e);
      editSelected(s => { s.offset = { x: moving.offset.x + p.x - moving.start.x, y: moving.offset.y + p.y - moving.start.y }; });
      return;
    }
    if (!active || e.pointerId !== active.id) return;
    if (e.shiftKey) {
      // Straight line from where the stroke began.
      const p = toCanvas(e), p0 = active.stroke.points[0];
      active.stroke.points = [p0, { x: p.x, y: p.y, r: p0.r, s: p0.s }];
      active.straight = true;
      scheduleRebuild();
      return;
    }
    if (active.straight) return;
    const events = e.getCoalescedEvents ? e.getCoalescedEvents() : [];
    for (const ev of events.length ? events : [e]) {
      const p = toCanvas(ev);
      // Light smoothing removes jitter without lagging behind the hand.
      const x = active.x + (p.x - active.x) * 0.55, y = active.y + (p.y - active.y) * 0.55;
      const dist = Math.hypot(x - active.x, y - active.y);
      if (dist < 0.4 * scale) continue;
      const dt = Math.max(1, ev.timeStamp - active.t);
      active.speed += (dist / dt - active.speed) * 0.25;
      const { r, slow } = radiusFor(ev, active.speed);
      active.r += (r - active.r) * 0.3;
      engine.addPoint(active.stroke, { x, y, r: active.r, s: slow });
      active.x = x; active.y = y; active.t = ev.timeStamp;
    }
    schedule();
  });

  function finish(e) {
    if (artDrag && e.pointerId === artDrag.id) { artDrag = null; return; }
    if (moving && e.pointerId === moving.id) { endMove(); return; }
    if (!active || e.pointerId !== active.id) return;
    const stroke = active.stroke;
    stroke.done = true;
    // A shaped end needs the stroke's full length, so it is drawn again once finished.
    if (active.straight || stroke.taperEnd !== 'round') engine.rebuild();
    else { engine.finish(stroke); schedule(); }
    active = null;
    commit({ type: 'add', stroke });
  }
  function cancelActive() {
    if (!active) return;
    engine.strokes.splice(engine.strokes.indexOf(active.stroke), 1);
    active = null;
    engine.rebuild();
  }
  strokeCanvas.addEventListener('pointerup', finish);
  strokeCanvas.addEventListener('pointercancel', e => {
    if (moving && e.pointerId === moving.id) endMove();
    if (active && e.pointerId === active.id) cancelActive();
  });

  /* ---------- export ---------- */

  // On claude.ai the page can't start downloads itself, so files go through the
  // viewer's save dialog. Opened locally, an ordinary download link is used.
  const downloadsReady = window.claude && window.claude.use
    ? window.claude.use('downloads').catch(() => null)
    : Promise.resolve(null);

  async function download(canvas, name, format) {
    const blob = await new Promise(resolve => canvas.toBlob(resolve, format === 'jpg' ? 'image/jpeg' : 'image/png', 0.92));
    if (window.claude) {
      const downloads = await downloadsReady;
      if (!downloads) { notice("Saving files isn't available in this view."); return false; }
      try {
        await downloads.save({ filename: name, data: blob });
        return true;
      } catch (err) {
        if (err && err.code === 'declined') return false;
        if (err && err.code === 'rate_limited') notice('A save is already waiting for your answer.');
        else if (err && err.code === 'host_unavailable') notice('This app cannot save files. Open the page in a browser to export.');
        else notice("The image couldn't be saved. Try again.");
        return false;
      }
    }
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob); a.download = name;
    document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
    return true;
  }

  // Re-renders the given layers from scratch at k× resolution for a crisp export.
  function renderHiRes(k, strokes, withBackdrop) {
    const hw = Math.round(W * k), hh = Math.round(H * k);
    const c = document.createElement('canvas');
    const hi = new Engine(c, hw, hh, { unit: scale * k });
    hi.light = { ...engine.light };
    hi.transparentGlass = !withBackdrop;
    if (engine.dispImage) hi.setDisplacementImage(engine.dispImage);
    const bc = document.createElement('canvas');
    bc.width = hw; bc.height = hh;
    const bctx = bc.getContext('2d', { willReadFrequently: true });
    const kind = state.backdrop === 'sketch' ? 'plain' : state.backdrop; // the sketch is only a tracing aid
    paintBackdrop(bctx, hw, hh, kind, scale * k, state.image, state.bgColor);
    hi.setBackdrop(hexToRgb(state.bgColor), backdropPixels(bctx, hw, hh));
    hi.strokes = strokes.map(s => ({
      ...s,
      offset: { x: (s.offset?.x || 0) * k, y: (s.offset?.y || 0) * k },
      center: s.center ? { x: s.center.x * k, y: s.center.y * k } : null,
      points: s.points.map(p => ({ x: p.x * k, y: p.y * k, r: p.r * k, s: p.s }))
    }));
    hi.rebuild();
    return { hi, strokes: c, backdrop: bc };
  }

  async function exportImage(button) {
    commitEdit();
    const scope = state.exportScope, format = state.exportFormat;
    if (scope === 'selected' && !selected) { notice('Select a layer in the Layers list first.'); return; }
    const strokes = scope === 'selected' ? [{ ...selected, hidden: false }] : engine.strokes;
    if (scope !== 'all' && !engine.contentBounds()) { notice('Draw something first.'); return; }
    const label = button.textContent;
    button.disabled = true; button.textContent = 'Rendering…';
    await new Promise(r => setTimeout(r, 30)); // let the label paint
    try {
      // "Artwork's full resolution": scale so the artwork is drawn at 1:1 pixels.
      const wanted = state.exportSize === 'art' && state.image && isArt(state.backdrop)
        ? 1 / (artBaseScale(state.backdrop, W, H, state.image) * state.art.scale)
        : Number(state.exportSize) || 2;
      const k = Math.max(1, Math.min(wanted, Math.sqrt(7e6 / (W * H))));
      const withBackdrop = scope === 'all';
      const { hi, strokes: strokeLayer, backdrop } = renderHiRes(k, strokes, withBackdrop);
      const s = shadowParams(scale * k);
      let sx = 0, sy = 0, w = hi.W, h = hi.H_;
      if (!withBackdrop) {
        const b = hi.contentBounds();
        if (!b) { notice('That layer is empty or hidden.'); return; }
        // Crop to the drawing, leaving room for the shadow.
        const pad = Math.ceil(s.blur * 2 + Math.max(Math.abs(s.dx), Math.abs(s.dy)));
        sx = Math.max(0, b.x - pad); sy = Math.max(0, b.y - pad);
        w = Math.min(hi.W, b.x + b.w + pad) - sx; h = Math.min(hi.H_, b.y + b.h + pad) - sy;
      }
      const out = document.createElement('canvas');
      out.width = w; out.height = h;
      const ctx = out.getContext('2d');
      if (withBackdrop) ctx.drawImage(backdrop, sx, sy, w, h, 0, 0, w, h);
      else if (format === 'jpg') { ctx.fillStyle = state.bgColor; ctx.fillRect(0, 0, w, h); } // JPG has no transparency
      ctx.filter = `drop-shadow(${s.dx}px ${s.dy}px ${s.blur}px rgba(20,16,10,.32))`;
      ctx.drawImage(strokeLayer, sx, sy, w, h, 0, 0, w, h);
      const base = scope === 'all' ? 'glass-brush-composition' : scope === 'selected' ? 'glass-brush-layer' : 'glass-brush';
      const saved = await download(out, `${base}.${format}`, format);
      if (saved) notice(k < wanted - 0.05
        ? `Exported ${w} × ${h} px (${k.toFixed(1)}×, the largest that fits in memory).`
        : `Exported ${w} × ${h} px.`);
    } finally {
      button.disabled = false; button.textContent = label;
    }
  }
  $('export').addEventListener('click', e => exportImage(e.currentTarget));

  /* ---------- keyboard ---------- */

  function randomBrush() {
    if (selected) select(null);
    const keys = Object.keys(MATERIALS);
    const key = keys[Math.floor(Math.random() * keys.length)];
    const sw = MATERIALS[key].swatches;
    state.material = key;
    if (sw) state.colors[key] = sw[Math.floor(Math.random() * sw.length)];
    if (!hasMaterial(state)) state.mode = 'fuse';
    syncControls();
    notice(`Random brush: ${MATERIALS[key].label}`, 2000);
  }

  let modeBeforeErase = 'fuse';
  document.addEventListener('keydown', e => {
    if (e.target.closest('input, select, textarea')) return;
    const mod = e.metaKey || e.ctrlKey;
    const key = e.key.toLowerCase();
    if (mod && key === 'z') { e.preventDefault(); e.shiftKey ? redo() : undo(); }
    else if (mod && key === 'y') { e.preventDefault(); redo(); }
    else if (mod) return;
    else if (key === 'e') {
      if (state.mode === 'erase') setMode(modeBeforeErase);
      else { modeBeforeErase = state.mode; select(null); setMode('erase'); }
    }
    else if (key === 'x') $('mirror-x').click();
    else if (key === 'y') $('mirror-y').click();
    else if (key === 'f') toggleFullscreen();
    else if (e.key === ' ') { e.preventDefault(); randomBrush(); }
    else if (e.key === 'Escape') select(null);
    else if (e.key === '0') fitView();
    else if (e.key === '+' || e.key === '=' || e.key === '-') {
      const r = stage.getBoundingClientRect();
      zoomTo(view.s * (e.key === '-' ? 0.8 : 1.25), r.left + r.width / 2, r.top + r.height / 2);
    } else if (e.key === '[' || e.key === ']') {
      $('size').value = Number($('size').value) + (e.key === ']' ? 2 : -2);
      $('size').dispatchEvent(new Event('input'));
      commitEdit();
    }
  });

  /* ---------- start ---------- */

  $('backdrop-kind').value = state.backdrop;
  syncControls();
  applyBackdrop();
  fitBoard();
  syncHistoryButtons();
  renderLayers();
  renderBrushes();
  syncArtControls();
  addEventListener('resize', fitBoard);
  window.glassBrush = { engine, state, view }; // handy for debugging in the console
})();
