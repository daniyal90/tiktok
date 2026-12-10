/* ──────────────────────────────────────────────────────────────────────────
   Gift watermark — visible text over gift animations (Mode 1, Make Video).

   Switched per customer from the admin panel. Pages hand in the user object
   from /api/auth/status and nothing else; a WebSocket message must never
   turn it on or off, because the customer's own mode2 shares that room.

   The text repeats across the whole gift box in diagonal, brick-staggered
   rows that drift slowly, so it can't be covered with one static blur box.
   Several texts can be given separated by "|"; rows then alternate between
   them ("TikTokkingDubai | LINE @abc").

   How it's drawn, and why:
    * A clipping layer inside the page's gift overlay, so it shows only while
      a gift plays (the overlay is hidden between gifts) and moves with the box.
    * One tile holding every text is painted once to a canvas and used as a
      repeating background on an oversized "mover", which is rotated and
      translated by exactly one tile per loop — a seamless, compositor-only
      animation that doesn't repaint each frame (OBS is already busy with
      the gift itself).
    * Sizes come from the box, measured when it is laid out (ResizeObserver),
      because mode1's overlay is display:none until a gift starts.
    * Styles are inline and !important so a stylesheet — e.g. OBS "custom
      CSS" on a browser source — can't simply hide it. A deterrent, not DRM:
      the invisible per-account watermark in the gift pixels is what
      identifies a leaked recording.
   ────────────────────────────────────────────────────────────────────────── */
