// Twilight – LED-Vorschau (eigenes Fenster)
// Zeigt die Streifen wie echte LEDs und lässt sie frei aufstellen. Das ist NUR die Ansicht:
// Der Effekt läuft auf jedem Streifen genau so wie im Mapping (wie an den echten LEDs), egal wo er hier liegt.
// Die Aufbauten werden im Projekt gespeichert (state.preview) und per eigener Nachricht an den Server geschickt.
(function () {
  'use strict';
  const E = window.Engine;
  const $ = (s) => document.querySelector(s);
  const canvas = $('#pv'), ctx = canvas.getContext('2d');
  const ITEM_SIZE = 9; // Radius eines Spots in cm

  let state = null, map = null, objs = [], preview = null;
  let identifyId = null, flash = null;
  const renderer = new E.Renderer();
  const view = { scale: 2, ox: 0, oy: 0, w: 0, h: 0 };
  let needFit = true, selId = null, hoverId = null, hoverRing = false, drag = null;

  // ---------- Verbindung ----------
  let ws = null, connected = false;
  function connect() {
    try { ws = new WebSocket((location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + '/ws'); }
    catch { return setTimeout(connect, 2000); }
    ws.onopen = () => { connected = true; setConn(); };
    ws.onclose = () => { connected = false; setConn(); setTimeout(connect, 2000); };
    ws.onmessage = (ev) => {
      let m; try { m = JSON.parse(ev.data); } catch { return; }
      if (m.type === 'state') {
        const keepLocal = preview && (drag || saveTimer); // eigene, noch nicht gesendete Änderung nicht überschreiben
        state = E.normalizeState(m.state);
        if (keepLocal) state.preview = preview; else preview = state.preview;
        rebuild();
      } else if (m.type === 'live' && state) {
        E.applyLivePatch(state, m.patch);
        state.live = E.normalizeState({ live: state.live }).live;
      } else if (m.type === 'preview' && state) {
        if (drag || saveTimer) return;
        const old = preview && preview.active;
        preview = state.preview = E.normalizePreview(m.preview);
        if (old !== preview.active) needFit = true;
        renderBar(); rebuild();
      } else if (m.type === 'flash') flash = m.flash;
      else if (m.type === 'identify') identifyId = m.id;
    };
  }
  function setConn() {
    const el = $('#conn');
    el.textContent = connected ? (state ? `Projekt: ${state.project.name}` : 'verbunden') : 'keine Verbindung zu Twilight';
    el.classList.toggle('off', !connected);
  }
  let saveTimer = null;
  function save() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      saveTimer = null;
      if (connected) ws.send(JSON.stringify({ type: 'preview', preview }));
    }, 150);
  }

  // ---------- Aufbau ----------
  const layout = () => preview.layouts.find((l) => l.id === preview.active) || preview.layouts[0];

  // Objekte = Streifen (und Plug-in-Geräte wie Spots), jeweils mit ihren Pixeln in Mapping-Koordinaten
  function rebuild() {
    if (!state) return;
    map = E.buildMap(state);
    objs = [];
    state.fixtures.forEach((f, fi) => {
      const start = map.starts[fi], idx = [];
      for (let i = 0; i < f.pixels; i++) idx.push(start + i);
      objs.push(makeObj(f.id, f.name, idx, Math.max(0.1, f.pitch), false));
    });
    for (const it of map.items || []) objs.push(makeObj(it.key, '', [it.gid], ITEM_SIZE, true));
    setConn();
    renderBar();
  }
  function makeObj(id, name, idx, pitch, item) {
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const k of idx) { const p = map.pixels[k]; minX = Math.min(minX, p.x); maxX = Math.max(maxX, p.x); minY = Math.min(minY, p.y); maxY = Math.max(maxY, p.y); }
    const cx = (minX + maxX) / 2, cy = (minY + maxY) / 2;
    return { id, name, idx, pitch, item, cx, cy, pts: new Float32Array(idx.length * 2) };
  }
  const placeOf = (o) => layout().place[o.id] || { x: o.cx, y: o.cy, a: 0 };
  // Pixel-Positionen eines Objekts im aktuellen Aufbau berechnen
  function placePoints(o) {
    const pl = placeOf(o), r = (pl.a * Math.PI) / 180, c = Math.cos(r), s = Math.sin(r);
    o.idx.forEach((k, j) => {
      const p = map.pixels[k], dx = p.x - o.cx, dy = p.y - o.cy;
      o.pts[j * 2] = pl.x + dx * c - dy * s;
      o.pts[j * 2 + 1] = pl.y + dx * s + dy * c;
    });
    o.place = pl;
  }
  function setPlace(o, pl) {
    layout().place[o.id] = { x: Math.round(pl.x * 10) / 10, y: Math.round(pl.y * 10) / 10, a: Math.round((((pl.a % 360) + 360) % 360) * 10) / 10 };
    save();
  }

  // ---------- Leiste ----------
  function renderBar() {
    if (!preview) return;
    const sel = $('#layout');
    sel.innerHTML = preview.layouts.map((l) => `<option value="${l.id}">${l.name.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]))}</option>`).join('');
    sel.value = preview.active;
    $('#layoutDelete').disabled = preview.layouts.length < 2;
    $('#diffuse').checked = preview.diffuse;
    if (document.activeElement !== $('#glow')) $('#glow').value = preview.glow;
    if (document.activeElement !== $('#size')) $('#size').value = preview.size;
  }
  $('#layout').onchange = (e) => { preview.active = e.target.value; needFit = true; save(); renderBar(); };
  $('#layoutNew').onclick = () => {
    const name = prompt('Name für den neuen Aufbau:', `Aufbau ${preview.layouts.length + 1}`);
    if (name === null) return;
    const l = { id: E.newId(), name: name.trim().slice(0, 40) || `Aufbau ${preview.layouts.length + 1}`, place: {} };
    preview.layouts.push(l); preview.active = l.id; needFit = true; save(); renderBar();
  };
  $('#layoutRename').onclick = () => {
    const l = layout(), name = prompt('Neuer Name:', l.name);
    if (name && name.trim()) { l.name = name.trim().slice(0, 40); save(); renderBar(); }
  };
  $('#layoutDelete').onclick = () => {
    if (preview.layouts.length < 2) return;
    const l = layout();
    if (!confirm(`Aufbau „${l.name}“ löschen?`)) return;
    preview.layouts = preview.layouts.filter((x) => x !== l);
    preview.active = preview.layouts[0].id; needFit = true; save(); renderBar();
  };
  $('#layoutReset').onclick = () => {
    if (Object.keys(layout().place).length && !confirm('Alle Streifen wieder so legen wie im Mapping?')) return;
    layout().place = {}; needFit = true; save();
  };
  $('#diffuse').onchange = (e) => { preview.diffuse = e.target.checked; save(); };
  $('#glow').oninput = (e) => { preview.glow = Number(e.target.value); save(); };
  $('#size').oninput = (e) => { preview.size = Number(e.target.value); save(); };
  $('#fit').onclick = () => fit();

  // ---------- Ansicht ----------
  const sx = (x) => view.ox + x * view.scale, sy = (y) => view.oy + y * view.scale;
  const toWorld = (px, py) => [(px - view.ox) / view.scale, (py - view.oy) / view.scale];
  function resize() {
    const r = canvas.getBoundingClientRect(), dpr = window.devicePixelRatio || 1;
    view.w = r.width; view.h = r.height;
    canvas.width = Math.round(r.width * dpr); canvas.height = Math.round(r.height * dpr);
  }
  function fit() {
    if (!objs.length) return;
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const o of objs) {
      placePoints(o);
      const pad = o.item ? ITEM_SIZE * 2 : o.pitch * 2;
      for (let j = 0; j < o.idx.length; j++) {
        minX = Math.min(minX, o.pts[j * 2] - pad); maxX = Math.max(maxX, o.pts[j * 2] + pad);
        minY = Math.min(minY, o.pts[j * 2 + 1] - pad); maxY = Math.max(maxY, o.pts[j * 2 + 1] + pad);
      }
    }
    const w = Math.max(10, maxX - minX), h = Math.max(10, maxY - minY);
    view.scale = Math.min((view.w - 60) / w, (view.h - 60) / h);
    view.ox = view.w / 2 - ((minX + maxX) / 2) * view.scale;
    view.oy = view.h / 2 - ((minY + maxY) / 2) * view.scale;
    needFit = false;
  }

  // ---------- Zeichnen ----------
  // Echte LEDs: helle Mitte (bei voller Helligkeit fast weiß), darum ein weicher Lichtschein.
  function draw(colors) {
    const dpr = window.devicePixelRatio || 1;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.globalCompositeOperation = 'source-over';
    ctx.fillStyle = '#050505';
    ctx.fillRect(0, 0, view.w, view.h);
    if (!state) return;
    const master = E.outLevel(state), glow = preview.glow, size = preview.size;
    for (const o of objs) placePoints(o);

    // Träger (Platine) der Streifen, ganz schwach
    ctx.lineCap = 'round'; ctx.lineJoin = 'round';
    for (const o of objs) {
      if (o.item || o.idx.length < 2) continue;
      const hot = o.id === selId || o.id === hoverId;
      ctx.strokeStyle = hot ? 'rgba(227,168,115,0.5)' : 'rgba(255,255,255,0.07)';
      ctx.lineWidth = Math.max(2, o.pitch * view.scale * (preview.diffuse ? 1.4 : 0.9)) * (preview.diffuse ? size : 1);
      ctx.beginPath();
      let prevSeg = null;
      o.idx.forEach((k, j) => {
        const x = sx(o.pts[j * 2]), y = sy(o.pts[j * 2 + 1]), seg = map.pixels[k].seg;
        if (seg !== prevSeg) ctx.moveTo(x, y); else ctx.lineTo(x, y);
        prevSeg = seg;
      });
      ctx.stroke();
    }

    ctx.globalCompositeOperation = 'lighter';
    for (const o of objs) {
      const base = o.item ? ITEM_SIZE * view.scale : o.pitch * view.scale;
      const r = Math.max(o.item ? 6 : 0.9, Math.min(o.item ? 40 : 7, base * (o.item ? 1 : 0.28))) * size;
      for (let j = 0; j < o.idx.length; j++) {
        const k = o.idx[j] * 3, p = map.pixels[o.idx[j]];
        if (p.off) continue;
        const cr = colors[k] * master, cg = colors[k + 1] * master, cb = colors[k + 2] * master;
        const lit = Math.max(cr, cg, cb);
        if (lit < 0.01) continue;
        const x = sx(o.pts[j * 2]), y = sy(o.pts[j * 2 + 1]);
        if (x < -80 || y < -80 || x > view.w + 80 || y > view.h + 80) continue;
        const R = Math.round(cr * 255), G = Math.round(cg * 255), B = Math.round(cb * 255);
        if (preview.diffuse && !o.item && o.idx.length > 1) continue; // Diffusor: wird unten am Stück gezeichnet
        // Lichtschein (drei weiche Ringe übereinander)
        if (glow > 0) {
          for (const [f, a] of [[o.item ? 4 : 7, 0.035], [o.item ? 2.4 : 3.6, 0.08], [o.item ? 1.5 : 2, 0.18]]) {
            ctx.fillStyle = `rgba(${R},${G},${B},${a * glow * (0.4 + 0.6 * lit)})`;
            ctx.beginPath(); ctx.arc(x, y, r * f, 0, Math.PI * 2); ctx.fill();
          }
        }
        // helle Mitte: je heller, desto weißer (wie eine echte, übersteuerte LED)
        const wht = 0.45 * lit * lit;
        ctx.fillStyle = `rgb(${Math.round(R + (255 - R) * wht)},${Math.round(G + (255 - G) * wht)},${Math.round(B + (255 - B) * wht)})`;
        ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fill();
      }
    }
    ctx.globalCompositeOperation = 'source-over';
    if (preview.diffuse) drawDiffuse(colors, master, glow, size);
    ctx.lineCap = 'round';

    // ausgeschaltete LEDs als dunkle Punkte (nur wenn man nah genug dran ist)
    if (!preview.diffuse) {
      ctx.fillStyle = 'rgba(255,255,255,0.06)';
      for (const o of objs) {
        if (o.item) continue;
        const r = Math.max(0.9, Math.min(7, o.pitch * view.scale * 0.28)) * size;
        if (r < 1.2) continue;
        for (let j = 0; j < o.idx.length; j++) {
          const k = o.idx[j] * 3;
          if (Math.max(colors[k], colors[k + 1], colors[k + 2]) * master >= 0.01) continue;
          ctx.beginPath(); ctx.arc(sx(o.pts[j * 2]), sy(o.pts[j * 2 + 1]), r, 0, Math.PI * 2); ctx.fill();
        }
      }
    }
    // Spots: Gehäuse-Ring
    for (const o of objs) {
      if (!o.item) continue;
      const r = Math.max(6, Math.min(40, ITEM_SIZE * view.scale)) * size;
      ctx.strokeStyle = o.id === selId || o.id === hoverId ? 'rgba(227,168,115,0.7)' : 'rgba(255,255,255,0.15)';
      ctx.lineWidth = 1.5;
      ctx.beginPath(); ctx.arc(sx(o.pts[0]), sy(o.pts[1]), r + 3, 0, Math.PI * 2); ctx.stroke();
    }
    // Dreh-Griff am Streifenende und Name des Streifens unter der Maus
    const ho = objs.find((o) => o.id === (drag ? drag.o.id : hoverId || selId));
    if (ho && !ho.item && ho.idx.length > 1) {
      const [hx, hy] = ringPos(ho);
      ctx.strokeStyle = drag && drag.mode === 'rotate' || hoverRing ? '#fff' : 'rgba(227,168,115,0.9)';
      ctx.lineWidth = 1.5;
      ctx.beginPath(); ctx.arc(hx, hy, 7, 0, Math.PI * 2); ctx.stroke();
      ctx.fillStyle = 'rgba(255,255,255,0.75)';
      ctx.font = '11px -apple-system, BlinkMacSystemFont, sans-serif';
      ctx.textBaseline = 'bottom';
      const label = ho.name + (ho.place.a ? ` · ${Math.round(ho.place.a)}°` : '');
      ctx.fillText(label, sx(ho.pts[0]) + 6, sy(ho.pts[1]) - 10);
    }
    if (state.blackout) {
      ctx.fillStyle = '#e0796b'; ctx.font = '500 12px -apple-system, BlinkMacSystemFont, sans-serif'; ctx.textBaseline = 'top';
      ctx.fillText('Blackout', view.w - 76, 12);
    }
    if (!objs.length) {
      ctx.fillStyle = 'rgba(255,255,255,0.4)'; ctx.font = '13px -apple-system, BlinkMacSystemFont, sans-serif'; ctx.textBaseline = 'middle';
      ctx.fillText(connected ? 'Noch keine Streifen im Mapping.' : 'Warte auf Twilight …', 20, view.h / 2);
    }
  }
  // Diffusor: Farben laufen zwischen den Pixeln ineinander (Verlauf), dazu ein weichgezeichneter Schein
  const band = document.createElement('canvas'), bctx = band.getContext('2d');
  const canBlur = typeof bctx.filter === 'string';
  function drawDiffuse(colors, master, glow, size) {
    const dpr = window.devicePixelRatio || 1;
    if (band.width !== canvas.width || band.height !== canvas.height) { band.width = canvas.width; band.height = canvas.height; }
    bctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    bctx.clearRect(0, 0, view.w, view.h);
    bctx.lineCap = 'round';
    const rgb = (k) => [colors[k] * master * 255, colors[k + 1] * master * 255, colors[k + 2] * master * 255];
    let maxW = 3;
    for (const o of objs) {
      if (o.item || o.idx.length < 2) continue;
      const w = Math.max(2.5, o.pitch * view.scale * 0.9) * size;
      maxW = Math.max(maxW, w);
      bctx.lineWidth = w;
      for (let j = 0; j + 1 < o.idx.length; j++) {
        const p0 = map.pixels[o.idx[j]], p1 = map.pixels[o.idx[j + 1]];
        if (p0.seg !== p1.seg || p0.off || p1.off) continue;
        const c0 = rgb(o.idx[j] * 3), c1 = rgb(o.idx[j + 1] * 3);
        if (Math.max(...c0, ...c1) < 2) continue;
        const x0 = sx(o.pts[j * 2]), y0 = sy(o.pts[j * 2 + 1]), x1 = sx(o.pts[j * 2 + 2]), y1 = sy(o.pts[j * 2 + 3]);
        const g = bctx.createLinearGradient(x0, y0, x1, y1);
        g.addColorStop(0, `rgb(${c0[0] | 0},${c0[1] | 0},${c0[2] | 0})`);
        g.addColorStop(1, `rgb(${c1[0] | 0},${c1[1] | 0},${c1[2] | 0})`);
        bctx.strokeStyle = g;
        bctx.beginPath(); bctx.moveTo(x0, y0); bctx.lineTo(x1, y1); bctx.stroke();
      }
    }
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalCompositeOperation = 'lighter';
    if (canBlur && glow > 0) {
      // zwei weiche Schichten: breit und schwach, schmal und stärker
      ctx.globalAlpha = 0.55 * glow; ctx.filter = `blur(${Math.round(maxW * 3 * dpr)}px)`; ctx.drawImage(band, 0, 0);
      ctx.globalAlpha = 0.8 * glow; ctx.filter = `blur(${Math.round(maxW * 1.1 * dpr)}px)`; ctx.drawImage(band, 0, 0);
      ctx.filter = 'none';
    }
    ctx.globalAlpha = 1;
    ctx.drawImage(band, 0, 0);
    ctx.restore();
  }

  // Dreh-Griff: etwas hinter dem letzten Pixel, in Verlängerung des Streifens
  function ringPos(o) {
    const n = o.idx.length;
    const x1 = sx(o.pts[(n - 1) * 2]), y1 = sy(o.pts[(n - 1) * 2 + 1]);
    const x0 = sx(o.pts[(n - 2) * 2]), y0 = sy(o.pts[(n - 2) * 2 + 1]);
    const d = Math.hypot(x1 - x0, y1 - y0) || 1;
    return [x1 + ((x1 - x0) / d) * 16, y1 + ((y1 - y0) / d) * 16];
  }

  // ---------- Maus ----------
  const localPos = (e) => { const r = canvas.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };
  function hit(px, py) {
    const cur = objs.find((o) => o.id === (hoverId || selId));
    if (cur && !cur.item && cur.idx.length > 1) {
      const [hx, hy] = ringPos(cur);
      if (Math.hypot(px - hx, py - hy) < 10) return { o: cur, mode: 'rotate' };
    }
    let best = null;
    for (const o of objs) {
      const thr = o.item ? Math.max(10, ITEM_SIZE * view.scale * preview.size + 4) : Math.max(9, o.pitch * view.scale);
      for (let j = 0; j < o.idx.length; j++) {
        const d = Math.hypot(px - sx(o.pts[j * 2]), py - sy(o.pts[j * 2 + 1]));
        if (d < thr && (!best || d < best.d)) best = { o, mode: 'move', d };
      }
      // auch zwischen zwei Pixeln treffen (bei großem Pixelabstand)
      for (let j = 1; j < o.idx.length && !o.item; j++) {
        const ax = sx(o.pts[(j - 1) * 2]), ay = sy(o.pts[(j - 1) * 2 + 1]), bx = sx(o.pts[j * 2]), by = sy(o.pts[j * 2 + 1]);
        const L2 = (bx - ax) ** 2 + (by - ay) ** 2 || 1, t = Math.max(0, Math.min(1, ((px - ax) * (bx - ax) + (py - ay) * (by - ay)) / L2));
        const d = Math.hypot(px - (ax + t * (bx - ax)), py - (ay + t * (by - ay)));
        if (d < thr && (!best || d < best.d)) best = { o, mode: 'move', d };
      }
    }
    return best;
  }
  canvas.addEventListener('pointerdown', (e) => {
    if (!state) return;
    const [px, py] = localPos(e);
    canvas.setPointerCapture(e.pointerId);
    const h = e.button === 0 ? hit(px, py) : null;
    if (!h) { drag = { mode: 'pan', px, py, ox: view.ox, oy: view.oy }; canvas.style.cursor = 'grabbing'; return; }
    selId = h.o.id;
    const pl = placeOf(h.o);
    drag = { mode: h.mode, o: h.o, start: toWorld(px, py), orig: { ...pl }, moved: false };
    if (h.mode === 'rotate') drag.a0 = Math.atan2(py - sy(pl.y), px - sx(pl.x));
    canvas.style.cursor = 'grabbing';
  });
  canvas.addEventListener('pointermove', (e) => {
    const [px, py] = localPos(e);
    if (!drag) {
      const h = state ? hit(px, py) : null;
      hoverId = h ? h.o.id : null; hoverRing = !!h && h.mode === 'rotate';
      canvas.style.cursor = h ? (h.mode === 'rotate' ? 'alias' : 'grab') : 'default';
      return;
    }
    if (drag.mode === 'pan') { view.ox = drag.ox + px - drag.px; view.oy = drag.oy + py - drag.py; return; }
    const o = drag.o, pl = drag.orig;
    if (drag.mode === 'move') {
      const [wx, wy] = toWorld(px, py);
      setPlace(o, { x: pl.x + wx - drag.start[0], y: pl.y + wy - drag.start[1], a: pl.a });
    } else {
      let a = pl.a + ((Math.atan2(py - sy(pl.y), px - sx(pl.x)) - drag.a0) * 180) / Math.PI;
      if (e.shiftKey) a = Math.round(a / 15) * 15;
      setPlace(o, { x: pl.x, y: pl.y, a });
    }
    drag.moved = true;
  });
  const endDrag = () => { drag = null; canvas.style.cursor = 'default'; };
  canvas.addEventListener('pointerup', endDrag);
  canvas.addEventListener('pointercancel', endDrag);
  canvas.addEventListener('pointerleave', () => { if (!drag) { hoverId = null; hoverRing = false; } });
  // Doppelklick: Streifen wieder wie im Mapping hinlegen
  canvas.addEventListener('dblclick', (e) => {
    const [px, py] = localPos(e);
    const h = hit(px, py);
    if (!h) return;
    delete layout().place[h.o.id];
    save();
  });
  canvas.addEventListener('wheel', (e) => {
    e.preventDefault();
    const [px, py] = localPos(e);
    let dy = e.deltaY; if (e.deltaMode === 1) dy *= 16;
    const f = Math.exp(-Math.max(-40, Math.min(40, dy)) * 0.006);
    const [wx, wy] = toWorld(px, py);
    view.scale = Math.max(0.05, Math.min(200, view.scale * f));
    view.ox = px - wx * view.scale; view.oy = py - wy * view.scale;
  }, { passive: false });
  window.addEventListener('keydown', (e) => {
    if (/^(INPUT|SELECT|TEXTAREA)$/.test(document.activeElement.tagName) && document.activeElement.type !== 'range' && document.activeElement.type !== 'checkbox') return;
    if (e.key === 'f' || e.key === 'F') { fit(); return; }
    const o = objs.find((x) => x.id === selId);
    if (!o) return;
    const st = e.shiftKey ? 10 : 1, pl = placeOf(o);
    const mv = { ArrowLeft: [-st, 0], ArrowRight: [st, 0], ArrowUp: [0, -st], ArrowDown: [0, st] }[e.key];
    if (mv) { e.preventDefault(); setPlace(o, { x: pl.x + mv[0], y: pl.y + mv[1], a: pl.a }); }
    else if (e.key === 'r' || e.key === 'R') setPlace(o, { ...pl, a: pl.a + (e.shiftKey ? -15 : 15) });
  });

  // ---------- Schleife ----------
  let last = performance.now();
  function frame(t) {
    const dt = Math.min(0.1, (t - last) / 1000); last = t;
    if (view.w !== canvas.getBoundingClientRect().width || view.h !== canvas.getBoundingClientRect().height) { resize(); }
    if (state && map) {
      if (needFit && objs.length) { for (const o of objs) placePoints(o); fit(); }
      const colors = renderer.stepFlash(state, map, dt, identifyId, Date.now(), flash);
      draw(colors);
    } else draw(null);
    requestAnimationFrame(frame);
  }
  window.addEventListener('resize', resize);
  resize();
  connect();
  requestAnimationFrame(frame);
})();
