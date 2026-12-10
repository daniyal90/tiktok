/* ──────────────────────────────────────────────────────────────────────────
   Decorate overlay module (extracted from mode1.html).

   Self-contained image / text / video sticker layer rendered into #decorLayer.
   Exposes its API on window.App.decor and keeps the legacy window.decor*
   aliases that existing callers use. No dependencies on other app code.
   ────────────────────────────────────────────────────────────────────────── */
(function initDecorModule() {
  window.App = window.App || { modules: {} };

  (function initDecorLayer() {
    const decorLayer = document.getElementById("decorLayer");
    if (!decorLayer) return;

    const decorItems = {};

    /* The smoke clip is greyscale on black with no alpha channel, so
       transparency comes from mix-blend-mode:screen — black contributes
       nothing, the bright smoke shows through. Colour then has to be added,
       because there is no hue in the source to rotate: sepia() injects one
       (around 38 degrees), saturate() strengthens it and hue-rotate() carries
       it to the colour the user picked. */
    const SEPIA_BASE_HUE = 38;

    function hexHue(hex) {
      const m = /^#?([0-9a-f]{6})$/i.exec(String(hex || ""));
      if (!m) return null;
      const n = parseInt(m[1], 16);
      const r = ((n >> 16) & 255) / 255, g = ((n >> 8) & 255) / 255, b = (n & 255) / 255;
      const max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min;
      if (d === 0) return null;                    // grey: leave it uncoloured
      let h;
      if (max === r) h = ((g - b) / d) % 6;
      else if (max === g) h = (b - r) / d + 2;
      else h = (r - g) / d + 4;
      h *= 60;
      return h < 0 ? h + 360 : h;
    }

    function decorSmokeFilter(color) {
      const hue = hexHue(color);
      if (hue === null) return "";                 // no colour asked for
      return "sepia(1) saturate(6) hue-rotate(" + Math.round(hue - SEPIA_BASE_HUE) + "deg)";
    }

    /* ── Romantic dust ───────────────────────────────────────────────────
       A soft dusty-pink haze with white, blurred circles (bokeh) drifting
       upward forever. Drawn on a canvas, so it needs no video file and stays
       sharp at any size. Colour, speed and fade are read from the item every
       frame, so mode 2's sliders change it live. */
    const ROMANCE_DEFAULT_COLOR = "#E8A3B5";

    function hexRgb(hex) {
      const m = /^#?([0-9a-f]{6})$/i.exec(String(hex || ""));
      const n = parseInt(m ? m[1] : ROMANCE_DEFAULT_COLOR.slice(1), 16);
      return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
    }

    function startRomance(wrapper, canvas, item) {
      const ctx = canvas.getContext("2d");
      if (!ctx) return;
      let w = 0, h = 0, dpr = 1, dots = [], last = 0, seen = false;

      function newDot(anywhere) {
        const s = Math.max(0.5, Math.min(w, h) / 300);
        const big = Math.random() < 0.35;            // a few large, very soft bokeh
        return {
          x: Math.random() * w,
          y: anywhere ? Math.random() * h : h + 20 * s + Math.random() * h * 0.3,
          r: (big ? 8 + Math.random() * 14 : 1.5 + Math.random() * 5) * s,
          soft: big ? 0.15 : 0.45,                   // share of the radius that is solid
          vy: (big ? 10 + Math.random() * 14 : 18 + Math.random() * 30) * s,
          sway: (4 + Math.random() * 14) * s,
          phase: Math.random() * Math.PI * 2,
          alpha: big ? 0.28 + Math.random() * 0.27 : 0.6 + Math.random() * 0.4,
          pink: Math.random() < 0.25,                // some take the haze colour
        };
      }

      function fit() {
        const cw = canvas.clientWidth, ch = canvas.clientHeight;
        if (!(cw > 0 && ch > 0)) return false;
        const d = Math.min(2, window.devicePixelRatio || 1);
        if (cw === w && ch === h && d === dpr) return true;
        w = cw; h = ch; dpr = d;
        canvas.width = Math.round(w * dpr);
        canvas.height = Math.round(h * dpr);
        const count = Math.round(Math.min(90, Math.max(22, (w * h) / 7000)));
        dots = Array.from({ length: count }, () => newDot(true));
        return true;
      }

      function frame(t) {
        // Stop for good once the decoration has been removed from the page.
        if (wrapper.isConnected) seen = true;
        else if (seen) return;
        requestAnimationFrame(frame);
        if (!fit()) return;
        const dt = last ? Math.min(0.1, (t - last) / 1000) : 0;
        last = t;
        const sp = Number(item.speed);
        const speed = Number.isFinite(sp) && sp > 0 ? Math.min(4, sp) : 1;
        const [r, g, b] = hexRgb(item.color || ROMANCE_DEFAULT_COLOR);

        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        ctx.clearRect(0, 0, w, h);
        // The haze: strongest at the bottom, gone at the top.
        const haze = ctx.createLinearGradient(0, h, 0, 0);
        haze.addColorStop(0, "rgba(" + r + "," + g + "," + b + ",0.8)");
        haze.addColorStop(0.5, "rgba(" + r + "," + g + "," + b + ",0.32)");
        haze.addColorStop(1, "rgba(" + r + "," + g + "," + b + ",0)");
        ctx.fillStyle = haze;
        ctx.fillRect(0, 0, w, h);

        ctx.globalCompositeOperation = "lighter";
        for (let i = 0; i < dots.length; i++) {
          const d = dots[i];
          d.y -= d.vy * speed * dt;
          d.phase += dt * speed * 0.9;
          if (d.y < -d.r * 2) { dots[i] = newDot(false); continue; }
          const x = d.x + Math.sin(d.phase) * d.sway;
          const twinkle = 0.75 + 0.25 * Math.sin(d.phase * 2.3);
          const a = d.alpha * twinkle;
          const c = d.pink ? r + "," + g + "," + b : "255,255,255";
          const grd = ctx.createRadialGradient(x, d.y, 0, x, d.y, d.r);
          grd.addColorStop(0, "rgba(" + c + "," + a + ")");
          grd.addColorStop(d.soft, "rgba(" + c + "," + (a * 0.8) + ")");
          grd.addColorStop(1, "rgba(" + c + ",0)");
          ctx.fillStyle = grd;
          ctx.beginPath();
          ctx.arc(x, d.y, d.r, 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.globalCompositeOperation = "source-over";
      }
      requestAnimationFrame(frame);
    }

    /* Opacity and colour apply to every decoration type, so they live in one
       place rather than in each branch of makeDecorEl. */
    function applyDecorLook(wrapper, item) {
      if (!wrapper || !item) return;
      const op = Number(item.opacity);
      wrapper.style.opacity = Number.isFinite(op) && op >= 0 && op <= 1 ? String(op) : "";
      if (item.type === "smoke" || item.type === "romance") {
        const media = wrapper.querySelector("video, img, canvas");
        if (media) {
          if (item.type === "smoke") media.style.filter = decorSmokeFilter(item.color);
          /* Same top-fade the animation box uses (--anim-fade-top): the top
             edge of a looping clip is a hard line otherwise. Masked on the
             MEDIA, not the wrapper, so the resize handle stays fully visible
             in edit mode. */
          const fade = Number(item.fadeTop);
          const pct = Number.isFinite(fade) ? Math.min(100, Math.max(0, fade)) : 50;
          const mask = pct > 0
            ? "linear-gradient(to bottom, transparent 0%, black " + pct + "%, black 100%)"
            : "";
          media.style.webkitMaskImage = mask;
          media.style.maskImage = mask;
          media.style.webkitMaskSize = "100% 100%";
          media.style.maskSize = "100% 100%";
          media.style.webkitMaskRepeat = "no-repeat";
          media.style.maskRepeat = "no-repeat";
          if (media.tagName === "VIDEO") {
            const sp = Number(item.speed);
            /* 0 would freeze the clip and browsers reject negatives. */
            media.playbackRate = Number.isFinite(sp) && sp > 0 ? Math.min(4, Math.max(0.1, sp)) : 1;
          }
        }
      }
    }

    /* Text animations. The class drives a CSS keyframe in css/mode1.css.
       "carousel" is the odd one out: a text item is width:auto, so a marquee
       would have nowhere to travel — it needs a fixed-width track to scroll
       inside, hence the width/overflow applied here. */
    const DECOR_ANIMS = ["carousel", "blink", "pulse", "glow", "shake", "slide"];

    /* Carousel needs the text TWICE. One copy scrolled from +100% to -100%
       spends most of its cycle off-screen, which reads as a long blank gap
       between passes. Two identical copies on a track translated by exactly
       -50% land copy 2 where copy 1 began, so the loop is seamless and the
       only space is the padding on each copy. */
    function setDecorTextContent(textEl, item) {
      const anim = String((item && item.anim) || "none");
      textEl.textContent = "";
      if (anim !== "carousel") {
        textEl.textContent = (item && item.text) || "";
        return;
      }
      const track = document.createElement("span");
      track.className = "decor-marquee";
      for (let i = 0; i < 2; i++) {
        const copy = document.createElement("span");
        copy.className = "decor-marquee-copy";
        copy.textContent = (item && item.text) || "";
        if (i === 1) copy.setAttribute("aria-hidden", "true");
        track.appendChild(copy);
      }
      textEl.appendChild(track);
    }

    /* Hold the scroll at a constant speed instead of a fixed duration, so a
       short message does not whip past while a long one crawls. Falls back to
       the CSS duration wherever the element has no measurable width yet. */
    const CAROUSEL_PX_PER_SEC = 90;
    function tuneCarouselSpeed(wrapper) {
      if (typeof requestAnimationFrame !== "function") return;
      requestAnimationFrame(function () {
        const track = wrapper.querySelector(".decor-marquee");
        const copy  = wrapper.querySelector(".decor-marquee-copy");
        if (!track || !copy || typeof copy.getBoundingClientRect !== "function") return;
        const w = copy.getBoundingClientRect().width;
        if (!(w > 0)) return;
        const secs = Math.min(40, Math.max(6, w / CAROUSEL_PX_PER_SEC));
        track.style.animationDuration = secs.toFixed(2) + "s";
      });
    }

    function applyDecorAnim(wrapper, item) {
      DECOR_ANIMS.forEach(function (a) { wrapper.classList.remove("decor-anim-" + a); });
      const textEl = wrapper.querySelector(".decor-text");
      if (textEl) setDecorTextContent(textEl, item);
      const anim = String((item && item.anim) || "none");
      if (DECOR_ANIMS.indexOf(anim) === -1) return;   // "none" or unknown
      wrapper.classList.add("decor-anim-" + anim);
      if (anim === "carousel") {
        wrapper.style.width = item.savedWidth || item.width || "80%";
        wrapper.style.overflow = "hidden";
        tuneCarouselSpeed(wrapper);
      } else {
        /* Switching away from carousel: give back the auto width and the
           visible overflow, or the item stays stuck at its old track size. */
        wrapper.style.width = "auto";
        wrapper.style.overflow = "";
      }
    }

    function makeDecorEl(item) {
      const wrapper = document.createElement("div");
      wrapper.className = "decor-item";
      wrapper.dataset.decorId = item.id;
      // Restore saved position or place randomly
      wrapper.style.left = item.savedLeft || ((10 + Math.random() * 40) + "%");
      wrapper.style.top  = item.savedTop  || ((10 + Math.random() * 40) + "%");

      if (item.type === "text") {
        const span = document.createElement("span");
        span.className = "decor-text";
        span.style.color    = item.color || "#fff";
        span.style.fontSize = item.savedFontSize || ((Number(item.size) || 32) + "px");
        span.style.fontFamily = '"TikTok Sans", "Segoe UI", Arial, sans-serif';
        span.style.fontWeight = "700";
        wrapper.appendChild(span);
        wrapper.style.width  = "auto";
        wrapper.style.height = "auto";
        applyDecorAnim(wrapper, item);
      } else if (item.type === "smoke") {
        /* Same element as a normal video, but screen-blended so its black
           backdrop disappears, and never interactive. */
        const video = document.createElement("video");
        video.src = item.url;
        video.autoplay = true;
        video.loop = true;
        video.muted = true;
        video.playsInline = true;
        video.setAttribute("playsinline", "");
        video.style.width = "100%";
        video.style.height = "100%";
        video.style.objectFit = "cover";
        video.style.display = "block";
        video.style.mixBlendMode = "screen";
        video.style.pointerEvents = "none";
        video.play().catch(function () { /* autoplay blocked until a gesture */ });
        wrapper.appendChild(video);
        wrapper.style.width = item.savedWidth || item.width || "320px";
        wrapper.style.height = item.savedHeight || item.height || "180px";
      } else if (item.type === "romance") {
        const canvas = document.createElement("canvas");
        canvas.style.width = "100%";
        canvas.style.height = "100%";
        canvas.style.display = "block";
        canvas.style.pointerEvents = "none";
        /* Screen: the haze and circles only ever add light, like real
           glow, so the cam or gift underneath is never greyed over. */
        canvas.style.mixBlendMode = "screen";
        wrapper.appendChild(canvas);
        wrapper.style.width = item.savedWidth || item.width || "320px";
        wrapper.style.height = item.savedHeight || item.height || "180px";
        startRomance(wrapper, canvas, item);
      } else if (item.type === "video") {
        const video = document.createElement("video");
        video.src   = item.url;
        video.autoplay = true;
        video.loop     = true;
        video.muted    = true;
        video.playsInline = true;
        video.style.width  = item.savedWidth  || "200px";
        video.style.height = item.savedHeight || "auto";
        video.style.display = "block";
        wrapper.appendChild(video);
        wrapper.style.width  = item.savedWidth  || "200px";
        wrapper.style.height = item.savedHeight || "auto";
      } else {
        const img = document.createElement("img");
        img.src = item.url;
        img.alt = "";
        img.style.width  = item.savedWidth  || "200px";
        img.style.height = item.savedHeight || "auto";
        img.style.display = "block";
        wrapper.appendChild(img);
        wrapper.style.width  = item.savedWidth  || "200px";
        wrapper.style.height = item.savedHeight || "auto";
      }

      applyDecorLook(wrapper, item);

      // Remove button (top-right ×)
      const removeBtn = document.createElement("button");
      removeBtn.className = "decor-remove-btn";
      removeBtn.textContent = "×";
      removeBtn.title = "Remove";
      removeBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        decorRemoveItem(item.id);
      });
      wrapper.appendChild(removeBtn);

      // Resize handle (bottom-right ↘)
      const resizeHandle = document.createElement("div");
      resizeHandle.className = "decor-resize-handle";
      wrapper.appendChild(resizeHandle);

      // Drag logic (pointer events on wrapper)
      let dragActive = false;
      let dragOX = 0, dragOY = 0;
      wrapper.addEventListener("pointerdown", (e) => {
        if (!decorLayer.classList.contains("edit-mode")) return;
        if (e.target === removeBtn || e.target === resizeHandle) return;
        dragActive = true;
        dragOX = e.clientX - wrapper.getBoundingClientRect().left;
        dragOY = e.clientY - wrapper.getBoundingClientRect().top;
        wrapper.setPointerCapture(e.pointerId);
        e.stopPropagation();
      });
      wrapper.addEventListener("pointermove", (e) => {
        if (!dragActive) return;
        const parent = decorLayer.getBoundingClientRect();
        const x = e.clientX - parent.left - dragOX;
        const y = e.clientY - parent.top  - dragOY;
        wrapper.style.left = x + "px";
        wrapper.style.top  = y + "px";
      });
      wrapper.addEventListener("pointerup", () => { dragActive = false; });

      // Resize logic
      let resizeActive = false;
      let resStartX = 0, resStartY = 0, resStartW = 0, resStartH = 0;
      resizeHandle.addEventListener("pointerdown", (e) => {
        if (!decorLayer.classList.contains("edit-mode")) return;
        resizeActive = true;
        resStartX = e.clientX;
        resStartY = e.clientY;
        const rect = wrapper.getBoundingClientRect();
        resStartW = rect.width;
        resStartH = rect.height;
        resizeHandle.setPointerCapture(e.pointerId);
        e.stopPropagation();
      });
      resizeHandle.addEventListener("pointermove", (e) => {
        if (!resizeActive) return;
        const dx = e.clientX - resStartX;
        const dy = e.clientY - resStartY;
        // Scale proportionally using dx (simpler UX)
        const scale = Math.max(0.1, (resStartW + dx) / resStartW);
        const newW = Math.max(40, resStartW + dx);
        const newH = Math.max(20, resStartH + dy);
        // For text just scale font size
        if (item.type === "text") {
          const base = Number(item.size) || 32;
          const textEl = wrapper.querySelector(".decor-text");
          if (textEl) textEl.style.fontSize = Math.max(8, Math.round(base * scale)) + "px";
        } else {
          wrapper.style.width  = newW + "px";
          wrapper.style.height = newH + "px";
          const media = wrapper.querySelector("img, video");
          if (media) {
            media.style.width  = newW + "px";
            media.style.height = newH + "px";
          }
        }
      });
      resizeHandle.addEventListener("pointerup", () => { resizeActive = false; });

      return wrapper;
    }

    window.decorAddItem = function decorAddItem(item) {
      if (!item || !item.id) return;
      if (decorItems[item.id]) return; // already added
      decorItems[item.id] = item;
      const el = makeDecorEl(item);
      decorLayer.appendChild(el);
    };

    /* The host page stores decorate media on the device, so it needs to know
       when an item goes away in order to free the blob. Without this hook a
       deleted video keeps occupying disk forever. */
    function notifyRemoved(id) {
      if (typeof window.decorOnRemove !== "function") return;
      try { window.decorOnRemove(id); } catch (e) { /* never block removal */ }
    }

    window.decorRemoveItem = function decorRemoveItem(id) {
      delete decorItems[id];
      const el = decorLayer.querySelector(`[data-decor-id="${CSS.escape(id)}"]`);
      if (el) el.remove();
      notifyRemoved(id);
    };

    window.decorClearAll = function decorClearAll() {
      const ids = Object.keys(decorItems);
      ids.forEach((k) => delete decorItems[k]);
      decorLayer.innerHTML = "";
      ids.forEach(notifyRemoved);
    };

    /* Change a live item's animation without rebuilding it, so its position
       and font size survive. Stored on the item too, so decorGetAllState
       persists it with the layout. */
    window.decorSetAnim = function decorSetAnim(id, anim) {
      const item = decorItems[id];
      if (!item) return;
      item.anim = anim;
      const el = decorLayer.querySelector('[data-decor-id="' + CSS.escape(id) + '"]');
      if (el) applyDecorAnim(el, item);
    };

    /* Restyle a live item in place, so its position and size survive while
       the user drags a slider in mode 2. Stored on the item too, so
       decorGetAllState persists it with the layout. */
    window.decorSetLook = function decorSetLook(id, patch) {
      const item = decorItems[id];
      if (!item || !patch) return;
      if (patch.opacity !== undefined) item.opacity = patch.opacity;
      if (patch.color !== undefined) item.color = patch.color;
      if (patch.speed !== undefined) {
        const sp = Number(patch.speed);
        item.speed = Number.isFinite(sp) && sp > 0 ? Math.min(4, Math.max(0.1, sp)) : 1;
      }
      if (patch.fadeTop !== undefined) {
        const ft = Number(patch.fadeTop);
        item.fadeTop = Number.isFinite(ft) ? Math.min(100, Math.max(0, ft)) : 50;
      }
      const el = decorLayer.querySelector('[data-decor-id="' + CSS.escape(id) + '"]');
      if (!el) return;
      if (patch.width) { item.savedWidth = patch.width; el.style.width = patch.width; }
      if (patch.height) { item.savedHeight = patch.height; el.style.height = patch.height; }
      /* Size as a percentage of the item's ORIGINAL size. The base is captured
         once, so dragging the slider repeatedly scales from that rather than
         compounding on the last value. */
      if (patch.scalePct) {
        if (!item._baseW || !item._baseH) {
          /* Prefer the size the item was created with. getBoundingClientRect
             reads 0 for anything not laid out yet — a hidden decor layer, or a
             slider moved before first paint — which would collapse the item to
             0px. Measurement is only the fallback. */
          const px = (v) => { const n = parseFloat(v); return Number.isFinite(n) && n > 0 ? n : 0; };
          const cur = Number(item.scalePct) || 100;
          let bw = px(item.savedWidth), bh = px(item.savedHeight);
          if (!bw || !bh) {
            const r = el.getBoundingClientRect();
            bw = bw || r.width;
            bh = bh || r.height;
          }
          if (!bw || !bh) return;          // nothing reliable to scale from
          item._baseW = bw / (cur / 100);
          item._baseH = bh / (cur / 100);
        }
        const pct = Math.min(400, Math.max(10, Number(patch.scalePct)));
        item.scalePct = pct;
        if (item.type === "text") {
          const textEl = el.querySelector(".decor-text");
          const base = Number(item.size) || 32;
          if (textEl) textEl.style.fontSize = Math.max(8, Math.round(base * pct / 100)) + "px";
        } else {
          el.style.width  = Math.round(item._baseW * pct / 100) + "px";
          el.style.height = Math.round(item._baseH * pct / 100) + "px";
          item.savedWidth  = el.style.width;
          item.savedHeight = el.style.height;
        }
      }
      applyDecorLook(el, item);
    };

    /* Every decoration, newest first — mode 2 lists them so a specific one can
       be resized or recoloured. */
    window.decorListItems = function decorListItems() {
      return Object.values(decorItems).map(function (i) {
        return { id: i.id, type: i.type, text: i.text || "", color: i.color || "", opacity: i.opacity };
      }).reverse();
    };

    window.decorSetEditMode = function decorSetEditMode(enabled) {
      decorLayer.classList.toggle("edit-mode", !!enabled);
      decorLayer.setAttribute("aria-hidden", enabled ? "false" : "true");
    };

    // Returns a serialisable snapshot of all items including current DOM position & size
    window.decorGetAllState = function decorGetAllState() {
      return Object.values(decorItems).map(function(item) {
        const el = decorLayer.querySelector('[data-decor-id="' + CSS.escape(item.id) + '"]');
        const state = Object.assign({}, item);
        if (el) {
          state.savedLeft   = el.style.left;
          state.savedTop    = el.style.top;
          state.savedWidth  = el.style.width;
          state.savedHeight = el.style.height;
          if (item.type === 'text') {
            const textEl = el.querySelector('.decor-text');
            if (textEl) state.savedFontSize = textEl.style.fontSize;
          }
        }
        return state;
      });
    };
  })();

  // Namespaced handle for the gradually-modularized front-end.
  window.App.decor = {
    addItem:     window.decorAddItem,
    removeItem:  window.decorRemoveItem,
    clearAll:    window.decorClearAll,
    setEditMode: window.decorSetEditMode,
    setAnim:     window.decorSetAnim,
    setLook:     window.decorSetLook,
    listItems:   window.decorListItems,
    getAllState: window.decorGetAllState,
  };
})();
