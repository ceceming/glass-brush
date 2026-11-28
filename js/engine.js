/*
 * Glass Brush rendering engine.
 *
 * Every stroke is stored as data: its points { x, y, r, s } (position, radius,
 * slowness 0..1) and its style. Strokes are rasterised into per-pixel buffers:
 *
 *   H  height of the surface (in pixels)
 *   C  coverage 0..1 (anti-aliased silhouette)
 *   O  owner: index of the stroke on top, which decides the material
 *   T  distance from the owner's path, 0 at the centre line, 1 at its edge
 *
 * Draw modes decide how a stroke meets what is already there:
 *   fuse   max-merge: overlapping strokes melt into one mass
 *   stack  rests on top of the layers below (snapshot buffer B)
 *   plate  a flat, opaque slab resting on top
 *   press  pushes a dent into what is already drawn
 *   erase  cuts through everything
 *
 * The shader derives a normal from the height gradient (plus grain and an
 * optional displacement pattern), traces a short ray toward the light for cast
 * shadows, and lights each pixel by its material.
 *
 * Because strokes are data, the picture can be rebuilt at any time: relight,
 * restyle, move, hide, reorder, undo — everything re-renders identically.
 */
(function (global) {
  'use strict';

  const MATERIALS = {
    glass:   { label: 'Glass',        shade: 'glass',   profile: 'round', color: '#bfe3ee', swatches: ['#bfe3ee', '#cdeccf', '#f4cfe0', '#f3e3a6', '#c7c4e8'] },
    metal:   { label: 'Chrome',       shade: 'metal',   profile: 'round', color: '#c9ccd2', swatches: ['#c9ccd2', '#9aa3ad', '#d6c7b8', '#b8c6d6', '#7d8590'] },
    gold:    { label: 'Gold',         shade: 'metal',   profile: 'round', color: '#e0b060', swatches: ['#e0b060', '#d89a5b', '#c9a86a', '#e8c98f', '#b58a4a'] },
    iron:    { label: 'Black Iron',   shade: 'metal',   profile: 'round', color: '#4a4c52', swatches: ['#4a4c52', '#2e3034', '#5a4a3e', '#3e4a52', '#6b6e74'] },
    carved:  { label: 'Carved Steel', shade: 'metal',   profile: 'ridge', color: '#b9bec6', swatches: ['#b9bec6', '#c9a86a', '#8f969e', '#c28e7a', '#9fb2a6'] },
    ribbed:  { label: 'Ribbed Metal', shade: 'metal',   profile: 'ribbed', color: '#c7b9a0', ribs: 5, swatches: ['#c7b9a0', '#b9bec6', '#d0a76d', '#9aa9b9', '#7e7f86'] },
    ceramic: { label: 'Glaze',        shade: 'phong',   profile: 'round', color: '#2c5f93', kd: 0.8, ks: 1.1, shin: 160, rim: 0.35, swatches: ['#2c5f93', '#1f7a6a', '#b23a48', '#e2b33c', '#f1ece2'] },
    clay:    { label: 'Clay',         shade: 'phong',   profile: 'round', color: '#d0704f', kd: 0.95, ks: 0.07, shin: 10, grain: 0.7, wrap: 0.35, swatches: ['#d0704f', '#6d8f5e', '#e3b04b', '#5b7bb2', '#d98ca5'] },
    chips:   { label: 'Chip Plastic', shade: 'chips',   profile: 'round', color: '#e8e2d6', kd: 0.9, ks: 0.35, shin: 28, wrap: 0.2, swatches: ['#e8e2d6', '#2f3a4a', '#e9c7c0', '#cfe0d6', '#3c3c3c'] },
    stone:   { label: 'Stone',        shade: 'phong',   profile: 'flat',  color: '#a29d93', kd: 1, ks: 0.03, shin: 6, grain: 2.6, speckle: 0.35, swatches: ['#a29d93', '#7f7a72', '#b9ad98', '#8e958f', '#c7c1b5'] },
    foam:    { label: 'Foam',         shade: 'phong',   profile: 'soft',  color: '#f3f1ec', kd: 0.85, ks: 0.7, shin: 60, rim: 0.25, wrap: 0.3, stamp: 'foam', swatches: ['#f3f1ec', '#f5d6c6', '#d7ecf2', '#efe7a8', '#e1d4f2'] },
    porous:  { label: 'Porous',       shade: 'phong',   profile: 'round', color: '#6f8a55', kd: 0.95, ks: 0.15, shin: 20, grain: 0.5, stamp: 'porous', swatches: ['#6f8a55', '#8c6b4f', '#4f6f8a', '#9a9a8a', '#b5794a'] },
    pearls:  { label: 'Pearls',       shade: 'pearl',   profile: 'round', color: '#efe6dc', stamp: 'beads', swatches: ['#efe6dc', '#e9d3d6', '#d9e3ea', '#2b2b30', '#e8d8b0'] },
    thorns:  { label: 'Thorn Vine',   shade: 'phong',   profile: 'round', color: '#3f5f3c', kd: 0.85, ks: 0.45, shin: 45, stamp: 'thorns', swatches: ['#3f5f3c', '#5a3b2e', '#2b2f36', '#7a2f3a', '#6f6a3a'] },
    leaves:  { label: 'Leafy Vine',   shade: 'phong',   profile: 'round', color: '#8a9a4b', kd: 0.9, ks: 0.35, shin: 30, wrap: 0.25, stamp: 'leaves', swatches: ['#8a9a4b', '#4f7a45', '#b0893a', '#7a8f8a', '#a0522d'] },
    sand:    { label: 'Sand',         shade: 'phong',   profile: 'round', color: '#d9bb8c', kd: 0.95, ks: 0.05, shin: 8, grain: 0.3, stamp: 'sand', swatches: ['#d9bb8c', '#c98f6a', '#e5dccb', '#9a8f7f', '#d4c07a'] },
    stipple: { label: 'Stipple',      shade: 'stipple', profile: 'round', color: '#1d1d22', kd: 1, ks: 0.15, shin: 20, swatches: ['#1d1d22', '#2a3f8f', '#8f2a2a', '#2a6f4f', '#5b4a8a'] },
    emboss:  { label: 'Paper Emboss', shade: 'phong',   profile: 'soft',  color: null, kd: 0.95, ks: 0.05, shin: 8, grain: 0.1, paper: true }
  };

  const DISPLACEMENTS = {
    none: 'None', waves: 'Waves', ripples: 'Ripples', cells: 'Cells', knurl: 'Knurl', weave: 'Weave', noise: 'Noise', image: 'Your image'
  };

  // [distance in radii, weight] of the sample rings used to drape a stroke over lower layers.
  const LIFT_RINGS = [[0.5, 1], [0.85, 1], [1.3, 0.7], [1.75, 0.38], [2.2, 0.12]];
  const CHIP_COLORS = [[233, 79, 55], [246, 196, 69], [63, 136, 197], [68, 187, 164], [245, 245, 240], [40, 40, 46]];

  const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
  const smooth = (a, b, v) => { const t = clamp((v - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };

  function hexToRgb(hex) {
    const n = parseInt(hex.slice(1), 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  }

  // Small, fast, seedable PRNG so random brushes rebuild identically.
  function mulberry32(seed) {
    return function () {
      seed |= 0; seed = (seed + 0x6d2b79f5) | 0;
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function hash2(x, y) {
    let h = Math.imul(x, 374761393) + Math.imul(y, 668265263);
    h = Math.imul(h ^ (h >>> 13), 1274126177);
    return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
  }

  function valueNoise(x, y) {
    const xi = Math.floor(x), yi = Math.floor(y), xf = x - xi, yf = y - yi;
    const u = xf * xf * (3 - 2 * xf), v = yf * yf * (3 - 2 * yf);
    const a = hash2(xi, yi), b = hash2(xi + 1, yi), c = hash2(xi, yi + 1), d = hash2(xi + 1, yi + 1);
    return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
  }

  const mul2 = (m, n) => [m[0] * n[0] + m[1] * n[2], m[0] * n[1] + m[1] * n[3], m[2] * n[0] + m[3] * n[2], m[2] * n[1] + m[3] * n[3]];

  class Engine {
    constructor(canvas, width, height, options = {}) {
      this.canvas = canvas;
      this.ctx = canvas.getContext('2d');
      this.unit = options.unit || 1; // pixel density: grain, shadows and refraction scale with it
      this.strokes = [];
      this.light = { angle: 135, elevation: 45, glow: 0.2 };
      this.backdrop = { color: [238, 234, 226], pixels: null };
      this.transparentGlass = false; // true when exporting strokes without a backdrop
      this.dispImage = null;         // { width, height, data } luminance source for the 'image' pattern
      this.resize(width, height);
    }

    resize(width, height) {
      this.W = width; this.H_ = height;
      this.canvas.width = width; this.canvas.height = height;
      const n = width * height;
      this.H = new Float32Array(n);
      this.B = new Float32Array(n);
      this.C = new Float32Array(n);
      this.T = new Float32Array(n);
      this.O = new Int16Array(n).fill(-1);
      this.image = this.ctx.createImageData(width, height);
      // Two noise layers: coarse (lumps) and fine (grain), built once.
      this.N = new Float32Array(n);
      this.F = new Float32Array(n);
      const s = 1 / (7 * this.unit);
      for (let y = 0, i = 0; y < height; y++) {
        for (let x = 0; x < width; x++, i++) {
          this.N[i] = valueNoise(x * s, y * s) * 0.65 + valueNoise(x * s * 2.3, y * s * 2.3) * 0.35 - 0.5;
          this.F[i] = hash2(x, y) - 0.5;
        }
      }
      this.dispCache = new Map();
      this.dirty = null;
    }

    setBackdrop(color, pixels) {
      this.backdrop.color = color;
      this.backdrop.pixels = pixels; // Uint8ClampedArray of the backdrop at engine size, or null
    }

    setDisplacementImage(img) {
      this.dispImage = img;
      for (const key of [...this.dispCache.keys()]) if (key.startsWith('image:')) this.dispCache.delete(key);
    }

    lightVector() {
      const a = (this.light.angle * Math.PI) / 180, e = (this.light.elevation * Math.PI) / 180;
      return [Math.cos(a) * Math.cos(e), -Math.sin(a) * Math.cos(e), Math.sin(e)];
    }

    /* ---------- displacement patterns ---------- */

    // A full-canvas map of the pattern, values 0..1, built once per pattern and scale.
    dispMap(pattern, period) {
      const key = `${pattern}:${period.toFixed(2)}`;
      let map = this.dispCache.get(key);
      if (map) return map;
      const W = this.W, Hh = this.H_, n = W * Hh;
      map = new Float32Array(n);
      const p = Math.max(2, period), TAU = Math.PI * 2;
      const cx = W / 2, cy = Hh / 2;
      const img = this.dispImage;
      for (let y = 0, i = 0; y < Hh; y++) {
        for (let x = 0; x < W; x++, i++) {
          let v = 0.5;
          switch (pattern) {
            case 'waves': v = 0.5 + 0.5 * Math.sin(((x + y * 0.6) / p) * TAU); break;
            case 'ripples': v = 0.5 + 0.5 * Math.sin((Math.hypot(x - cx, y - cy) / p) * TAU); break;
            case 'knurl': {
              const a = ((x + y) / p) * Math.PI, b = ((x - y) / p) * Math.PI;
              v = Math.min(Math.abs(Math.sin(a)), Math.abs(Math.sin(b))) ** 0.6; break;
            }
            case 'weave': {
              const gx = x / p, gy = y / p, ix = Math.floor(gx), iy = Math.floor(gy);
              const fx = gx - ix, fy = gy - iy;
              v = (ix + iy) & 1 ? Math.sin(fy * Math.PI) * (0.6 + 0.4 * Math.sin(fx * Math.PI)) : Math.sin(fx * Math.PI) * (0.6 + 0.4 * Math.sin(fy * Math.PI));
              break;
            }
            case 'cells': {
              // Worley cells: raised pebbles with grooves between them.
              const gx = x / p, gy = y / p, ix = Math.floor(gx), iy = Math.floor(gy);
              let d1 = 9, d2 = 9;
              for (let oy = -1; oy <= 1; oy++) for (let ox = -1; ox <= 1; ox++) {
                const qx = ix + ox, qy = iy + oy;
                const dx = qx + hash2(qx, qy) - gx, dy = qy + hash2(qy + 31, qx - 17) - gy;
                const d = dx * dx + dy * dy;
                if (d < d1) { d2 = d1; d1 = d; } else if (d < d2) d2 = d;
              }
              v = smooth(0, 0.35, Math.sqrt(d2) - Math.sqrt(d1)); break;
            }
            case 'dents': {
              // Hammered metal: shallow round bowls packed edge to edge.
              const gx = x / p, gy = y / p, ix = Math.floor(gx), iy = Math.floor(gy);
              let d1 = 9;
              for (let oy = -1; oy <= 1; oy++) for (let ox = -1; ox <= 1; ox++) {
                const qx = ix + ox, qy = iy + oy;
                const dx = qx + hash2(qx + 7, qy) - gx, dy = qy + hash2(qy, qx + 13) - gy;
                const d = dx * dx + dy * dy;
                if (d < d1) d1 = d;
              }
              v = Math.min(1, Math.sqrt(d1) * 1.5); break;
            }
            case 'noise': {
              const s = 1 / p;
              v = valueNoise(x * s, y * s) * 0.6 + valueNoise(x * s * 2.1 + 9, y * s * 2.1) * 0.3 + valueNoise(x * s * 4.3, y * s * 4.3 + 4) * 0.1;
              break;
            }
            case 'image': {
              if (!img) break;
              // Tile the picture so one copy is about four periods wide.
              const tw = p * 4, th = (tw * img.height) / img.width;
              const ix = Math.min(img.width - 1, Math.floor(((x % tw) / tw) * img.width));
              const iy = Math.min(img.height - 1, Math.floor(((y % th) / th) * img.height));
              const q = (iy * img.width + ix) * 4;
              v = (img.data[q] * 0.3 + img.data[q + 1] * 0.59 + img.data[q + 2] * 0.11) / 255;
              break;
            }
          }
          map[i] = v;
        }
      }
      if (this.dispCache.size > 5) this.dispCache.delete(this.dispCache.keys().next().value);
      this.dispCache.set(key, map);
      return map;
    }

    /* ---------- stroke lifecycle ---------- */

    beginStroke(style) {
      const stroke = {
        material: style.material,
        color: style.color,
        mode: style.mode || 'fuse',
        relief: style.relief ?? 1,
        grain: style.grain ?? 1,
        convexity: style.convexity ?? 1,
        chaos: style.chaos ?? 0,
        rough: style.rough ?? 0,
        disp: style.disp || 'none',
        dispAmt: style.dispAmt ?? 0.5,
        dispScale: style.dispScale ?? 14,
        dents: style.dents ?? 0,
        taperStart: style.taperStart || 'round',
        taperEnd: style.taperEnd || 'round',
        taperLen: style.taperLen ?? 0.5,
        center: style.center ? { ...style.center } : null,
        mirrorX: !!style.mirrorX,
        mirrorY: !!style.mirrorY,
        radial: style.radial || 1,
        hidden: false,
        scale: 1,
        offset: { x: 0, y: 0 },
        seed: (Math.random() * 2 ** 31) | 0,
        points: []
      };
      this.strokes.push(stroke);
      this.prepare(stroke, this.strokes.length - 1);
      return stroke;
    }

    addPoint(stroke, point) {
      stroke.points.push(point);
      this.walk(stroke, stroke.points.length - 1);
    }

    prepare(stroke, index) {
      const mat = MATERIALS[stroke.material] || MATERIALS.clay;
      stroke._index = index;
      stroke._mat = mat;
      stroke._rgb = mat.paper ? this.backdrop.color : hexToRgb(stroke.color || mat.color || '#888888');
      stroke._rng = mulberry32(stroke.seed);
      stroke._acc = 0;
      stroke._side = 1;
      stroke._walked = 0;
      stroke._next = {};
      stroke._cavities = [];
      stroke._liftS = [];
      stroke._last = null;
      stroke._xf = this.symmetry(stroke);
      // Path length, so the end of a finished stroke can taper or swell.
      stroke._total = 0;
      if (stroke.done) for (let i = 1; i < stroke.points.length; i++) {
        stroke._total += Math.hypot(stroke.points[i].x - stroke.points[i - 1].x, stroke.points[i].y - stroke.points[i - 1].y);
      }
      this._rough = stroke.rough || 0;
      this._conv = stroke.convexity || 1;
      this._ribs = mat.ribs || 5;
      // Snapshot of the surface below, for modes that rest on it or press into it.
      const m = stroke.mode;
      if ((m === 'stack' || m === 'plate') && !mat.paper || m === 'press') { this.B.set(this.H); this._lift = this.B; }
      else this._lift = null;
    }

    rebuild() {
      this.H.fill(0); this.C.fill(0); this.O.fill(-1); this.T.fill(1);
      this.strokes.forEach((stroke, index) => {
        this.prepare(stroke, index);
        if (stroke.hidden) return;
        for (let i = 0; i < stroke.points.length; i++) this.walk(stroke, i);
        if (stroke.done) this.finish(stroke);
      });
      this.dirty = null;
      this.shade(0, 0, this.W - 1, this.H_ - 1);
      this.flush(0, 0, this.W - 1, this.H_ - 1);
    }

    /* ---------- symmetry ---------- */

    // The set of 2×2 transforms (about the canvas centre) that copy a stroke:
    // rotations around the centre, optionally combined with left–right and top–bottom mirrors.
    symmetry(stroke) {
      const n = clamp(Math.round(stroke.radial || 1), 1, 32);
      let ms = [];
      for (let k = 0; k < n; k++) {
        const a = (k * 2 * Math.PI) / n, c = Math.cos(a), s = Math.sin(a);
        ms.push([c, -s, s, c]);
      }
      if (stroke.mirrorX) ms = ms.concat(ms.map(m => mul2(m, [-1, 0, 0, 1])));
      if (stroke.mirrorY) ms = ms.concat(ms.map(m => mul2(m, [1, 0, 0, -1])));
      const seen = new Set();
      return ms.filter(m => {
        const key = m.map(v => Math.round(v * 1e5)).join();
        if (seen.has(key)) return false;
        seen.add(key); return true;
      });
    }

    // Calls fn for every symmetric copy of a point. (dx, dy) is a direction that is transformed too;
    // `flip` is -1 for mirrored copies so curled shapes curl the other way.
    mirrored(stroke, x, y, dx, dy, fn) {
      const off = stroke.offset;
      if (off) { x += off.x; y += off.y; }
      const cx = stroke.center ? stroke.center.x : this.W / 2, cy = stroke.center ? stroke.center.y : this.H_ / 2;
      const X = x - cx, Y = y - cy;
      const xf = stroke._xf;
      for (let c = 0; c < xf.length; c++) {
        const m = xf[c];
        fn(cx + m[0] * X + m[1] * Y, cy + m[2] * X + m[3] * Y, m[0] * dx + m[1] * dy, m[2] * dx + m[3] * dy, c, m[0] * m[3] - m[1] * m[2]);
      }
    }

    /* ---------- path ---------- */

    mark(x0, y0, x1, y1) {
      const d = this.dirty;
      if (!d) this.dirty = [x0, y0, x1, y1];
      else { d[0] = Math.min(d[0], x0); d[1] = Math.min(d[1], y0); d[2] = Math.max(d[2], x1); d[3] = Math.max(d[3], y1); }
    }

    /*
     * Pointer samples are joined with quadratic curves through their midpoints
     * (each sample is the control point), so fast strokes don't show creases.
     * Only past samples are needed, so this works live.
     */
    walk(stroke, i) {
      const pts = stroke.points, p = pts[i];
      if (i === 0) {
        stroke._acc = 0;
        this.stampAt(stroke, this.kindOf(stroke), p.x, p.y, p.r * stroke.scale, p.s, 1, 0, 0);
        stroke._last = { x: p.x, y: p.y, r: p.r, s: p.s };
        return;
      }
      const prev = pts[i - 1];
      const mid = { x: (prev.x + p.x) / 2, y: (prev.y + p.y) / 2, r: (prev.r + p.r) / 2, s: (prev.s + p.s) / 2 };
      if (i === 1) this.line(stroke, stroke._last, mid);
      else this.curve(stroke, stroke._last, prev, mid);
      stroke._last = mid;
    }

    // Draws the last half-segment and settles delayed features once the stroke ends.
    finish(stroke) {
      const pts = stroke.points;
      if (pts.length > 1 && stroke._last) this.line(stroke, stroke._last, pts[pts.length - 1]);
      this.carveDue(stroke, Infinity);
    }

    kindOf(stroke) {
      if (stroke.mode === 'erase') return 'erase';
      if (stroke.mode === 'press') return 'press';
      return stroke._mat.stamp || 'tube';
    }

    curve(stroke, a, c, b) {
      const approx = Math.hypot(c.x - a.x, c.y - a.y) + Math.hypot(b.x - c.x, b.y - c.y);
      const n = Math.max(1, Math.ceil(approx / 3));
      let prev = a;
      for (let j = 1; j <= n; j++) {
        const t = j / n, u = 1 - t;
        const q = k => u * u * a[k] + 2 * u * t * c[k] + t * t * b[k];
        const pt = { x: q('x'), y: q('y'), r: q('r'), s: q('s') };
        this.line(stroke, prev, pt);
        prev = pt;
      }
    }

    // Stamps at an even spacing along a straight piece, carrying leftover distance over.
    line(stroke, p0, p1) {
      const k = stroke.scale, kind = this.kindOf(stroke);
      const dx = p1.x - p0.x, dy = p1.y - p0.y;
      const len = Math.hypot(dx, dy);
      if (len === 0) return;
      const tx = dx / len, ty = dy / len;
      const rMid = ((p0.r + p1.r) / 2) * k;
      const step = kind === 'sand' ? Math.max(1, rMid * 0.3) : Math.max(0.35, Math.min(1.2, rMid * 0.07));
      let d = step - stroke._acc;
      while (d <= len) {
        const t = d / len;
        stroke._walked += step;
        this.stampAt(stroke, kind, p0.x + dx * t, p0.y + dy * t, (p0.r + (p1.r - p0.r) * t) * k, p0.s + (p1.s - p0.s) * t, tx, ty, step);
        d += step;
      }
      stroke._acc = len - (d - step);
    }

    // True once every `gap` of travelled distance for the named feature (always true at the start).
    due(stroke, key, gap) {
      const next = stroke._next[key];
      if (next !== undefined && stroke._walked < next) return false;
      stroke._next[key] = stroke._walked + gap;
      return true;
    }

    /* ---------- brushes ---------- */

    stampAt(stroke, kind, x, y, r, slow, tx, ty, step) {
      const relief = stroke.relief, owner = stroke._index, rng = stroke._rng;
      const profile = stroke.mode === 'plate' ? 'plate' : stroke._mat.profile;

      // Stroke ends: sharp ends taper to a point, bulb ends swell into a knob.
      const L = Math.max(1, (stroke.taperLen ?? 0.5) * 8 * r);
      const endShape = (shape, d) => {
        if (shape === 'sharp') return Math.pow(clamp(d / L, 0.04, 1), 0.6);
        if (shape === 'bulb') return 1 + 0.55 * Math.max(0, 1 - d / (L * 0.45 + r * 0.6)) ** 2;
        return 1;
      };
      if (kind !== 'erase') {
        r *= endShape(stroke.taperStart, stroke._walked);
        if (stroke._total) r *= endShape(stroke.taperEnd, Math.max(0, stroke._total - stroke._walked));
      }

      // Chaos: the line wanders sideways and swells, from smooth noise along its length.
      if (stroke.chaos) {
        const w = stroke._walked, s = (stroke.seed % 997) + 0.5, c = stroke.chaos;
        const j = (valueNoise(w / (r * 2.2 + 1) + s, s * 0.37) - 0.5) * c * r * 1.6;
        x += -ty * j; y += tx * j;
        r *= 1 + (valueNoise(w / (r * 3 + 1) + s * 1.7, s) - 0.5) * c * 1.1;
      }

      // Resting height on the layers below, smoothed along the path so the stroke
      // climbs over what it crosses without ripples.
      const lifts = stroke._liftS;
      if (this._lift && kind !== 'erase' && kind !== 'press') {
        const k = step ? 1 - Math.exp(-step / (0.45 * r)) : 1;
        this.mirrored(stroke, x, y, 0, 0, (mx, my, _dx, _dy, c) => {
          const target = this.liftAt(mx, my, r);
          lifts[c] = lifts[c] === undefined ? target : lifts[c] + (target - lifts[c]) * k;
        });
      }
      const liftFor = c => (this._lift ? lifts[c] || 0 : 0);
      const disc = (px, py, pr, pRelief, pProfile) =>
        this.mirrored(stroke, px, py, 0, 0, (mx, my, _dx, _dy, c) => this.disc(mx, my, pr, pRelief, owner, pProfile, liftFor(c)));

      switch (kind) {
        case 'erase':
          this.mirrored(stroke, x, y, 0, 0, (mx, my) => this.erase(mx, my, r));
          return;

        case 'press':
          this.mirrored(stroke, x, y, 0, 0, (mx, my) => this.press(mx, my, r, r * relief * 0.7));
          return;

        case 'tube':
          disc(x, y, r, relief, profile);
          return;

        case 'beads':
          if (this.due(stroke, 'bead', r * 2.05)) disc(x, y, r * (0.92 + rng() * 0.16), relief, 'round');
          return;

        case 'sand': {
          // Slow strokes clump grains tightly; fast strokes scatter them.
          const count = Math.ceil(2 + r * 0.6 * (0.4 + slow));
          const spread = r * (1.4 - slow * 0.7);
          for (let g = 0; g < count; g++) {
            const a = rng() * Math.PI * 2, d = Math.sqrt(rng()) * spread;
            disc(x + Math.cos(a) * d, y + Math.sin(a) * d, this.unit * (0.8 + rng() * 1.4), relief, 'round');
          }
          if (slow > 0.5) disc(x, y, r * 0.7 * slow, relief * 0.5, 'soft');
          return;
        }

        case 'foam': {
          // Fast: a smooth low stripe. Slow: the line swells and boils up into bubbles.
          disc(x, y, r * (0.55 + 0.25 * slow), relief * 0.6, 'soft');
          if (slow > 0.3 && this.due(stroke, 'bubble', r * (0.7 - slow * 0.35))) {
            const count = 1 + Math.round(slow * 3);
            for (let g = 0; g < count; g++) {
              const a = rng() * Math.PI * 2, d = Math.sqrt(rng()) * r * (0.5 + slow * 0.6);
              disc(x + Math.cos(a) * d, y + Math.sin(a) * d, r * (0.18 + rng() * 0.32) * (0.6 + slow * 0.6), relief, 'round');
            }
          }
          return;
        }

        case 'porous': {
          // A solid body; spherical cavities are carved a little behind the pen
          // so the body stamped later doesn't fill them back in.
          disc(x, y, r, relief, profile);
          if (this.due(stroke, 'pore', r * 0.45)) {
            const a = rng() * Math.PI * 2, d = Math.sqrt(rng()) * r * 0.85;
            stroke._cavities.push({ x: x + Math.cos(a) * d, y: y + Math.sin(a) * d, r: r * (0.18 + rng() * 0.4), at: stroke._walked });
          }
          this.carveDue(stroke, stroke._walked - r * 2.4);
          return;
        }

        case 'thorns':
        case 'leaves': {
          const leaf = kind === 'leaves';
          const stem = r * (leaf ? 0.35 : 0.55);
          disc(x, y, stem, relief, 'round');
          if (!this.due(stroke, 'spike', r * (leaf ? 1.5 : 2.6)) || stroke._walked < r) return;
          const side = (stroke._side = -stroke._side);
          const nx = -ty * side, ny = tx * side; // perpendicular, alternating sides
          const back = leaf ? 0.55 : -0.65;     // thorns lean back, leaves reach forward
          let ddx = nx * 0.75 + tx * back, ddy = ny * 0.75 + ty * back;
          const dl = Math.hypot(ddx, ddy); ddx /= dl; ddy /= dl;
          const len = r * (leaf ? 2.4 + rng() * 0.8 : 2 + rng() * 0.6);
          const width = leaf ? r * 0.75 : stem * 0.95;
          this.mirrored(stroke, x + nx * stem * 0.4, y + ny * stem * 0.4, ddx, ddy, (mx, my, mdx, mdy, c, flip) =>
            this.spike(mx, my, mdx, mdy, len, width, relief, owner, side * flip, leaf ? 'leaf' : 'thorn', liftFor(c)));
          return;
        }
      }
    }

    carveDue(stroke, upTo) {
      const list = stroke._cavities;
      while (list.length && list[0].at <= upTo) {
        const c = list.shift();
        this.mirrored(stroke, c.x, c.y, 0, 0, (mx, my) => this.cavity(mx, my, c.r, stroke._index));
      }
    }

    heightProfile(profile, r, t) {
      // t = distance from centre / radius, 0..1; convexity reshapes the cross-section.
      const p = this._conv;
      switch (profile) {
        case 'flat': return r * 0.6 * Math.pow(1 - t * t, 0.3 * p);
        case 'soft': return r * 0.5 * Math.pow(1 - t * t, 2 * p);
        case 'ridge': return r * 0.85 * Math.pow(1 - t, 0.85 * p); // sharp spine along the line
        case 'plate': return r * 0.32 * (t < 0.8 ? 1 : Math.sqrt(Math.max(0, 1 - ((t - 0.8) / 0.2) ** 2)));
        case 'ribbed': return r * Math.pow(1 - t * t, 0.5 * p) * (0.76 + 0.24 * Math.cos(t * Math.PI * this._ribs));
        default: return r * Math.pow(1 - t * t, 0.5 * p);
      }
    }

    // Height of the layers below a stamp. Rings of samples around it, weighted
    // down with distance, make the stroke start climbing just before it touches
    // what it crosses, so it drapes over in a smooth ramp instead of a step.
    liftAt(cx, cy, r) {
      const B = this._lift;
      if (!B) return 0;
      let m = 0;
      const W = this.W, Hh = this.H_;
      const sample = (x, y, w) => {
        x = Math.round(x); y = Math.round(y);
        if (x < 0 || y < 0 || x >= W || y >= Hh) return;
        const v = B[y * W + x] * w;
        if (v > m) m = v;
      };
      sample(cx, cy, 1);
      for (const [d, w] of LIFT_RINGS) {
        for (let k = 0; k < 8; k++) {
          const a = (k * Math.PI) / 4 + d;
          sample(cx + Math.cos(a) * r * d, cy + Math.sin(a) * r * d, w);
        }
      }
      return m * 0.9; // sinks in slightly, like a soft material resting on another
    }

    bounds(cx, cy, rx, ry) {
      const x0 = Math.max(0, Math.floor(cx - rx - 1)), x1 = Math.min(this.W - 1, Math.ceil(cx + rx + 1));
      const y0 = Math.max(0, Math.floor(cy - ry - 1)), y1 = Math.min(this.H_ - 1, Math.ceil(cy + ry + 1));
      return x0 > x1 || y0 > y1 ? null : [x0, y0, x1, y1];
    }

    disc(cx, cy, r, relief, owner, profile, lift = 0) {
      if (r <= 0.05) return;
      const rough = this._rough;
      const reach = r * (1 + rough * 0.45);
      const b = this.bounds(cx, cy, reach, reach);
      if (!b) return;
      const [x0, y0, x1, y1] = b;
      const W = this.W, H = this.H, C = this.C, O = this.O, T = this.T, N = this.N, F = this.F;
      const nearest = profile === 'ribbed'; // ribs need the closest stamp, not the tallest
      const rr = reach + 0.5;
      for (let y = y0; y <= y1; y++) {
        const dy = y + 0.5 - cy;
        let i = y * W + x0;
        for (let x = x0; x <= x1; x++, i++) {
          const dx = x + 0.5 - cx;
          const d2 = dx * dx + dy * dy;
          if (d2 > rr * rr) continue;
          const d = Math.sqrt(d2);
          // Edge roughness: the silhouette follows noise instead of a perfect circle.
          const re = rough ? r * (1 + rough * 0.5 * (N[i] * 1.3 + F[i] * 0.35)) : r;
          if (d > re + 0.5) continue;
          const t = d >= re ? 1 : d / re;
          const h = this.heightProfile(profile, r, t) * relief + lift;
          const take = O[i] < 0 || (nearest && O[i] === owner ? t < T[i] : h > H[i]);
          if (take) { H[i] = h; O[i] = owner; T[i] = t; }
          const cov = re + 0.5 - d;
          if (cov > C[i]) C[i] = cov > 1 ? 1 : cov;
        }
      }
      this.mark(x0, y0, x1, y1);
    }

    // A tapering hooked thorn, or a lens-shaped leaf with a midrib, from (bx, by) along (dx, dy).
    spike(bx, by, dx, dy, len, baseR, relief, owner, side, shape, baseLift = 0) {
      const leaf = shape === 'leaf';
      const ex = bx + dx * len, ey = by + dy * len;
      const reach = baseR + len * 0.35;
      const b = this.bounds((bx + ex) / 2, (by + ey) / 2, Math.abs(ex - bx) / 2 + reach, Math.abs(ey - by) / 2 + reach);
      if (!b) return;
      const [x0, y0, x1, y1] = b;
      const W = this.W, H = this.H, C = this.C, O = this.O, u1 = this.unit;
      const lift = Math.max(baseLift, this.liftAt(bx + dx * len * 0.5, by + dy * len * 0.5, baseR));
      const curve = (leaf ? 0.12 : 0.35) * side;
      for (let y = y0; y <= y1; y++) {
        let i = y * W + x0;
        for (let x = x0; x <= x1; x++, i++) {
          const px = x + 0.5 - bx, py = y + 0.5 - by;
          const u = px * dx + py * dy;
          if (u < -baseR * 0.3 || u > len) continue;
          const t = clamp(u / len, 0, 1);
          const v = -px * dy + py * dx - curve * len * t * t;
          const hw = leaf ? baseR * Math.pow(Math.sin(Math.PI * t), 0.75) : baseR * Math.pow(1 - t, 1.15);
          const av = Math.abs(v);
          if (av > hw + 0.5) continue;
          const core = hw > 0 ? Math.sqrt(Math.max(0, hw * hw - v * v)) : 0;
          let h = leaf
            ? core * 0.45 + baseR * 0.25 * (1 - t) - (av < 0.8 * u1 ? 0.6 * u1 : 0) // flatter, with a groove
            : core + baseR * 0.55 * (1 - t);
          h = h * relief + lift;
          if (O[i] < 0 || h > H[i]) { H[i] = h; O[i] = owner; }
          const cov = hw + 0.5 - av;
          if (cov > C[i]) C[i] = cov > 1 ? 1 : cov;
        }
      }
      this.mark(x0, y0, x1, y1);
    }

    // Scoops a spherical hollow out of this stroke's own surface; deep ones cut through.
    cavity(cx, cy, r, owner) {
      const b = this.bounds(cx, cy, r, r);
      if (!b) return;
      const [x0, y0, x1, y1] = b;
      const W = this.W, H = this.H, C = this.C, O = this.O, lift = this._lift;
      for (let y = y0; y <= y1; y++) {
        let i = y * W + x0;
        for (let x = x0; x <= x1; x++, i++) {
          if (O[i] !== owner) continue;
          const dx = x + 0.5 - cx, dy = y + 0.5 - cy, d2 = dx * dx + dy * dy;
          if (d2 >= r * r) continue;
          const floor = lift ? lift[i] * 0.9 : 0;
          const h = H[i] - Math.sqrt(r * r - d2) * 1.6;
          if (h <= floor + 0.3) { C[i] = 0; H[i] = floor; O[i] = -1; }
          else H[i] = h;
        }
      }
      this.mark(x0, y0, x1, y1);
    }

    // Pushes a rounded dent into whatever is drawn. Measured from the surface as it was
    // before this stroke, so overlapping stamps don't dig deeper and deeper.
    press(cx, cy, r, depth) {
      const b = this.bounds(cx, cy, r, r);
      if (!b) return;
      const [x0, y0, x1, y1] = b;
      const W = this.W, H = this.H, O = this.O, B = this._lift;
      for (let y = y0; y <= y1; y++) {
        let i = y * W + x0;
        for (let x = x0; x <= x1; x++, i++) {
          if (O[i] < 0) continue;
          const dx = x + 0.5 - cx, dy = y + 0.5 - cy, d2 = dx * dx + dy * dy;
          if (d2 >= r * r) continue;
          const t = Math.sqrt(d2) / r;
          const target = B[i] - depth * Math.pow(1 - t * t, 0.5 * this._conv);
          if (target < H[i]) H[i] = target > 0 ? target : 0;
        }
      }
      this.mark(x0, y0, x1, y1);
    }

    // Cuts through every layer; the cut keeps its full height so the edge reads as a sharp relief.
    erase(cx, cy, r) {
      const b = this.bounds(cx, cy, r, r);
      if (!b) return;
      const [x0, y0, x1, y1] = b;
      const W = this.W, H = this.H, C = this.C, O = this.O;
      for (let y = y0; y <= y1; y++) {
        let i = y * W + x0;
        for (let x = x0; x <= x1; x++, i++) {
          const dx = x + 0.5 - cx, dy = y + 0.5 - cy;
          const e = r + 0.5 - Math.sqrt(dx * dx + dy * dy);
          if (e <= 0) continue;
          if (e >= 1) { C[i] = 0; H[i] = 0; O[i] = -1; }
          else C[i] *= 1 - e;
        }
      }
      this.mark(x0, y0, x1, y1);
    }

    /* ---------- shading ---------- */

    // Shades and uploads whatever changed since the last call.
    present() {
      if (!this.dirty) return;
      const [x0, y0, x1, y1] = this.dirty;
      this.dirty = null;
      const m = Math.ceil(20 * this.unit); // shadows reach a little beyond the change
      const a = Math.max(0, x0 - m), b = Math.max(0, y0 - m), c = Math.min(this.W - 1, x1 + m), d = Math.min(this.H_ - 1, y1 + m);
      this.shade(a, b, c, d);
      this.flush(a, b, c, d);
    }

    flush(x0, y0, x1, y1) {
      this.ctx.putImageData(this.image, 0, 0, x0, y0, x1 - x0 + 1, y1 - y0 + 1);
    }

    shade(x0, y0, x1, y1) {
      const W = this.W, Hh = this.H_, H = this.H, C = this.C, O = this.O, N = this.N, F = this.F;
      const out = this.image.data;
      const [lx, ly, lz] = this.lightVector();
      // Half vectors for the key light and a weaker counter light, viewer looking straight down.
      let hx = lx, hy = ly, hz = lz + 1;
      let hl = Math.hypot(hx, hy, hz); hx /= hl; hy /= hl; hz /= hl;
      let h2x = -lx * 0.7, h2y = -ly * 0.7, h2z = lz + 1;
      hl = Math.hypot(h2x, h2y, h2z); h2x /= hl; h2y /= hl; h2z /= hl;
      const lxy = Math.hypot(lx, ly) || 1;
      const lpx = -ly / lxy, lpy = lx / lxy; // across the light direction, for strip softboxes
      // Shadow ray: walk toward the light; anything rising above the ray casts a shadow.
      const sdx = lx / lxy, sdy = ly / lxy, rise = lz / lxy;
      const rayStep = 1.5 * this.unit, raySteps = 12;
      const strokes = this.strokes;
      const bg = this.backdrop.pixels, paper = this.backdrop.color;
      const u = this.unit, glow = this.light.glow || 0;
      const clearGlass = this.transparentGlass || !bg;

      // Displacement maps used by the strokes in view, looked up once.
      const maps = strokes.map(s => (s.disp && s.disp !== 'none' && s.dispAmt > 0 && !(s.disp === 'image' && !this.dispImage))
        ? this.dispMap(s.disp, (s.dispScale || 14) * u) : null);
      const dentMap = strokes.some(s => s.dents > 0) ? this.dispMap('dents', 6 * u) : null;

      for (let y = y0; y <= y1; y++) {
        let i = y * W + x0, p = i * 4;
        for (let x = x0; x <= x1; x++, i++, p += 4) {
          const cov = C[i], o = O[i];
          if (cov <= 0.002 || o < 0) { out[p + 3] = 0; continue; }
          const st = strokes[o];
          const m = st._mat;
          const g = (m.grain || 0) * st.grain * u;
          const D = maps[o], da = D ? st.dispAmt * 7 * u : 0;
          const dn = st.dents > 0 ? st.dents * 4 * u : 0;

          // Neighbour heights with grain and displacement added on top of the form.
          const iL = x > 0 ? i - 1 : i, iR = x < W - 1 ? i + 1 : i;
          const iU = y > 0 ? i - W : i, iD = y < Hh - 1 ? i + W : i;
          let hL = H[iL], hR = H[iR], hU = H[iU], hD = H[iD];
          if (g || D || dn) {
            const add = j => {
              const k = Math.min(1, H[j] / (3 * u));
              return ((g ? g * (N[j] * 1.2 + F[j] * 0.5) : 0) + (D ? da * (D[j] - 0.5) : 0) + (dn ? dn * (dentMap[j] - 0.5) : 0)) * k;
            };
            hL += add(iL); hR += add(iR); hU += add(iU); hD += add(iD);
          }
          let nx = (hL - hR) * 0.5, ny = (hU - hD) * 0.5, nz = 1;
          const nl = Math.hypot(nx, ny, nz); nx /= nl; ny /= nl; nz /= nl;

          // Cast shadow from taller layers between this pixel and the light.
          let occl = 0;
          const h0 = H[i];
          for (let s = 1; s <= raySteps; s++) {
            const dist = s * rayStep;
            const sx = (x + sdx * dist) | 0, sy = (y + sdy * dist) | 0;
            if (sx < 0 || sy < 0 || sx >= W || sy >= Hh) break;
            if (H[sy * W + sx] - h0 > dist * rise + u) { occl = 1 - (s - 1) / (raySteps * 1.6); break; }
          }

          const ndl = nx * lx + ny * ly + nz * lz;
          const wrap = m.wrap || 0;
          const diffRaw = (ndl + wrap) / (1 + wrap);
          const diff = (diffRaw > 0 ? diffRaw : 0) * (1 - occl * 0.7);
          const lit1 = occl ? 0 : 1;
          const ndh = (nx * hx + ny * hy + nz * hz) * lit1;
          const toward = (nx * lx + ny * ly) / lxy; // >0 on the side facing the light
          const rgb = st._rgb;
          let r, gg, b, alpha = cov;

          if (m.shade === 'metal' || m.shade === 'glass') {
            // Reflection of a studio: dark floor, sky gradient with a horizon line,
            // a key softbox toward the light and a long strip softbox across it.
            var rx = 2 * nz * nx, ry = 2 * nz * ny, rz = 2 * nz * nz - 1;
            const e = rx * lx + ry * ly + rz * lz;
            const rT = (rx * lx + ry * ly) / lxy;
            let sky = smooth(-0.6, 0.5, rT);
            sky *= 1 - 0.55 * Math.exp(-((rT - 0.08) * (rT - 0.08)) / 0.004);
            const key = smooth(0.74, 0.9, e) * lit1;
            const across = rx * lpx + ry * lpy;
            const strip = smooth(0.62, 0.7, Math.abs(across)) * smooth(0.95, 0.75, Math.abs(across)) * smooth(-0.2, 0.3, rz) * 0.55 * lit1;
            const bounce = smooth(0.3, 0.95, 1 - nz) * smooth(0.1, -0.6, rT);
            var env = clamp(0.12 + 0.62 * sky + 0.45 * bounce, 0, 1);
            var hi = clamp(key + strip + 0.35 * Math.pow(Math.max(0, ndh), 40), 0, 1.4);
          }

          if (m.shade === 'metal') {
            const base = env * (1 - occl * 0.5);
            r = rgb[0] * base + (255 - rgb[0] * base) * hi * 0.92;
            gg = rgb[1] * base + (255 - rgb[1] * base) * hi * 0.92;
            b = rgb[2] * base + (255 - rgb[2] * base) * hi * 0.92;
            const amb = 0.85 + 0.15 * diff;
            r *= amb; gg *= amb; b *= amb;
          } else if (m.shade === 'glass') {
            const thick = clamp(H[i] / (10 * u), 0, 1.6);        // deeper glass absorbs more colour
            const fres = 0.05 + 0.95 * Math.pow(1 - nz, 4);       // reflection grows at grazing angles
            const edge = smooth(0.5, 0.93, 1 - nz);               // band of internal reflection at the rim
            const caustic = Math.pow(Math.max(0, -toward), 2.5) * smooth(0.15, 0.6, 1 - nz) * smooth(0.95, 0.7, 1 - nz) * 170 * lit1;
            const spec = Math.pow(Math.max(0, ndh), 320) * 300 + Math.pow(Math.max(0, ndh), 36) * 45
              + Math.pow(Math.max(0, (nx * h2x + ny * h2y + nz * h2z) * lit1), 160) * 110;
            const rimLine = smooth(0.62, 0.86, 1 - nz) * Math.max(0, toward) * 150 * lit1;
            const tint = 0.22 + 0.42 * Math.min(1, thick);
            const tr = 1 - tint + (tint * rgb[0]) / 255, tg = 1 - tint + (tint * rgb[1]) / 255, tb = 1 - tint + (tint * rgb[2]) / 255;
            if (!clearGlass) {
              // Refract the backdrop, each colour channel bent a little differently (dispersion).
              const k = 30 * u * (0.7 + 0.3 * Math.min(1, thick));
              const ox = -nx * k, oy = -ny * k;
              const sR = (clamp(Math.round(y + oy * 1.07), 0, Hh - 1) * W + clamp(Math.round(x + ox * 1.07), 0, W - 1)) * 4;
              const sG = (clamp(Math.round(y + oy), 0, Hh - 1) * W + clamp(Math.round(x + ox), 0, W - 1)) * 4 + 1;
              const sB = (clamp(Math.round(y + oy * 0.93), 0, Hh - 1) * W + clamp(Math.round(x + ox * 0.93), 0, W - 1)) * 4 + 2;
              r = bg[sR] * tr; gg = bg[sG] * tg; b = bg[sB] * tb;
              const envL = (env * 0.55 + hi * 0.9) * 255;
              r += (envL - r) * fres; gg += (envL - gg) * fres; b += (envL - b) * fres;
              const dark = edge * 0.6;
              r += (rgb[0] * 0.25 - r) * dark; gg += (rgb[1] * 0.25 - gg) * dark; b += (rgb[2] * 0.25 - b) * dark;
              const dim = 1 - occl * 0.3;
              const add = spec + caustic + rimLine + hi * 95; // the studio's softboxes mirrored in the surface
              r = r * dim + add; gg = gg * dim + add; b = b * dim + add;
            } else {
              // No backdrop to look through: tinted see-through glass with real transparency.
              const body = 0.16 + 0.22 * Math.min(1, thick);
              r = rgb[0] * 0.92; gg = rgb[1] * 0.92; b = rgb[2] * 0.92;
              const envL = (env * 0.6 + hi * 0.9) * 255;
              r += (envL - r) * fres; gg += (envL - gg) * fres; b += (envL - b) * fres;
              r += (rgb[0] * 0.3 - r) * edge * 0.6; gg += (rgb[1] * 0.3 - gg) * edge * 0.6; b += (rgb[2] * 0.3 - b) * edge * 0.6;
              const add = spec + caustic + rimLine + hi * 95; // the studio's softboxes mirrored in the surface
              r += add; gg += add; b += add;
              alpha = cov * clamp(body + fres * 0.75 + edge * 0.5 + add / 255 + occl * 0.15, 0, 1);
            }
          } else if (m.shade === 'pearl') {
            const amb = 0.5;
            const sheen = Math.pow(1 - nz, 1.5);
            const spec = Math.pow(Math.max(0, ndh), 70) * 230;
            r = rgb[0] * (amb + 0.55 * diff) + spec + sheen * 40;
            gg = rgb[1] * (amb + 0.5 * diff) + spec + sheen * 25;
            b = rgb[2] * (amb + 0.6 * diff) + spec + sheen * 55;
          } else if (m.shade === 'stipple') {
            // Ink dots on a jittered grid; darker areas get bigger dots.
            const amb = 0.3;
            const lum = clamp(amb + (1 - amb) * diff + 0.6 * Math.pow(Math.max(0, ndh), m.shin), 0, 1);
            const dark = Math.pow(1 - lum, 0.8);
            const cs = 3.4 * u;
            const cx = Math.floor(x / cs), cy = Math.floor(y / cs);
            const jx = (cx + 0.5 + (hash2(cx, cy) - 0.5) * 0.5) * cs, jy = (cy + 0.5 + (hash2(cy, cx + 7) - 0.5) * 0.5) * cs;
            const dist = Math.hypot(x + 0.5 - jx, y + 0.5 - jy);
            const dotR = cs * 0.7 * Math.sqrt(dark) + 0.25 * u;
            const ink = clamp(dotR - dist + 0.5, 0, 1);
            r = rgb[0]; gg = rgb[1]; b = rgb[2];
            alpha = cov * ink;
          } else {
            const amb = 0.38;
            let albedo = 1;
            let cr = rgb[0], cg = rgb[1], cb = rgb[2];
            if (m.shade === 'chips') {
              // Recycled plastic: coloured flecks pressed into the body.
              const cs = 5 * u, gx = Math.floor(x / cs), gy = Math.floor(y / cs);
              const hsh = hash2(gx + 101, gy - 57);
              if (hsh > 0.62) {
                const fx = (gx + 0.3 + hash2(gx, gy + 3) * 0.4) * cs, fy = (gy + 0.3 + hash2(gy, gx + 5) * 0.4) * cs;
                const rad = cs * (0.25 + 0.3 * hash2(gx + 9, gy));
                if (Math.hypot(x + 0.5 - fx, y + 0.5 - fy) < rad) {
                  const c = CHIP_COLORS[Math.floor(hash2(gx - 3, gy + 11) * CHIP_COLORS.length)];
                  cr = c[0]; cg = c[1]; cb = c[2];
                }
              }
            }
            if (m.speckle) albedo -= m.speckle * smooth(0.25, 0.48, F[i]) * diff;
            if (m.paper) albedo /= amb + (1 - amb) * Math.max(0, lz) * (m.kd || 0.9);
            const lit = (amb + (1 - amb) * diff * (m.kd || 0.9)) * albedo;
            const spec = (m.ks || 0) * Math.pow(Math.max(0, ndh), m.shin || 10) * 255;
            const rim = (m.rim || 0) * Math.pow(1 - nz, 3) * 255;
            r = cr * lit + spec + rim;
            gg = cg * lit + spec + rim;
            b = cb * lit + spec + rim;
          }
          if (m.shade !== 'stipple') {
            // Contact darkening where the form meets the ground, and an optional glow along the edges.
            const contact = 0.82 + 0.18 * Math.min(1, H[i] / (2.5 * u));
            const edgeGlow = glow * Math.pow(1 - nz, 2.2) * 210 * (1 - occl * 0.5);
            r = r * contact + edgeGlow; gg = gg * contact + edgeGlow; b = b * contact + edgeGlow;
          }
          out[p] = r; out[p + 1] = gg; out[p + 2] = b;
          out[p + 3] = alpha * 255;
        }
      }
    }

    // Bounding box of everything drawn, or null.
    contentBounds() {
      const W = this.W, Hh = this.H_, C = this.C;
      let x0 = W, y0 = Hh, x1 = -1, y1 = -1;
      for (let y = 0, i = 0; y < Hh; y++) {
        for (let x = 0; x < W; x++, i++) {
          if (C[i] > 0.01) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
        }
      }
      return x1 < 0 ? null : { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 };
    }
  }

  global.GlassBrush = { Engine, MATERIALS, DISPLACEMENTS, hexToRgb };
})(window);
