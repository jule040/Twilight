// Twilight – Handy-Fernbedienung
// Zeigt Effekt-Pools, Looks (Presets) und Flash-Presets als große Kacheln mit Live-Vorschau.
// Das Handy schickt nur Befehle ("spiel dieses Preset", "Helligkeit 60 %") – rechnen und senden tut der Computer.
(function () {
  'use strict';
  const E = window.Engine;
  const $ = (s) => document.querySelector(s);
  const PIN_KEY = 'twilight-remote-pin';

  // Looks sortieren / filtern (wird auf dem Handy gemerkt)
  const VIEW_KEY = 'twilight-remote-view2';
  let lookView = { sort: 'new', tags: [] };
  try { const v = JSON.parse(localStorage.getItem(VIEW_KEY)); if (v && typeof v === 'object') lookView = { sort: ['new', 'name', 'tags'].includes(v.sort) ? v.sort : 'new', tags: Array.isArray(v.tags) ? v.tags.map(String) : [] }; } catch {}
  $('#lookSort').addEventListener('change', (e) => { lookView.sort = e.target.value; saveView(); render(); });
  const saveView = () => { try { localStorage.setItem(VIEW_KEY, JSON.stringify(lookView)); } catch {} };
  let state = null, flashNow = null, ws = null, connected = false, pin = '', canEdit = false;
  try { pin = localStorage.getItem(PIN_KEY) || ''; } catch {}

  // ---------- Verbindung ----------
  function showLogin(msg) {
    $('#app').classList.add('hidden');
    $('#login').classList.remove('hidden');
    $('#loginErr').textContent = msg || '';
    $('#pin').value = '';
  }
  function connect() {
    if (!pin) return showLogin();
    const proto = location.protocol === 'https:' ? 'wss' : 'ws';
    ws = new WebSocket(`${proto}://${location.host}/ws?pin=${encodeURIComponent(pin)}`);
    let authed = false;
    ws.onmessage = (ev) => {
      let m; try { m = JSON.parse(ev.data); } catch { return; }
      if (m.type === 'auth') {
        if (!m.ok) {
          authed = false;
          try { localStorage.removeItem(PIN_KEY); } catch {}
          pin = '';
          return showLogin(m.reason === 'off' ? 'Die Fernbedienung ist am Computer gerade ausgeschaltet.' : 'Falscher PIN.');
        }
        authed = true; connected = true;
        $('#login').classList.add('hidden');
        $('#app').classList.remove('hidden');
        renderDot();
        return;
      }
      if (m.type === 'state') { state = E.normalizeState(m.state); render(); }
      else if (m.type === 'live' && state) { E.applyLivePatch(state, m.patch); render(); }
      else if (m.type === 'flash') { flashNow = m.flash; markFlash(); }
      else if (m.type === 'status') { sending = !!m.sending; renderDot(); }
      else if (m.type === 'remoteConfig') { canEdit = m.edit === true; render(); } // ältere Server kennen "anpassen" nicht
    };
    ws.onclose = () => {
      connected = false; renderDot();
      if (pin && authed) setTimeout(connect, 1500); // Verbindung kurz weg: neu verbinden
    };
  }
  let sending = false;
  const renderDot = () => { $('#dot').className = 'dot ' + (!connected ? 'err' : sending ? 'ok' : ''); };
  const send = (m) => { if (connected && ws.readyState === 1) ws.send(JSON.stringify(m)); };
  const cmd = (c, extra) => send({ type: 'remote', cmd: c, ...extra });

  $('#loginBtn').onclick = () => {
    const v = $('#pin').value.replace(/\D/g, '');
    if (v.length < 4) { $('#loginErr').textContent = 'Der PIN hat 4 bis 8 Ziffern.'; return; }
    pin = v;
    try { localStorage.setItem(PIN_KEY, pin); } catch {}
    $('#loginErr').textContent = '';
    connect();
  };
  $('#pin').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('#loginBtn').click(); });
  $('#logout').onclick = () => {
    try { localStorage.removeItem(PIN_KEY); } catch {}
    pin = ''; if (ws) ws.close(); showLogin();
  };

  // ---------- Vorschau-Kacheln (wie die Clips am Computer) ----------
  const TW = 32, TH = 20;
  const thumbMap = (() => {
    const pixels = [];
    for (let y = 0; y < TH; y++) {
      for (let x = 0; x < TW; x++) {
        const nx = x / (TW - 1), ny = y / (TH - 1);
        pixels.push({ nx, ny, ax: (nx - 0.5) * 2, ay: (ny - 0.5) * 2 * (TH / TW), i: x, n: TW, f: y, gid: pixels.length });
      }
    }
    return { pixels, space: { w: 2, h: (2 * TH) / TW, half: 1 } };
  })();
  let thumbs = [];
  const visible = new Set();
  const io = 'IntersectionObserver' in window
    ? new IntersectionObserver((entries) => { for (const e of entries) { if (e.isIntersecting) visible.add(e.target); else visible.delete(e.target); } })
    : null;
  function makeTile(name, look, cls) {
    const el = document.createElement('button');
    el.className = 'tile ' + (cls || '');
    el.innerHTML = '<canvas></canvas><div class="name"></div>';
    el.querySelector('.name').textContent = name;
    const cv = el.querySelector('canvas');
    cv.width = TW; cv.height = TH;
    thumbs.push({ el, ctx: cv.getContext('2d'), img: new ImageData(TW, TH), renderer: new E.Renderer(), look });
    if (io) io.observe(el); else visible.add(el);
    return el;
  }
  const lookOf = (p) => () => p && ({ effect: p.effect, effectParams: { [p.effect]: p.params || {} }, stacks: { [p.effect]: p.stack || [] }, clock: state.clock });

  // ---------- Strobo, Nebel & Co. (Live-Knöpfe der Plug-ins) ----------
  // Gedrückt halten: Das Handy meldet alle 0,3 s „noch gedrückt“. Fällt das weg (Finger weg, WLAN weg), geht es aus.
  const plugHolds = new Map(); // "id:key" -> Intervall
  function plugHold(id, key, on, btn) {
    const k = id + ':' + key;
    if (on && !plugHolds.has(k)) {
      cmd('pluginHold', { id, key, on: true });
      plugHolds.set(k, setInterval(() => cmd('pluginHold', { id, key, on: true }), 300));
    } else if (!on && plugHolds.has(k)) {
      clearInterval(plugHolds.get(k)); plugHolds.delete(k);
      cmd('pluginHold', { id, key, on: false });
    }
    if (btn) btn.classList.toggle('on', on);
  }
  const releaseAllHolds = () => { for (const k of [...plugHolds.keys()]) { const i = k.indexOf(':'); plugHold(k.slice(0, i), k.slice(i + 1), false); } for (const b of document.querySelectorAll('#plugCtl .holds button')) b.classList.remove('on'); };
  document.addEventListener('visibilitychange', () => { if (document.visibilityState !== 'visible') releaseAllHolds(); });
  const esc = (t) => String(t).replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[ch]);
  const QUICK_COLORS = ['#ffffff', '#ff0000', '#ff7a00', '#ffe000', '#00ff40', '#00c8ff', '#0030ff', '#c000ff', '#ff0080'];
  let plugSig = '', plugSliders = [];
  function renderPlugCtl() {
    const box = $('#plugCtl');
    const list = (E.pluginList ? E.pluginList() : []).flatMap((pl) => (pl.controls || [])
      .filter((c) => !c.show || c.show(E.pluginData(state, pl.id))).map((c) => ({ pl, c })));
    box.classList.toggle('hidden', !list.length);
    const sig = list.map(({ pl, c }) => pl.id + ':' + c.key).join('|');
    if (sig !== plugSig) {
      plugSig = sig; plugSliders = [];
      releaseAllHolds();
      box.innerHTML = '';
      const holdsRow = document.createElement('div'); holdsRow.className = 'holds';
      for (const { pl, c } of list.filter((x) => x.c.type === 'hold')) {
        const b = document.createElement('button');
        b.textContent = c.label.toUpperCase();
        b.addEventListener('pointerdown', (e) => { e.preventDefault(); try { b.setPointerCapture(e.pointerId); } catch {} plugHold(pl.id, c.key, true, b); });
        const up = () => plugHold(pl.id, c.key, false, b);
        b.addEventListener('pointerup', up); b.addEventListener('pointercancel', up); b.addEventListener('lostpointercapture', up);
        b.addEventListener('contextmenu', (e) => e.preventDefault());
        holdsRow.appendChild(b);
      }
      if (holdsRow.children.length) box.appendChild(holdsRow);
      const holdLabel = (pl) => ((pl.controls || []).find((x) => x.type === 'hold') || {}).label || pl.name;
      for (const { pl, c } of list.filter((x) => x.c.type !== 'hold')) {
        const row = document.createElement('div'); row.className = 'row';
        row.innerHTML = `<span class="label">${esc(holdLabel(pl))}-${esc(c.label)}</span>`;
        if (c.type === 'range') {
          const sl = document.createElement('div'); sl.className = 'slider'; sl.innerHTML = '<div class="fill"></div><span></span>';
          row.appendChild(sl);
          const fmt = (v) => `${String(v).replace('.', ',')} ${c.unit || ''}`.trim();
          const ctl = makeSlider(sl, { min: c.min, max: c.max, step: c.step || 1 }, fmt, (v) => { E.pluginData(state, pl.id).settings[c.key] = v; cmd('pluginSet', { id: pl.id, key: c.key, value: v }); });
          plugSliders.push({ pl, c, ctl });
        } else if (c.type === 'color') {
          const chips = document.createElement('div'); chips.className = 'chips';
          for (const col of QUICK_COLORS) {
            const ch = document.createElement('button'); ch.className = 'chip'; ch.style.background = col; ch.dataset.col = col;
            ch.onclick = () => { E.pluginData(state, pl.id).settings[c.key] = col; cmd('pluginSet', { id: pl.id, key: c.key, value: col }); renderPlugCtl(); };
            chips.appendChild(ch);
          }
          const sw = document.createElement('label'); sw.className = 'sw'; sw.title = 'Eigene Farbe';
          sw.innerHTML = '<input type="color">';
          const inp = sw.querySelector('input');
          inp.addEventListener('input', () => { E.pluginData(state, pl.id).settings[c.key] = inp.value; sw.style.background = inp.value; cmd('pluginSet', { id: pl.id, key: c.key, value: inp.value }); });
          chips.appendChild(sw);
          chips.dataset.pl = pl.id; chips.dataset.key = c.key;
          row.appendChild(chips);
        }
        box.appendChild(row);
      }
    }
    for (const { pl, c, ctl } of plugSliders) ctl.show(E.pluginData(state, pl.id).settings[c.key]);
    for (const chips of box.querySelectorAll('.chips')) {
      const v = E.pluginData(state, chips.dataset.pl).settings[chips.dataset.key];
      let known = false;
      for (const ch of chips.querySelectorAll('.chip')) { const on = ch.dataset.col === v; ch.classList.toggle('sel', on); known = known || on; }
      const sw = chips.querySelector('.sw'); sw.classList.toggle('sel', !known); sw.style.background = known ? 'conic-gradient(red, yellow, lime, cyan, blue, magenta, red)' : v;
      if (document.activeElement !== sw.querySelector('input')) sw.querySelector('input').value = v;
    }
  }

  // ---------- Anzeige ----------
  let structureKey = '';
  function render() {
    if (!state) return;
    // Kacheln nur neu bauen, wenn sich Presets oder Pools geändert haben
    const key = JSON.stringify([state.presets.map((p) => [p.id, p.name, p.flash, p.tags]), state.pools.map((p) => [p.id, p.name]), lookView]);
    if (key !== structureKey) { structureKey = key; buildTiles(); }
    const live = state.live || {};
    const pool = live.poolId && state.pools.find((p) => p.id === live.poolId);
    const preset = live.presetId && state.presets.find((p) => p.id === live.presetId);
    $('#project').textContent = state.project ? state.project.name : '';
    $('#nowName').textContent = preset ? preset.name : (E.EFFECTS[state.effect] || {}).name || '–';
    $('#nowSub').textContent = pool ? `Effekt-Pool „${pool.name}“${live.nextAt ? ' · wechselt automatisch' : ''}` : preset ? 'Look' : 'Effekt';
    $('#poolCtl').classList.toggle('hidden', !pool);
    for (const t of document.querySelectorAll('#presets .tile')) t.classList.toggle('active', !pool && t.dataset.id === live.presetId);
    for (const t of document.querySelectorAll('#pools .tile')) t.classList.toggle('active', t.dataset.id === live.poolId);
    $('#blackout').classList.toggle('on', !!state.blackout);
    master.show(state.master);
    $('#xfadeRow').classList.toggle('hidden', !canEdit);
    xfade.show(state.xfade || 0);
    renderAdjust();
    if (document.activeElement !== $('#bpm')) $('#bpm').value = Math.round(state.clock.bpm);
    renderPlugCtl();
  }
  function buildTiles() {
    thumbs = [];
    if (io) io.disconnect();
    visible.clear();
    const looks = state.presets.filter((p) => !p.flash), flashes = state.presets.filter((p) => p.flash);
    const pb = $('#pools'), lb = $('#presets'), fb = $('#flashes');
    pb.innerHTML = ''; lb.innerHTML = ''; fb.innerHTML = '';
    for (const pool of state.pools) {
      const list = E.poolPresets(state, pool);
      const el = makeTile(pool.name, () => {
        const cur = (state.live.poolId === pool.id && list.find((x) => x.id === state.live.presetId)) || list[0];
        return cur ? lookOf(cur)() : { effect: 'solid', effectParams: { solid: { color1: '#000000' } }, clock: state.clock };
      });
      el.dataset.id = pool.id;
      el.onclick = () => { cmd('pool', { id: pool.id }); };
      pb.appendChild(el);
    }
    if (!state.pools.length) pb.innerHTML = '<div class="empty">Noch keine Effekt-Pools.</div>';
    const addLook = (p) => {
      const el = makeTile(p.name, lookOf(p));
      el.dataset.id = p.id;
      el.onclick = () => { cmd('preset', { id: p.id }); for (const t of lb.querySelectorAll('.tile')) t.classList.toggle('active', t.dataset.id === p.id); };
      lb.appendChild(el);
    };
    // Sortieren (Neueste / Name / Tags) und nach Tags filtern (mehrere = oder, keiner = alle)
    const tags = [...new Set(looks.flatMap((p) => p.tags))].sort((a, b) => a.localeCompare(b, 'de'));
    const sel = lookView.tags.filter((t) => tags.includes(t));
    const byName = (a, b) => a.name.localeCompare(b.name, 'de', { numeric: true });
    const fb2 = $('#lookFilter');
    $('#lookSortBox').classList.toggle('hidden', !looks.length);
    $('#lookSort').value = lookView.sort;
    fb2.classList.toggle('hidden', !tags.length);
    fb2.innerHTML = '';
    for (const t of tags) {
      const b = document.createElement('button');
      b.textContent = t;
      const on = sel.includes(t);
      b.classList.toggle('on', on);
      b.onclick = () => { lookView.tags = on ? sel.filter((x) => x !== t) : [...sel, t]; saveView(); render(); };
      fb2.appendChild(b);
    }
    const list = sel.length ? looks.filter((p) => p.tags.some((t) => sel.includes(t))) : looks.slice();
    const heading = (name) => { const h = document.createElement('div'); h.className = 'folder'; h.textContent = name; lb.appendChild(h); };
    if (lookView.sort === 'tags') {
      for (const t of (sel.length ? sel.slice().sort((a, b) => a.localeCompare(b, 'de')) : tags)) {
        const l = list.filter((p) => p.tags.includes(t)).sort(byName);
        if (l.length) { heading(t); l.forEach(addLook); }
      }
      const rest = list.filter((p) => !p.tags.length).sort(byName);
      if (rest.length) { heading('Ohne Tag'); rest.forEach(addLook); }
    } else if (lookView.sort === 'name') list.sort(byName).forEach(addLook);
    else list.reverse().forEach(addLook); // neueste zuerst
    if (!looks.length) lb.innerHTML = '<div class="empty">Noch keine Presets. Am Computer im Fenster „Effekt“ als Preset speichern.</div>';
    $('#flashSec').classList.toggle('hidden', !flashes.length);
    for (const p of flashes) {
      const el = makeTile(p.name, lookOf(p), 'flash');
      el.insertAdjacentHTML('beforeend', '<span class="badge">FLASH</span>');
      el.dataset.id = p.id;
      // gedrückt halten = Flash an, loslassen = aus
      const on = (e) => { e.preventDefault(); held = p.id; send({ type: 'flash', id: p.id, on: true }); el.classList.add('held'); };
      el.addEventListener('pointerdown', on);
      el.addEventListener('contextmenu', (e) => e.preventDefault());
      fb.appendChild(el);
    }
  }
  let held = null;
  const release = () => { if (!held) return; send({ type: 'flash', id: held, on: false }); held = null; for (const t of document.querySelectorAll('.tile.flash')) t.classList.remove('held'); };
  window.addEventListener('pointerup', release);
  window.addEventListener('pointercancel', release);
  window.addEventListener('blur', release);
  function markFlash() { for (const t of document.querySelectorAll('.tile.flash')) t.classList.toggle('held', !!flashNow && flashNow.presetId === t.dataset.id); }

  let last = performance.now(), acc = 0;
  function frame(t) {
    const dt = Math.min(0.1, (t - last) / 1000); last = t; acc += dt;
    if (state && acc >= 1 / 20) {
      const now = Date.now();
      for (const th of thumbs) {
        if (!visible.has(th.el)) continue;
        const look = th.look(); if (!look) continue;
        const c = th.renderer.step(look, thumbMap, acc, null, now), d = th.img.data;
        for (let k = 0; k < TW * TH; k++) { d[k * 4] = c[k * 3] * 255; d[k * 4 + 1] = c[k * 3 + 1] * 255; d[k * 4 + 2] = c[k * 3 + 2] * 255; d[k * 4 + 3] = 255; }
        th.ctx.putImageData(th.img, 0, 0);
      }
      acc = 0;
    }
    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);

  // ---------- Bedienelemente ----------
  // Balken-Regler: mit dem Finger über den Balken wischen. Schickt höchstens alle 60 ms, beim Loslassen sicher.
  function makeSlider(el, pd, fmt, onSend) {
    let drag = false, lastSent = 0, value = pd.min;
    const span = pd.max - pd.min, curve = pd.curve || 1; // curve 2: links fein, rechts grob (für Tempo)
    const show = (v) => { el.querySelector('.fill').style.width = Math.round(Math.pow(Math.max(0, (v - pd.min) / span), 1 / curve) * 100) + '%'; el.querySelector('span').textContent = fmt(v); };
    const at = (e) => {
      const r = el.getBoundingClientRect();
      const v = pd.min + Math.pow(Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)), curve) * span;
      const st = pd.step || 0.01;
      return Math.round(Math.round(v / st) * st * 1000) / 1000;
    };
    const move = (e, force) => {
      value = at(e); show(value);
      const now = performance.now();
      if (force || now - lastSent > 60) { onSend(value); lastSent = now; }
    };
    el.style.touchAction = 'none';
    el.addEventListener('pointerdown', (e) => { drag = true; el.classList.add('touching'); el.setPointerCapture(e.pointerId); move(e, true); });
    el.addEventListener('pointermove', (e) => { if (drag) move(e); });
    const up = (e) => { if (!drag) return; move(e, true); drag = false; el.classList.remove('touching'); };
    el.addEventListener('pointerup', up);
    el.addEventListener('pointercancel', () => { drag = false; el.classList.remove('touching'); });
    return { show: (v) => { if (!drag) { value = v; show(v); } }, get dragging() { return drag; } };
  }
  const pct = (v) => Math.round(v * 100) + ' %';
  const master = makeSlider($('#master'), { min: 0, max: 1, step: 0.01 }, pct, (v) => { if (state) state.master = v; cmd('master', { value: v }); });
  const secs = (v) => (v > 0 ? (v < 10 ? v.toFixed(1).replace('.', ',') : String(Math.round(v))) + ' s' : 'aus');
  const xfade = makeSlider($('#xfade'), { min: 0, max: E.XFADE_MAX, step: 0.1, curve: E.XFADE_CURVE }, secs, (v) => { if (state) state.xfade = v; cmd('xfade', { value: v }); });

  // ---------- Effekt anpassen ----------
  // Zeigt die Regler des laufenden Effekts. Änderungen gelten sofort, das Preset selbst bleibt unverändert.
  let adjOpen = false, adjKey = '', adjEffect = '', adjTouch = false, adjHold = 0, adjSliders = [];
  $('#adjBtn').onclick = () => { adjOpen = !adjOpen; adjKey = ''; renderAdjust(); };
  // während man einen Regler bewegt oder eine Farbe wählt, wird nichts neu aufgebaut
  $('#adj').addEventListener('pointerdown', () => { adjTouch = true; });
  const adjRelease = () => {
    if (!adjTouch) return;
    adjTouch = false; adjHold = Date.now() + 400;
    setTimeout(renderAdjust, 450); // danach Änderungen von anderswo nachholen
  };
  window.addEventListener('pointerup', adjRelease);
  window.addEventListener('pointercancel', adjRelease);
  const MULT_LABELS = { 0.25: '¼', 0.5: '½', 1: '1×', 2: '2×', 4: '4×' };
  const SPEED = { ...E.PARAMS.speed, curve: 2.5, step: 0.005, fmt: (v) => v.toFixed(v < 1 ? 2 : 1).replace('.', ',') };
  const numFmt = (pd) => (v) => E.fmtParam(pd, v); // dieselbe Anzeige wie am Computer
  function adjParams() {
    const eff = state.effect, def = E.EFFECTS[eff];
    if (!def) return [];
    const out = [];
    if (E.canSync(eff)) {
      const synced = !!E.getParam(state, eff, 'sync');
      out.push({ key: 'sync', label: 'Timing', pd: { type: 'choice', options: [[false, 'Eigenes'], [true, 'BPM']] } });
      if (synced) out.push({ key: 'mult', label: 'Multiplikator', pd: { type: 'choice', options: E.MULTS.map((m) => [m, MULT_LABELS[m]]) } });
      else out.push({ key: 'speed', label: 'Tempo', pd: SPEED });
    }
    for (const key of Object.keys(def.params)) {
      if (key === 'speed' || !E.paramVisible(state, eff, key)) continue;
      out.push({ key, label: (def.labels && def.labels[key]) || E.PARAMS[key].label, pd: E.PARAMS[key] });
    }
    return out;
  }
  function setParam(key, v, redraw) {
    const eff = state.effect;
    (state.effectParams[eff] = state.effectParams[eff] || {})[key] = v;
    cmd('param', { key, value: v });
    if (redraw) { adjKey = ''; adjTouch = false; adjHold = 0; renderAdjust(); }
  }
  function renderAdjust() {
    const btn = $('#adjBtn'), box = $('#adj');
    const def = state && E.EFFECTS[state.effect];
    btn.classList.toggle('hidden', !canEdit || !def);
    btn.classList.toggle('open', adjOpen);
    box.classList.toggle('hidden', !canEdit || !def || !adjOpen);
    if (!canEdit || !def || !adjOpen) return;
    const list = adjParams();
    // neu aufbauen, wenn sich die Regler selbst oder eine Auswahl (z. B. am Computer) ändert
    // (auch wenn zwei Looks denselben Effekt nutzen, z. B. zweimal „Farbe“ mit anderer Farbe)
    const look = state.effect + '|' + (state.live && state.live.presetId);
    const key = JSON.stringify([look, list.map((p) => [p.key, E.getParam(state, state.effect, p.key)])]);
    // anderer Effekt: immer neu aufbauen. Gleicher Effekt: nicht, solange man gerade einen Regler oder eine Farbe bedient
    const busy = adjTouch || adjHold > Date.now() || (document.activeElement && document.activeElement.type === 'color' && box.contains(document.activeElement));
    if (key === adjKey || (look === adjEffect && busy)) {
      // nur die Werte nachführen (z. B. am Computer geändert)
      for (const s of adjSliders) s.slider.show(Number(E.getParam(state, state.effect, s.key)));
      return;
    }
    adjKey = key; adjEffect = look; adjSliders = [];
    box.innerHTML = '';
    for (const { key: k, label, pd } of list) {
      const wrap = document.createElement('div');
      wrap.className = 'p';
      wrap.innerHTML = '<small></small>';
      wrap.querySelector('small').textContent = label;
      const value = E.getParam(state, state.effect, k);
      if (pd.type === 'choice') {
        const seg = document.createElement('div');
        seg.className = 'seg';
        for (const [v, t] of pd.options) {
          const b = document.createElement('button');
          b.textContent = t;
          b.classList.toggle('on', String(v) === String(value));
          b.onclick = () => setParam(k, v, true);
          seg.appendChild(b);
        }
        wrap.appendChild(seg);
      } else if (pd.type === 'color' || pd.type === 'colors') {
        const cols = pd.type === 'color' ? [value] : (Array.isArray(value) ? value : []).slice();
        const row = document.createElement('div');
        row.className = 'cols';
        cols.forEach((c, i) => {
          const sw = document.createElement('label');
          sw.className = 'sw'; sw.style.background = c;
          sw.innerHTML = '<input type="color">';
          const inp = sw.querySelector('input');
          inp.value = c;
          inp.addEventListener('input', () => {
            cols[i] = inp.value; sw.style.background = inp.value;
            setParam(k, pd.type === 'color' ? inp.value : cols.slice());
          });
          row.appendChild(sw);
        });
        if (pd.type === 'colors') {
          const pm = (txt, fn) => { const b = document.createElement('button'); b.className = 'pm'; b.textContent = txt; b.onclick = fn; row.appendChild(b); };
          if (cols.length < pd.max) pm('+', () => setParam(k, [...cols, cols[cols.length - 1] || '#ffffff'], true));
          if (cols.length > pd.min) pm('−', () => setParam(k, cols.slice(0, -1), true));
        }
        wrap.appendChild(row);
      } else {
        const el = document.createElement('div');
        el.className = 'slider fx';
        el.innerHTML = '<div class="fill"></div><span></span>';
        wrap.appendChild(el);
        const sl = makeSlider(el, pd, numFmt(pd), (v) => setParam(k, v));
        sl.show(Number(value));
        adjSliders.push({ key: k, slider: sl });
      }
      box.appendChild(wrap);
    }
  }
  $('#blackout').onclick = () => { if (state) cmd('blackout', { on: !state.blackout }); };
  const hit = (sel) => { const b = $(sel); b.classList.add('hit'); setTimeout(() => b.classList.remove('hit'), 120); };
  $('#tap').addEventListener('pointerdown', (e) => { e.preventDefault(); cmd('tap'); hit('#tap'); });
  $('#start').addEventListener('pointerdown', (e) => { e.preventDefault(); cmd('start'); hit('#start'); });
  // BPM eintippen (Antippen öffnet die Zifferntastatur) und halbieren/verdoppeln
  const bpmIn = $('#bpm');
  bpmIn.addEventListener('focus', () => bpmIn.select());
  bpmIn.addEventListener('keydown', (e) => { if (e.key === 'Enter') bpmIn.blur(); });
  bpmIn.addEventListener('blur', () => {
    const v = parseInt(bpmIn.value, 10);
    if (v >= 20 && v <= 300) cmd('bpm', { value: v });
    if (state) bpmIn.value = Math.round(v >= 20 && v <= 300 ? v : state.clock.bpm);
  });
  $('#bpmHalf').addEventListener('pointerdown', (e) => { e.preventDefault(); cmd('bpmScale', { factor: 0.5 }); hit('#bpmHalf'); });
  $('#bpmDouble').addEventListener('pointerdown', (e) => { e.preventDefault(); cmd('bpmScale', { factor: 2 }); hit('#bpmDouble'); });
  $('#prev').onclick = () => cmd('prev');
  $('#next').onclick = () => cmd('next');
  $('#stop').onclick = () => cmd('stop');

  // iPhone: Bildschirm nicht ausgehen lassen, solange die Seite offen ist (wo unterstützt)
  async function keepAwake() { try { if (navigator.wakeLock) await navigator.wakeLock.request('screen'); } catch {} }
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') { keepAwake(); if (!connected && pin) connect(); } });
  keepAwake();

  connect();
})();