(function () {
  'use strict';

  const ANGLE = -24;      // degrees; rows rise to the right
  const DRIFT = 0.12;     // drift speed, in box shorter-sides per second
  const MAX_TEXTS = 4;
  const marks = new WeakMap(); // overlay element -> mark state

  const important = (decls) => decls.map((d) => d + ' !important').join(';');
  const LAYER_STYLE = important([
    'position:absolute', 'left:0', 'top:0', 'width:100%', 'height:100%',
    'z-index:10', 'pointer-events:none', 'display:block', 'visibility:visible',
    'opacity:1', 'overflow:hidden', 'filter:none', 'margin:0', 'padding:0', 'border:0',
  ]);
  // Not the transform: the drift animation owns it, and an !important inline
  // transform would freeze it.
  const MOVER_STYLE = important([
    'position:absolute', 'display:block', 'visibility:visible', 'opacity:1',
    'pointer-events:none', 'background-repeat:repeat', 'background-position:0 0',
    'margin:0', 'padding:0', 'border:0', 'transform-origin:50% 50%',
  ]);

  function splitTexts(value) {
    return String(value || '')
      .split('|')
      .map((s) => s.replace(/\s+/g, ' ').trim())
      .filter(Boolean)
      .slice(0, MAX_TEXTS);
  }

  const fontFor = (px) => `800 ${px}px Arial, Helvetica, sans-serif`;

  /* One background tile holding every text. Rows alternate between the texts
     and every other row is shifted half a tile (brick pattern); an odd number
     of texts needs two passes for the stagger to repeat. */
  function renderTile(texts, fs) {
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const canvas = document.createElement('canvas');
    const g = canvas.getContext('2d');
    g.font = fontFor(fs);
    const widest = Math.max.apply(null, texts.map((t) => g.measureText(t).width));
    const slot = Math.ceil(widest + fs * 2.2); // text plus the gap to the next copy
    const rowH = Math.ceil(fs * 2.6);
    const rows = texts.length % 2 ? texts.length * 2 : texts.length;
    canvas.width = slot * dpr;
    canvas.height = rowH * rows * dpr;
    // Resizing the canvas reset the context, so set everything up again.
    g.scale(dpr, dpr);
    g.font = fontFor(fs);
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.lineJoin = 'round';
    g.lineWidth = Math.max(1, fs * 0.09);
    g.strokeStyle = 'rgba(0,0,0,0.28)';
    g.fillStyle = 'rgba(255,255,255,0.4)';
    for (let r = 0; r < rows; r++) {
      const text = texts[r % texts.length];
      const y = (r + 0.5) * rowH;
      const cx = slot / 2 + (r % 2) * (slot / 2);
      // Drawn three times so a copy crossing the tile edge wraps around.
      [cx - slot, cx, cx + slot].forEach((x) => {
        g.strokeText(text, x, y);
        g.fillText(text, x, y);
      });
    }
    return { url: canvas.toDataURL('image/png'), w: slot, h: rowH * rows };
  }

  function layout(mark) {
    const w = mark.layer.clientWidth;
    const h = mark.layer.clientHeight;
    if (!w || !h) return; // hidden between gifts; the ResizeObserver calls back on show
    const key = `${w}x${h}|${mark.texts.join('\u0001')}`;
    if (key === mark.key) return;
    mark.key = key;

    const short = Math.min(w, h);
    let fs = Math.max(11, Math.round(short * 0.06));
    // Shrink a very long text so one copy isn't wider than the box.
    const probe = document.createElement('canvas').getContext('2d');
    probe.font = fontFor(fs);
    const widest = Math.max.apply(null, mark.texts.map((t) => probe.measureText(t).width));
    const limit = Math.max(w, h) * 0.9;
    if (widest > limit) fs = Math.max(10, Math.floor(fs * limit / widest));

    const tile = renderTile(mark.texts, fs);
    mark.tile = tile;

    /* The box seen from the mover's rotated frame, plus a tile of margin on
       every side: covers the box at every point of the one-tile drift. */
    const a = Math.abs(ANGLE) * Math.PI / 180;
    const mw = Math.ceil(w * Math.cos(a) + h * Math.sin(a) + 2 * tile.w);
    const mh = Math.ceil(w * Math.sin(a) + h * Math.cos(a) + 2 * tile.h);
    const rest = `rotate(${ANGLE}deg) translate(0px, 0px)`;
    mark.mover.setAttribute('style', [
      MOVER_STYLE,
      `left:${(w - mw) / 2}px`, `top:${(h - mh) / 2}px`,
      `width:${mw}px`, `height:${mh}px`,
      `background-image:url("${tile.url}") !important`,
      `background-size:${tile.w}px ${tile.h}px !important`,
      `transform:${rest}`,
    ].join(';'));

    if (mark.anim) mark.anim.cancel();
    mark.anim = null;
    if (typeof mark.mover.animate === 'function') {
      // Exactly one tile per loop, so the jump back to the start is invisible.
      mark.anim = mark.mover.animate(
        [{ transform: rest }, { transform: `rotate(${ANGLE}deg) translate(${-tile.w}px, 0px)` }],
        { duration: (tile.w / (DRIFT * short)) * 1000, iterations: Infinity, easing: 'linear' }
      );
    }
  }

  function create() {
    const layer = document.createElement('div');
    layer.setAttribute('aria-hidden', 'true');
    layer.setAttribute('style', LAYER_STYLE);
    const mover = document.createElement('div');
    layer.appendChild(mover);
    const mark = { layer, mover, texts: [], key: '', tile: null, anim: null, ro: null, timer: null };
    if (typeof window.ResizeObserver === 'function') {
      mark.ro = new ResizeObserver(() => layout(mark));
      mark.ro.observe(layer);
    } else {
      mark.timer = setInterval(() => layout(mark), 1000);
    }
    return mark;
  }

  function destroy(mark) {
    if (mark.anim) mark.anim.cancel();
    if (mark.ro) mark.ro.disconnect();
    if (mark.timer) clearInterval(mark.timer);
    mark.layer.remove();
  }

  /** The text to draw for a /api/auth/status user, or '' for none. */
  function textFor(user) {
    if (!user || !user.watermarkEnabled) return '';
    return String(user.watermarkText || '').trim();
  }

  /** Draw `value` ("A" or "A | B") over `overlay`; empty removes the mark. */
  function apply(overlay, value) {
    if (!overlay) return;
    const texts = splitTexts(value);
    let mark = marks.get(overlay);
    if (!texts.length) {
      if (mark) {
        destroy(mark);
        marks.delete(overlay);
      }
      return;
    }
    if (!mark) {
      mark = create();
      marks.set(overlay, mark);
    }
    mark.texts = texts;
    if (mark.layer.parentNode !== overlay) overlay.appendChild(mark.layer);
    layout(mark);
  }

  /** What is drawn over `overlay` (for checks and debugging), or null. */
  function inspect(overlay) {
    const mark = overlay && marks.get(overlay);
    if (!mark) return null;
    return {
      texts: mark.texts.slice(),
      tile: mark.tile ? { w: mark.tile.w, h: mark.tile.h } : null,
      moving: !!(mark.anim && mark.anim.playState === 'running'),
      layer: mark.layer,
      mover: mark.mover,
    };
  }

  window.GiftWatermark = { apply, textFor, inspect };
})();
