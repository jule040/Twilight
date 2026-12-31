// Twilight – Oberfläche
(function () {
  'use strict';
  const E = window.Engine;
  const $ = (s) => document.querySelector(s);
  const LS_KEY = 'lichtmatrix-state'; // alter Name bleibt, damit gespeicherte Einstellungen erhalten bleiben

  let state = loadLocal() || E.defaultState();
  let map = E.buildMap(state);
  const renderer = new E.Renderer();
  let selectedId = state.fixtures[0] ? state.fixtures[0].id : null;
  let remoteCfg = { enabled: false, pin: '', port: 3000 }; // Handy-Fernbedienung (kommt vom Server)
  let curMenu = null, justClosed = null; // Menüleiste oben (offenes Menü)
  // Schalter weich umschalten, auch wenn die Zeile dabei neu gezeichnet wird: die neue Kopie spielt die Bewegung nach
  // Schlüssel = id, sonst data-Attribute + Beschriftung der eigenen Zeile (nächster Vorfahr mit Text) – ohne Beschriftung: keine Animation
  const swKey = (el) => {
    if (el.id) return '#' + el.id;
    const ds = Object.entries(el.dataset).map(([k, v]) => k + '=' + v).join('&');
    let h = el.parentElement;
    while (h && h !== document.body && !h.querySelector('span, b')) h = h.parentElement;
    const label = h && h !== document.body ? (h.dataset.id || h.querySelector('span, b').textContent || '').trim() : '';
    if (!label && !ds) return null;
    return ds + '|' + label;
  };
  let swLast = null;
  document.addEventListener('change', (e) => {
    const el = e.target;
    if (!(el instanceof HTMLInputElement) || !el.classList.contains('switch')) return;
    const key = swKey(el);
    swLast = key ? { key, on: el.checked, el, t: performance.now() } : null;
  }, true);
  new MutationObserver((list) => {
    if (!swLast || performance.now() - swLast.t > 400) return;
    for (const m of list) for (const n of m.addedNodes) {
      if (!(n instanceof Element)) continue;
      const found = n.matches('input.switch') ? [n] : n.querySelectorAll('input.switch');
      for (const sw of found) {
        if (sw === swLast.el || sw.checked !== swLast.on || swKey(sw) !== swLast.key) continue;
        if (swLast.copied === m.target && swLast.batch === list) continue; // pro Neuzeichnen nur eine Kopie
        // erste Kopie startet die Bewegung; wird gleich nochmal neu gezeichnet, macht die nächste dort weiter
        const now = performance.now();
        if (!swLast.anim) swLast.anim = now;
        const done = now - swLast.anim;
        swLast.el = sw;
        swLast.copied = m.target; swLast.batch = list;
        if (done >= 300) continue;
        const cls = sw.checked ? 'sw-anim-on' : 'sw-anim-off';
        sw.style.setProperty('--swd', -done + 'ms');
        sw.classList.add(cls);
        sw.addEventListener('animationend', () => { sw.classList.remove(cls); sw.style.removeProperty('--swd'); }, { once: true });
      }
    }
  }).observe(document.body, { childList: true, subtree: true });
  const mods = { alt: false, shift: false }; // gedrückte Sondertasten (für Magnet / Feinjustierung)
  for (const t of ['keydown', 'keyup', 'pointerdown', 'pointermove']) window.addEventListener(t, (e) => { mods.alt = e.altKey; mods.shift = e.shiftKey; }, true);
  window.addEventListener('blur', () => { mods.alt = mods.shift = false; });
  let setupOpen = false; // ⚙ Einrichten offen (sonst Live-Modus)
  let identifyId = null;
  let activePreset = -1;
  let editTarget = null; // siehe editCtx()
  let draftTags = [], draftFor = '', draftFlash = false, draftFlashMode = 'replace';
  let flashNow = null; // gerade gedrücktes Flash-Preset { id, presetId, effect, params }
  const openStack = new Set(); // aufgeklappte Effekte im Stapel (ids)
  let ws = null, connected = false, serverStatus = null, firstServerState = true;

  // Tippt man gerade in einem Feld in diesem Bereich? Dann dort nichts neu aufbauen.
  const editingIn = (sel) => {
    const a = document.activeElement;
    return !!(a && a.closest && a.closest(sel) && /^(INPUT|SELECT|TEXTAREA)$/.test(a.tagName) && a.type !== 'range' && a.type !== 'checkbox');
  };
  const selected = () => state.fixtures.find((f) => f.id === selectedId) || null;
  // Mehrfachauswahl (⇧ + Klick): weitere Streifen, die beim Ziehen mitwandern. Der zuletzt geklickte ist "selectedId".
  const groupIds = new Set();
  const inGroup = (f) => !!f && (f.id === selectedId || (!!selectedId && groupIds.has(f.id)));
  const groupList = () => state.fixtures.filter(inGroup);
  // Plug-in-Geräte (z. B. DMX-Spots): ausgewählt ist höchstens eines { plugin, id } – dann ist kein Streifen ausgewählt
  let selItem = null;
  const itemPlugins = () => E.pluginList().filter((p) => p.item);
  const pluginDef = (id) => E.pluginList().find((p) => p.id === id) || null;
  const itemsOf = (pid) => ((state.plugins && state.plugins[pid] && state.plugins[pid].items) || []);
  const selectedItem = () => (selItem ? itemsOf(selItem.plugin).find((it) => it.id === selItem.id) || null : null);
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const round1 = (v) => Math.round(v * 10) / 10;

  // ---------- Speichern / Synchronisieren ----------
  function loadLocal() {
    try {
      const s = JSON.parse(localStorage.getItem(LS_KEY));
      return s && s.fixtures ? E.normalizeState(s) : null;
    } catch { return null; }
  }

  let localTimer = null, sendTimer = null;
  function sync(noUndo) {
    if (!noUndo) { undoNote(); renderUndoButtons(); }
    if (typeof renderProject === 'function') renderProject();
    clearTimeout(localTimer);
    localTimer = setTimeout(() => { try { localStorage.setItem(LS_KEY, JSON.stringify(state)); } catch {} }, 300);
    if (!connected || sendTimer) return;
    sendTimer = setTimeout(() => {
      sendTimer = null;
      if (connected) ws.send(JSON.stringify({ type: 'state', state }));
    }, 40);
  }

  function fixturesChanged() { map = E.buildMap(state); sync(); }

  // ---------- Rückgängig / Wiederholen ----------
  // Gemerkt wird alles außer dem, was live passiert (laufender Effekt, Pools, Tempo, Master, Blackout …).
  // Änderungen, die schnell hintereinander kommen (z. B. ein Streifen wird gezogen), zählen als ein Schritt.
  // Teile des Zustands, die sich live ständig ändern (Handy, Pools, Tempo …)
  const LIVE_KEYS = ['master', 'blackout', 'clock', 'xfade', 'quant', 'live', 'transition', 'effect', 'effectParams', 'stacks', 'recentColors'];
  let paramsKey = '';
  const curParamsKey = () => JSON.stringify([state.effect, state.effectParams[state.effect], (state.stacks || {})[state.effect], state.live.presetId, activePreset]);
  function renderLiveParts() {
    renderHeader();
    $('#quant').value = state.quant;
    renderXfade();
    if (deckKey() !== lastDeckKey) renderDeck(); else markDeck();
    if (curParamsKey() !== paramsKey && !editingIn('#tab-effect')) renderParams();
    if (!editingIn('#tab-pools')) renderPoolsTab();
  }
  const UNDO_SKIP = ['effect', 'effectParams', 'live', 'clock', 'transition', 'master', 'blackout', 'quant', 'xfade', 'recentColors', 'stacks'];
  const undoSnap = () => JSON.stringify(Object.fromEntries(Object.entries(state).filter(([k]) => !UNDO_SKIP.includes(k))));
  const undo = { past: [], future: [], base: null, timer: null };
  function undoCommit() {
    clearTimeout(undo.timer); undo.timer = null;
    const snap = undoSnap();
    if (undo.base !== null && snap !== undo.base) {
      undo.past.push(undo.base);
      if (undo.past.length > 100) undo.past.shift();
      undo.future = [];
    }
    undo.base = snap;
    renderUndoButtons();
  }
  // Stand übernehmen, ohne einen Schritt anzulegen (z. B. vom Server geladen)
  function undoRebase() { clearTimeout(undo.timer); undo.timer = null; undo.base = undoSnap(); renderUndoButtons(); }
  function undoNote() { clearTimeout(undo.timer); undo.timer = setTimeout(undoCommit, 450); }
  function undoStep(dir) {
    if (undo.timer) undoCommit();
    const from = dir < 0 ? undo.past : undo.future, to = dir < 0 ? undo.future : undo.past;
    if (!from.length) return;
    to.push(undo.base);
    const snap = from.pop();
    const next = JSON.parse(snap);
    for (const k of UNDO_SKIP) next[k] = state[k];
    state = E.normalizeState(next);
    map = E.buildMap(state);
    if (selectedId && !selected()) selectedId = null;
    activePreset = state.presets.findIndex((p) => p.id === state.live.presetId);
    undo.base = undoSnap();
    renderAll();
    sync(true);
  }
  function renderUndoButtons() {
    const u = $('#undoBtn'), r = $('#redoBtn');
    if (!u) return;
    u.disabled = !undo.past.length && !undo.timer;
    r.disabled = !undo.future.length;
  }
  $('#undoBtn').onclick = () => undoStep(-1);
  $('#redoBtn').onclick = () => undoStep(1);
  window.addEventListener('keydown', (e) => {
    if (!(e.metaKey || e.ctrlKey) || e.altKey) return;
    const k = e.key.toLowerCase();
    if (k !== 'z' && k !== 'y') return;
    const a = document.activeElement;
    if (a && /^(INPUT|TEXTAREA)$/.test(a.tagName) && !['range', 'checkbox'].includes(a.type)) return; // im Textfeld: normales Rückgängig
    e.preventDefault();
    undoStep(k === 'y' || e.shiftKey ? 1 : -1);
  });

  // identifyId: "streifenId" (Identifizieren) oder "streifenId#pixel" (Pixel suchen)
  const idBase = (v) => (v ? String(v).split('#')[0] : null);
  const idPixel = (v) => (v && String(v).includes('#') ? Number(String(v).split('#')[1]) : 0);
  function setIdentify(id, quiet) {
    identifyId = id;
    if (connected) ws.send(JSON.stringify({ type: 'identify', id }));
    if (!quiet) renderFixtureProps();
  }

  function connect() {
    if (!/^https?:$/.test(location.protocol)) return renderStatus();
    try { ws = new WebSocket((location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + '/ws'); }
    catch { return renderStatus(); }
    ws.onopen = () => { connected = true; firstServerState = true; renderStatus(); ws.send(JSON.stringify({ type: 'hello' })); };
    ws.onmessage = (ev) => {
      let m; try { m = JSON.parse(ev.data); } catch { return; }
      if (m.type === 'state') {
        const next = E.normalizeState(m.state);
        // Hat sich nur Live-Kram geändert (Helligkeit, Blackout, Effekt wechseln, Regler vom Handy …)?
        // Dann nur das Nötige auffrischen statt alles neu aufzubauen – sonst flackern Clips und Fenster.
        if (!firstServerState && state && Object.keys(next).every((k) => LIVE_KEYS.includes(k) || JSON.stringify(next[k]) === JSON.stringify(state[k]))) {
          for (const k of Object.keys(next)) if (!LIVE_KEYS.includes(k)) next[k] = state[k]; // gleiche Objekte behalten
          state = next;
          activePreset = state.presets.findIndex((p) => p.id === state.live.presetId);
          renderLiveParts();
          return;
        }
        state = next;
        map = E.buildMap(state);
        if (selectedId && !selected()) selectedId = null; // Auswahl nur aufheben, wenn der Streifen weg ist
        if (selItem && !selectedItem()) selItem = null;
        activePreset = state.presets.findIndex((p) => p.id === state.live.presetId);
        // erster Stand nach dem Verbinden ist der Ausgangspunkt, spätere (z. B. Sicherung geladen) lassen sich rückgängig machen
        if (firstServerState) { firstServerState = false; undoRebase(); } else undoCommit();
        renderAll();
      } else if (m.type === 'live') {
        // Pool hat weitergeschaltet: nur Effekt/Live-Teil übernehmen, Eingaben nicht stören
        E.applyLivePatch(state, m.patch);
        state.live = E.normalizeState({ live: state.live }).live;
        activePreset = state.presets.findIndex((p) => p.id === state.live.presetId);
        renderLiveParts();
      } else if (m.type === 'flash') {
        flashNow = m.flash; markFlashClips();
      } else if (m.type === 'artnetNodes') {
        renderNodes(m);
      } else if (m.type === 'backups') {
        backups = m.list || []; renderBackups();
      } else if (m.type === 'remoteConfig') {
        remoteCfg = m; renderRemote();
        checkServerVersion(m.version);
      } else if (['projects', 'projectSaved', 'projectOpened', 'projectError'].includes(m.type)) {
        onProjectMessage(m);
      } else if (m.type === 'backupError') {
        alert('Die Sicherung konnte nicht geladen werden.');
      } else if (m.type === 'identify') {
        identifyId = m.id; renderFixtureProps();
      } else if (m.type === 'status') {
        serverStatus = m; renderStatus(); renderPluginStatus();
      }
    };
    ws.onclose = () => { connected = false; serverStatus = null; renderStatus(); if (!quitting) setTimeout(connect, 2000); };
  }
  // Wie ein Programm: Fenster zu = Twilight beenden (der Server wartet kurz – Neuladen beendet nichts)
  let quitting = false;
  window.addEventListener('pagehide', () => { try { navigator.sendBeacon('/api/bye'); } catch {} });
  function quitApp() {
    dialog('Twilight beenden?', '<p>Alle LEDs gehen aus. Der aktuelle Stand bleibt erhalten und ist beim nächsten Start wieder da.</p>', [
      { label: 'Abbrechen' },
      { label: 'Beenden', primary: true, danger: true, action: () => {
        quitting = true;
        try { ws.send(JSON.stringify({ type: 'quit' })); } catch {}
        document.body.insertAdjacentHTML('beforeend', '<div class="quit-screen"><span class="logo"></span><b>Twilight ist beendet.</b><span>Du kannst dieses Fenster jetzt schließen. Zum Starten wieder auf „start“ doppelklicken.</span></div>');
        setTimeout(() => { try { window.close(); } catch {} }, 300);
      } },
    ]);
  }

  // Füllstand der Schieberegler (für die blaue Spur)
  function fillBar(input) {
    const min = Number(input.min), max = Number(input.max);
    input.style.setProperty('--p', ((Number(input.value) - min) / (max - min)) * 100 + '%');
  }

  // ---------- Farben ----------
  const clamp01 = (v) => Math.max(0, Math.min(1, v));
  function hexToRgb(hex) {
    const n = parseInt(String(hex).slice(1), 16) || 0;
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  }
  const rgbToHex = (r, g, b) => '#' + [r, g, b].map((v) => Math.round(Math.max(0, Math.min(255, v))).toString(16).padStart(2, '0')).join('');
  function hsvToRgb(h, s, v) {
    const i = Math.floor(h * 6), f = h * 6 - i, p = v * (1 - s), q = v * (1 - f * s), t = v * (1 - (1 - f) * s);
    const c = [[v, t, p], [q, v, p], [p, v, t], [p, q, v], [t, p, v], [v, p, q]][((i % 6) + 6) % 6];
    return c.map((x) => x * 255);
  }
  function rgbToHsv(r, g, b) {
    r /= 255; g /= 255; b /= 255;
    const max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min;
    let h = 0;
    if (d) {
      if (max === r) h = ((g - b) / d) % 6; else if (max === g) h = (b - r) / d + 2; else h = (r - g) / d + 4;
      h /= 6; if (h < 0) h += 1;
    }
    return [h, max ? d / max : 0, max];
  }

  // ---------- Popover ----------
  function placePopover(pop, anchor, prefer) {
    pop.classList.remove('hidden');
    const r = anchor.getBoundingClientRect(), pw = pop.offsetWidth, ph = pop.offsetHeight, m = 8;
    let x, y;
    if (prefer === 'left') { x = r.left - pw - 10; y = r.top + r.height / 2 - ph / 2; }
    else { x = r.left; y = r.bottom + 8; }
    if (x < m) x = prefer === 'left' ? r.right + 10 : m;
    if (x + pw > innerWidth - m) x = innerWidth - m - pw;
    if (y + ph > innerHeight - m) y = prefer === 'left' ? innerHeight - m - ph : r.top - 8 - ph;
    if (y < m) y = m;
    pop.style.left = x + 'px';
    pop.style.top = y + 'px';
    pop.anchor = anchor;
  }

  const viewPop = $('#viewPop'), colorPop = $('#colorPop');
  function closeColorPicker() {
    if (colorPop.classList.contains('hidden')) return;
    colorPop.classList.add('hidden');
    if (CP.changed) {
      state.recentColors = [CP.hex, ...state.recentColors.filter((c) => c !== CP.hex)].slice(0, 8);
      sync();
    }
    CP.onChange = null;
  }
  document.addEventListener('pointerdown', (e) => {
    const t = e.target;
    if (!colorPop.classList.contains('hidden') && !colorPop.contains(t) && !(colorPop.anchor && colorPop.anchor.contains(t))) closeColorPicker();
    if (!viewPop.classList.contains('hidden') && !viewPop.contains(t) && !colorPop.contains(t) && !$('#viewBtn').contains(t)) viewPop.classList.add('hidden');
  }, true);
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    if (!colorPop.classList.contains('hidden')) closeColorPicker();
    else viewPop.classList.add('hidden');
  });

  // ---------- Farbwähler (Farbrad) ----------
  const CP = { h: 0, s: 1, v: 1, hex: '#ff0000', onChange: null, changed: false };
  const wheel = $('#cpWheel'), wctx = wheel.getContext('2d');
  const wheelImg = (() => {
    const size = wheel.width, R = size / 2, c = document.createElement('canvas');
    c.width = c.height = size;
    const cx = c.getContext('2d'), img = cx.createImageData(size, size), d = img.data;
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const dx = x + 0.5 - R, dy = y + 0.5 - R, r = Math.hypot(dx, dy) / (R - 2);
        if (r > 1.01) continue;
        const h = (Math.atan2(dy, dx) / (Math.PI * 2) + 1) % 1;
        const [cr, cg, cb] = hsvToRgb(h, Math.min(1, r), 1);
        const k = (y * size + x) * 4;
        d[k] = cr; d[k + 1] = cg; d[k + 2] = cb; d[k + 3] = 255 * clamp01((1.01 - r) * 100);
      }
    }
    cx.putImageData(img, 0, 0);
    return c;
  })();

  function drawWheel() {
    const size = wheel.width, R = size / 2;
    wctx.clearRect(0, 0, size, size);
    wctx.drawImage(wheelImg, 0, 0);
    wctx.fillStyle = `rgba(0,0,0,${1 - CP.v})`;
    wctx.beginPath(); wctx.arc(R, R, R - 1, 0, Math.PI * 2); wctx.fill();
    const a = CP.h * Math.PI * 2, mx = R + Math.cos(a) * CP.s * (R - 2), my = R + Math.sin(a) * CP.s * (R - 2);
    wctx.lineWidth = 5; wctx.strokeStyle = '#fff';
    wctx.shadowColor = 'rgba(0,0,0,.6)'; wctx.shadowBlur = 6;
    wctx.beginPath(); wctx.arc(mx, my, 14, 0, Math.PI * 2); wctx.stroke();
    wctx.shadowBlur = 0;
    wctx.fillStyle = CP.hex;
    wctx.beginPath(); wctx.arc(mx, my, 11, 0, Math.PI * 2); wctx.fill();
  }

  function updatePicker(fromField) {
    const [r, g, b] = hsvToRgb(CP.h, CP.s, CP.v);
    CP.hex = rgbToHex(r, g, b);
    drawWheel();
    $('#cpValue').value = CP.v;
    fillBar($('#cpValue'));
    $('#cpValue').style.setProperty('--hue', rgbToHex(...hsvToRgb(CP.h, CP.s, 1)));
    $('#cpPreview').style.background = CP.hex;
    if (fromField !== 'hex') $('#cpHex').value = CP.hex.toUpperCase();
    if (fromField !== 'rgb') { $('#cpR').value = Math.round(r); $('#cpG').value = Math.round(g); $('#cpB').value = Math.round(b); }
  }

  function pickerChanged(fromField) {
    updatePicker(fromField);
    CP.changed = true;
    if (CP.onChange) CP.onChange(CP.hex);
  }

  function setPickerHex(hex) {
    [CP.h, CP.s, CP.v] = rgbToHsv(...hexToRgb(hex));
  }

  function openColorPicker(anchor, hex, onChange) {
    if (colorPop.anchor === anchor && !colorPop.classList.contains('hidden')) { closeColorPicker(); return; }
    closeColorPicker();
    setPickerHex(hex);
    CP.onChange = onChange;
    CP.changed = false;
    updatePicker();
    renderSwatches();
    placePopover(colorPop, anchor, 'left');
  }

  const PRESET_COLORS = ['#000000', '#ffffff', '#ffd8a8', '#ff0000', '#ff5000', '#ff9000', '#ffd000', '#ffff00',
    '#80ff00', '#00ff00', '#00ff99', '#00ffff', '#0088ff', '#0000ff', '#8800ff', '#ff00ff'];
  function swatchButtons(box, colors) {
    box.innerHTML = '';
    for (const c of colors) {
      const b = document.createElement('button');
      b.style.background = c; b.title = c.toUpperCase();
      b.onclick = () => { setPickerHex(c); pickerChanged(); };
      box.appendChild(b);
    }
  }
  function renderSwatches() {
    swatchButtons($('#cpPresets'), PRESET_COLORS);
    swatchButtons($('#cpRecent'), state.recentColors);
    $('#cpRecentLabel').classList.toggle('hidden', !state.recentColors.length);
  }

  let wheelDrag = false;
  function wheelPick(e) {
    const r = wheel.getBoundingClientRect();
    const dx = e.clientX - r.left - r.width / 2, dy = e.clientY - r.top - r.height / 2;
    CP.h = (Math.atan2(dy, dx) / (Math.PI * 2) + 1) % 1;
    CP.s = clamp01(Math.hypot(dx, dy) / (r.width / 2 - 1));
    if (CP.v < 0.05) CP.v = 1; // bei Schwarz direkt hell werden, sonst sieht man nichts
    pickerChanged();
  }
  wheel.addEventListener('pointerdown', (e) => { wheelDrag = true; wheel.setPointerCapture(e.pointerId); wheelPick(e); });
  wheel.addEventListener('pointermove', (e) => { if (wheelDrag) wheelPick(e); });
  wheel.addEventListener('pointerup', () => { wheelDrag = false; });
  $('#cpValue').addEventListener('input', (e) => { CP.v = Number(e.target.value); pickerChanged(); });
  $('#cpHex').addEventListener('input', (e) => {
    let v = e.target.value.trim();
    if (!v.startsWith('#')) v = '#' + v;
    if (/^#[0-9a-f]{6}$/i.test(v)) { setPickerHex(v.toLowerCase()); pickerChanged('hex'); }
  });
  for (const id of ['#cpR', '#cpG', '#cpB']) {
    $(id).addEventListener('input', () => {
      const vals = ['#cpR', '#cpG', '#cpB'].map((s) => Math.max(0, Math.min(255, Number($(s).value) || 0)));
      setPickerHex(rgbToHex(...vals)); pickerChanged('rgb');
    });
  }

  // ---------- Titelleiste: Master, Blackout, Clock ----------
  // Helligkeits-Limiter (Ausgabe → Helligkeit begrenzen)
  function renderLimit() {
    const lim = state.output.limit, pct = Math.round(lim * 100), on = lim < 1;
    const tag = $('#limitTag');
    tag.classList.toggle('hidden', !on);
    tag.textContent = 'max ' + pct + ' %';
    const r = $('#limitRange');
    if (document.activeElement !== r) r.value = lim;
    fillBar(r);
    $('#limitVal').textContent = pct + ' %';
    $('#limitInfo').textContent = on ? pct + ' %' : 'aus';
    // grobe Leistung bei voll Weiß, mit und ohne Limiter
    const full = state.fixtures.reduce((a, f) => a + (f.watts || f.pixels * E.WATT_PER_PIXEL), 0);
    const g = state.output.gamma ? 2.2 : 1;
    $('#limitNote').textContent = state.fixtures.length
      ? `Voll Weiß ca. ${Math.round(full * Math.pow(lim, g))} W` + (on ? ` statt ${Math.round(full)} W` : '') + (state.output.gamma && on ? ' (mit Gamma sinkt die Leistung stärker als der Prozentwert)' : '')
      : '';
  }
  $('#limitRange').addEventListener('input', (e) => { state.output.limit = Number(e.target.value); renderLimit(); sync(); });
  $('#limitRange').addEventListener('dblclick', () => { state.output.limit = 1; renderLimit(); sync(); });
  $('#limitTag').addEventListener('click', () => openSetupGroup('output', 'out-limit'));

  function renderHeader() {
    $('#master').value = state.master;
    fillBar($('#master'));
    $('#masterVal').textContent = Math.round(state.master * 100) + ' %';
    renderLimit();
    $('#blackout').classList.toggle('active', state.blackout);
    if (document.activeElement !== $('#bpm')) $('#bpm').value = Math.round(state.clock.bpm);
  }
  $('#master').addEventListener('dblclick', () => { state.master = 1; renderHeader(); sync(); }); // Doppelklick = 100 %
  $('#master').addEventListener('input', (e) => {
    state.master = Number(e.target.value);
    fillBar(e.target);
    $('#masterVal').textContent = Math.round(state.master * 100) + ' %';
    sync();
  });
  $('#blackout').addEventListener('click', () => { state.blackout = !state.blackout; renderHeader(); sync(); });

  function setBpm(bpm) {
    E.setBpm(state.clock, Math.round(Math.max(20, Math.min(300, Number(bpm) || 120))), Date.now()); // BPM ganzzahlig
    refreshAuto();
    renderHeader(); sync();
  }
  $('#bpm').addEventListener('change', (e) => { setBpm(Number(e.target.value)); e.target.blur(); });
  $('#bpm').addEventListener('keydown', (e) => { if (e.key === 'Enter') e.target.blur(); });
  $('#bpmHalf').onclick = () => setBpm(state.clock.bpm / 2);
  $('#bpmDouble').onclick = () => setBpm(state.clock.bpm * 2);

  // Tap-Tempo: mehrere Tipps ergeben das Tempo, jeder Tipp setzt die Eins
  let taps = [];
  function tap() {
    const now = Date.now();
    if (taps.length && now - taps[taps.length - 1] > 2000) taps = [];
    taps.push(now);
    if (taps.length > 8) taps.shift();
    if (taps.length >= 2) {
      // nur das Tempo ändern – die Taktposition (Eins) bleibt, wo sie ist
      const avg = (taps[taps.length - 1] - taps[0]) / (taps.length - 1);
      E.setBpm(state.clock, Math.round(Math.max(20, Math.min(300, 60000 / avg))), now); // ganzzahlig
      refreshAuto();
    }
    renderHeader(); sync();
    flash('#tap');
  }
  $('#tap').addEventListener('pointerdown', tap);

  // Eins setzen: Clock zählt ab jetzt von Schlag 1, alle Effekte starten von vorn
  function setDownbeat() {
    state.clock.anchor = Date.now();
    state.clock.downbeat = (state.clock.downbeat || 0) + 1;
    refreshAuto();
    lastBeat = -2;
    sync();
    flash('#downbeat');
  }
  $('#downbeat').addEventListener('pointerdown', setDownbeat);
  function flash(sel) {
    $(sel).classList.add('flash');
    setTimeout(() => $(sel).classList.remove('flash'), 120);
  }

  const beatDots = [...document.querySelectorAll('#beats i')];
  let lastBeat = -1;
  function drawBeats(now) {
    const b = E.clockBeats(state.clock, now);
    const idx = ((Math.floor(b) % 4) + 4) % 4;
    if (idx === lastBeat) return;
    lastBeat = idx;
    // wie ein Taktzähler: Balken bis zum aktuellen Schlag leuchten, der aktuelle am hellsten
    beatDots.forEach((d, i) => { d.classList.toggle('on', i <= idx); d.classList.toggle('now', i === idx); d.classList.toggle('one', i === 0); });
  }

  // ---------- Netzwerk prüfen: passt die Ziel-IP zu einem Anschluss dieses Macs? ----------
  const ip4 = (s) => { const m = /^(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(String(s).trim()); return m ? ((+m[1] << 24) | (+m[2] << 16) | (+m[3] << 8) | +m[4]) >>> 0 : null; };
  function networkWarnings() {
    const ifs = (serverStatus && serverStatus.interfaces) || [];
    if (!serverStatus) return [];
    const warn = [], tgt = ip4(state.output.ip);
    const nets = ifs.map((i) => ({ ...i, a: ip4(i.address), m: ip4(i.netmask) })).filter((i) => i.a !== null && i.m !== null);
    const selfAssigned = nets.filter((i) => i.address.startsWith('169.254.'));
    for (const i of selfAssigned) warn.push(`Der Anschluss ${i.name} hat keine feste IP (${i.address}). Für den Decoder in den Systemeinstellungen → Netzwerk bei diesem Anschluss „Manuell“ einstellen, z. B. 192.168.1.100 / 255.255.255.0.`);
    if (tgt !== null && state.output.ip !== '255.255.255.255') {
      if (nets.some((i) => i.a === tgt)) warn.push(`Die Ziel-IP ${state.output.ip} ist die Adresse dieses Macs, nicht die des Decoders. Trag die IP des Decoders ein oder z. B. 192.168.1.255.`);
      else if (!nets.some((i) => ((i.a & i.m) >>> 0) === ((tgt & i.m) >>> 0))) warn.push(`Die Ziel-IP ${state.output.ip} liegt in keinem Netz dieses Macs – die Daten kommen so nicht beim Decoder an. Prüfe die IP am LAN-Anschluss.`);
    }
    // zwei Anschlüsse im selben Netz (z. B. WLAN und LAN beide 192.168.1.x)
    for (let x = 0; x < nets.length; x++) for (let y = x + 1; y < nets.length; y++) {
      const A = nets[x], B = nets[y];
      if (!A.address.startsWith('169.254.') && A.m === B.m && ((A.a & A.m) >>> 0) === ((B.a & B.m) >>> 0)) warn.push(`${A.name} und ${B.name} liegen im selben Netz (${A.address} / ${B.address}). Das kann Aussetzer verursachen – am besten das WLAN ausschalten.`);
    }
    return warn;
  }

  function renderStatus() {
    let text, cls;
    if (!connected) {
      text = 'Keine Verbindung zum Server – nur Vorschau'; cls = 'warn';
    } else if (!state.output.enabled) {
      text = 'Art-Net aus'; cls = 'warn';
    } else if (serverStatus && serverStatus.error) {
      text = 'Fehler: ' + serverStatus.error; cls = 'err';
    } else if (serverStatus && serverStatus.sending) {
      text = `Art-Net an ${serverStatus.ip} · ${serverStatus.universes} Univ. · ${serverStatus.fps} fps`; cls = 'ok';
    } else {
      text = 'Verbunden'; cls = 'ok';
    }
    const nw = connected ? networkWarnings() : [];
    if (nw.length && cls === 'ok') cls = 'warn';
    $('#conn').className = 'conn ' + cls;
    $('#conn span').textContent = text;
    $('#conn').title = nw.length ? text + '\n\n⚠ ' + nw.join('\n⚠ ') + '\n\n(Klick: Ausgabe einrichten)' : text + ' · Klick: Ausgabe einrichten';
    $('#netWarn').classList.toggle('hidden', !nw.length);
    $('#netWarn').innerHTML = nw.map((w) => `<div>⚠ ${esc(w)}</div>`).join('');
    const box = $('#outStatus');
    box.textContent = text;
    box.className = 'status ' + cls;
    const h = serverStatus && serverStatus.sending ? serverStatus.hiccups : 0;
    $('#outJitter').classList.toggle('hidden', !h);
    if (h) $('#outJitter').textContent = `⚠ ${h} Ruckler in der letzten Minute (längster ${serverStatus.maxGap} ms): Twilight wurde vom Mac kurz ausgebremst.`;

    const log = (serverStatus && serverStatus.netLog) || [];
    $('#netLog').classList.toggle('hidden', !log.length);
    $('#netLog').innerHTML = log.length ? '<b>Netzwerk-Protokoll (letzte 30 Min.)</b>' + log.slice().reverse()
      .map((e) => `<div><code>${new Date(e.at).toLocaleTimeString('de-DE')}</code> ${esc(e.text)}</div>`).join('') : '';
    if (typeof renderRemote === 'function') renderRemote();
    const ifs = serverStatus ? serverStatus.interfaces : [];
    $('#ifaces').innerHTML = ifs.length
      ? 'IP-Adressen dieses Computers: ' + ifs.map((i) => `<code>${esc(i.address)}</code> (${esc(i.name)})`).join(', ')
        + '. Der Decoder muss im selben Adressbereich sein.'
      : '';
  }

  // ---------- Clip-Deck (Effekte + Presets mit Live-Vorschau) ----------
  const TW = 32, TH = 18;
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
  let clips = [];
  // merkt sich, welche Clips gerade wirklich zu sehen sind – nur die bekommen eine Live-Vorschau
  const clipSeen = new WeakMap();
  const clipObserver = 'IntersectionObserver' in window
    ? new IntersectionObserver((list) => { for (const en of list) clipSeen.set(en.target, en.isIntersecting); })
    : null;

  function makeClip(name, thumbState, onClick, dragData) {
    const el = document.createElement('div');
    el.className = 'clip';
    if (dragData) {
      // Clip in "Weitere Effekte" ziehen
      el.draggable = true;
      el.addEventListener('dragstart', (e) => {
        e.dataTransfer.setData('text/x-clip', JSON.stringify(dragData));
        e.dataTransfer.effectAllowed = 'copy';
        document.body.classList.add('dragging-clip');
      });
      el.addEventListener('dragend', () => { document.body.classList.remove('dragging-clip'); clearStackMarks(); });
    }
    el.innerHTML = '<canvas></canvas><div class="name"></div>';
    el.querySelector('.name').textContent = name;
    el.title = name;
    const cv = el.querySelector('canvas');
    cv.width = TW; cv.height = TH;
    const clip = { el, ctx: cv.getContext('2d'), img: new ImageData(TW, TH), renderer: new E.Renderer(), thumbState };
    el.addEventListener('click', onClick);
    if (clipObserver) clipObserver.observe(el);
    clips.push(clip);
    return clip;
  }

  // kleines Zahnrad am Clip: Einstellungen öffnen, ohne den Clip live zu schalten
  function addGear(c, title, onClick) {
    const g = document.createElement('button');
    g.className = 'gear'; g.title = title;
    g.innerHTML = '<svg viewBox="0 0 16 16" width="12" height="12"><path fill="currentColor" d="M6.9 1h2.2l.4 1.9c.4.1.8.3 1.1.5l1.7-1 1.5 1.5-1 1.7c.2.3.4.7.5 1.1l1.9.4v2.2l-1.9.4c-.1.4-.3.8-.5 1.1l1 1.7-1.5 1.5-1.7-1c-.3.2-.7.4-1.1.5L9.1 15H6.9l-.4-1.9c-.4-.1-.8-.3-1.1-.5l-1.7 1-1.5-1.5 1-1.7c-.2-.3-.4-.7-.5-1.1L1 9.1V6.9l1.9-.4c.1-.4.3-.8.5-1.1l-1-1.7 1.5-1.5 1.7 1c.3-.2.7-.4 1.1-.5zM8 5.6a2.4 2.4 0 1 0 0 4.8 2.4 2.4 0 0 0 0-4.8z"/></svg>';
    g.addEventListener('click', (e) => { e.stopPropagation(); onClick(); });
    g.addEventListener('dblclick', (e) => e.stopPropagation());
    c.el.appendChild(g);
  }

  // Markierung für Effekte, die entlang der Streifen laufen (Komet, Lauflicht, Scanner …)
  function stripBadge(c, effect) {
    if (!E.EFFECTS[effect] || !E.EFFECTS[effect].strip) return;
    const b = document.createElement('span');
    b.className = 'strip-badge';
    b.title = 'Läuft entlang der Streifen';
    b.textContent = 'STREIFEN';
    c.el.appendChild(b);
  }

  // Der Pool-Bereich zeigt das laufende Preset im Pool – nur dann muss das Deck neu gebaut werden
  let lastDeckKey = '';
  const deckKey = () => JSON.stringify([state.live.poolId, state.live.poolId ? state.live.presetId : null]);
  // nur die Markierungen (läuft / wird bearbeitet) auffrischen, ohne die Clips neu zu bauen
  function markDeck() {
    const ec = editCtx();
    for (const el of $('#deck-effects').children) {
      const key = (el.dataset.midi || '').replace(/^effect:/, '');
      el.classList.toggle('active', key === state.effect && activePreset < 0);
      el.classList.toggle('editing', !ec.live && !ec.preset && ec.eff === key);
    }
    for (const el of $('#deck-presets').children) {
      if (!el.dataset.midi) continue;
      const id = el.dataset.midi.replace(/^preset:/, '');
      el.classList.toggle('active', activePreset >= 0 && state.presets[activePreset].id === id);
      el.classList.toggle('editing', !ec.live && !!ec.preset && ec.preset.id === id);
    }
  }
  // ---------- Suchen & Anpinnen in der Clip-Leiste ----------
  let clipQuery = '';
  const norm = (t) => String(t || '').toLowerCase();
  const matchesQuery = (...texts) => !clipQuery || texts.some((t) => norm(t).includes(clipQuery));
  const pinnedFirst = (list, isPinned) => [...list.filter(isPinned), ...list.filter((x) => !isPinned(x))];
  function addPin(c, pinned, toggle) {
    const b = document.createElement('button');
    b.className = 'pin'; b.type = 'button';
    b.title = pinned ? 'Lösen (steht dann nicht mehr vorne)' : 'Anpinnen: steht immer ganz vorne';
    b.innerHTML = '<svg viewBox="0 0 16 16" width="12" height="12"><path fill="currentColor" d="M10.3 1.3l4.4 4.4-1.4 1.4-.7-.7-2.5 2.5.3 3.2-1.4 1.4-2.6-2.6-3.4 3.4H2.2v-.8l3.4-3.4-2.6-2.6 1.4-1.4 3.2.3 2.5-2.5-.7-.7z"/></svg>';
    b.addEventListener('click', (e) => { e.stopPropagation(); toggle(); renderDeck(); sync(); });
    b.addEventListener('dblclick', (e) => e.stopPropagation());
    c.el.classList.toggle('pinned', pinned);
    c.el.appendChild(b);
  }
  function emptyNote(box, text) {
    const n = document.createElement('div');
    n.className = 'clips-empty'; n.textContent = text;
    box.appendChild(n);
  }
  const searchBox = $('#clipSearch');
  searchBox.addEventListener('input', () => { clipQuery = norm(searchBox.value.trim()); renderDeck(); });
  searchBox.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && searchBox.value) { e.preventDefault(); e.stopPropagation(); searchBox.value = ''; clipQuery = ''; renderDeck(); }
    else if (e.key === 'Escape') searchBox.blur();
  });

  function renderDeck() {
    lastDeckKey = deckKey();
    if (clipObserver) clipObserver.disconnect();
    clips = [];
    const ec = editCtx();
    const fx = $('#deck-effects');
    fx.innerHTML = '';
    const effKeys = pinnedFirst(Object.keys(E.EFFECTS), (k) => (state.pins || []).includes(k))
      .filter((k) => matchesQuery(E.EFFECTS[k].name, k));
    if (!effKeys.length) emptyNote(fx, `Kein Effekt passt zu „${searchBox.value.trim()}“.`);
    for (const key of effKeys) {
      const def = E.EFFECTS[key];
      const c = makeClip(def.name, () => ({ effect: key, effectParams: state.effectParams, stacks: state.stacks, clock: state.clock }), () => {
        const now = Date.now();
        state.transition = E.fadeTransition(state, now, now, state.xfade); // weich überblenden (Soft Switch)
        state.effect = key; activePreset = -1; editTarget = null; state.live = { poolId: null, presetId: null, history: [], nextAt: null, seq: (state.live.seq || 0) + 1 };
        renderDeck(); renderParams(); renderPoolsTab(); sync();
      }, { kind: 'effect', key });
      c.el.classList.toggle('active', key === state.effect && activePreset < 0);
      stripBadge(c, key);
      c.el.classList.toggle('editing', !ec.live && !ec.preset && ec.eff === key);
      c.el.dataset.midi = 'effect:' + key;
      addGear(c, 'Einstellungen öffnen, ohne den Effekt live zu schalten', () => editClip({ kind: 'effect', key }));
      addPin(c, (state.pins || []).includes(key), () => { const pins = state.pins || []; state.pins = pins.includes(key) ? pins.filter((k) => k !== key) : [...pins, key]; });
      c.box = fx;
      fx.appendChild(c.el);
    }

    const pr = $('#deck-presets');
    pr.innerHTML = '';
    const addPresetClip = (p, idx) => {
      const c = makeClip(p.name, () => ({ effect: p.effect, effectParams: { [p.effect]: p.params }, stacks: { [p.effect]: p.stack }, clock: state.clock }), () => {
        if (p.flash) return; // Flash: läuft nur, solange gedrückt (siehe flashButton)
        const now = Date.now();
        E.applyPreset(state, p, null, now, now); // sofort, mit Überblenden (Soft Switch)
        activePreset = idx; editTarget = null;
        renderDeck(); renderParams(); renderPoolsTab(); sync();
      }, p.flash ? null : { kind: 'preset', id: p.id });
      c.el.classList.toggle('active', idx === activePreset);
      stripBadge(c, p.effect);
      c.el.classList.toggle('editing', !ec.live && ec.preset === p);
      c.el.dataset.midi = 'preset:' + p.id;
      addGear(c, 'Einstellungen & Tags öffnen, ohne das Preset live zu schalten', () => editClip({ kind: 'preset', id: p.id }));
      if (p.flash) {
        c.el.classList.add('flash-clip');
        const badge = document.createElement('span');
        badge.className = 'flash-badge'; badge.textContent = 'FLASH';
        c.el.appendChild(badge);
        flashButton(c.el, p);
        c.el.title = `${p.name} (Flash) – gedrückt halten · Doppelklick zum Umbenennen`;
      }
      c.el.title = `${p.name} (${E.EFFECTS[p.effect].name}) – Doppelklick zum Umbenennen`;
      c.el.addEventListener('dblclick', () => {
        const name = prompt('Neuer Name:', p.name);
        if (name) { p.name = name; renderDeck(); renderPoolsTab(); sync(); }
      });
      const del = document.createElement('button');
      del.className = 'del'; del.textContent = '×'; del.title = 'Preset löschen';
      del.onclick = (e) => {
        e.stopPropagation();
        askDanger(`Preset „${p.name}“ löschen?`, 'Mit ⌘Z lässt es sich zurückholen.', 'Löschen', () => {
          const i = state.presets.indexOf(p); if (i < 0) return;
          state.presets.splice(i, 1);
          if (activePreset === i) activePreset = -1; else if (activePreset > i) activePreset--;
          renderDeck(); renderPoolsTab(); sync();
        });
      };
      c.el.appendChild(del);
      addPin(c, p.pinned, () => { p.pinned = !p.pinned; });
      c.box = pr;
      pr.appendChild(c.el);
    };
    // Sortieren (Neueste / Name / Tags) und nach Tags filtern (mehrere = oder)
    renderPresetFilter();
    const shown = state.presets.filter((p) => matchesQuery(p.name, E.EFFECTS[p.effect].name, ...p.tags));
    if (state.presets.length && !shown.length) emptyNote(pr, `Kein Preset passt zu „${searchBox.value.trim()}“.`);
    for (const [head, all] of presetGroups(shown)) {
      const list = pinnedFirst(all, (p) => p.pinned);
      if (head) {
        const h = document.createElement('div');
        h.className = 'clip-folder';
        h.innerHTML = '<span></span>';
        h.firstChild.textContent = head;
        if (head !== 'Ohne Tag' || allTags().includes(head)) {
          // Tag umbenennen: Doppelklick auf die Überschrift oder ✎ – gilt für alle Presets mit diesem Tag
          h.title = 'Doppelklick: Tag umbenennen';
          h.addEventListener('dblclick', () => renameTag(head));
          const ed = document.createElement('button');
          ed.className = 'tag-rename'; ed.textContent = '✎'; ed.title = 'Tag umbenennen';
          ed.onclick = () => renameTag(head);
          h.appendChild(ed);
        }
        pr.appendChild(h);
      }
      for (const p of list) addPresetClip(p, state.presets.indexOf(p));
    }

    // Pools: Klick startet den Pool, Klick auf den laufenden Pool = Weiter
    const pl = $('#deck-pools');
    pl.innerHTML = '';
    for (const pool of state.pools) {
      if (!matchesQuery(pool.name, ...pool.tags)) continue;
      const list = E.poolPresets(state, pool);
      const live = state.live.poolId === pool.id;
      const cur = (live && list.find((x) => x.id === state.live.presetId)) || list[0];
      const thumb = cur ? () => ({ effect: cur.effect, effectParams: { [cur.effect]: cur.params }, stacks: { [cur.effect]: cur.stack }, clock: state.clock })
        : () => ({ effect: 'solid', effectParams: { solid: { color1: '#000000' } }, clock: state.clock });
      const c = makeClip(pool.name, thumb, () => { if (!live) playPool(pool, 0); });
      c.el.classList.add('pool-clip');
      c.el.dataset.midi = 'pool:' + pool.id;
      c.el.classList.toggle('active', live);
      addGear(c, 'Einstellungen dieses Effekt-Pools öffnen', () => { editPoolId = pool.id; showPanel('pools'); renderPoolsTab(); });
      c.el.title = live ? 'Läuft gerade – Steuerung im Fenster „Effekt-Pools“' : `Klick: Effekt-Pool starten (${list.length} Presets)`;
      const info = document.createElement('div');
      info.className = 'pool-cue';
      info.textContent = cur ? `${live ? `${list.indexOf(cur) + 1}/${list.length} · ` : `${list.length} Presets · `}${cur.name}` : 'leer';
      c.el.appendChild(info);
      c.box = pl;
      pl.appendChild(c.el);
    }
    const addP = document.createElement('div');
    addP.className = 'clip add';
    addP.title = 'Neuen Effekt-Pool anlegen';
    addP.innerHTML = '<b>＋</b><span>Effekt-Pool</span>';
    addP.onclick = addPool;
    pl.appendChild(addP);
    renderDmxDeck();
  }

  function drawClips(dt, now) {
    for (const c of clips) {
      if (clipObserver ? !clipSeen.get(c.el) : c.box.offsetParent === null) continue; // nicht zu sehen
      const colors = c.renderer.step(c.thumbState(), thumbMap, dt, null, now);
      const d = c.img.data;
      for (let k = 0; k < TW * TH; k++) {
        d[k * 4] = colors[k * 3] * 255; d[k * 4 + 1] = colors[k * 3 + 1] * 255; d[k * 4 + 2] = colors[k * 3 + 2] * 255; d[k * 4 + 3] = 255;
      }
      c.ctx.putImageData(c.img, 0, 0);
    }
  }

  // ---------- Presets sortieren und nach Tags filtern ----------
  // sort: 'new' = neueste zuerst, 'name' = A–Z, 'tags' = je Tag eine Gruppe (Presets mit mehreren Tags stehen mehrfach)
  // tags: gewählte Tags (mehrere = oder), leer = alle. Wird je Computer gemerkt.
  const PRESET_VIEW_KEY = 'twilight-preset-view2';
  let presetView = { sort: 'new', tags: [] };
  try { const v = JSON.parse(localStorage.getItem(PRESET_VIEW_KEY)); if (v && typeof v === 'object') presetView = { sort: ['new', 'name', 'tags'].includes(v.sort) ? v.sort : 'new', tags: Array.isArray(v.tags) ? v.tags.map(String) : [] }; } catch {}
  const savePresetView = () => { try { localStorage.setItem(PRESET_VIEW_KEY, JSON.stringify(presetView)); } catch {} };
  const byName = (a, b) => a.name.localeCompare(b.name, 'de', { numeric: true });
  // Liefert [[Überschrift oder null, Presets], …]
  function presetGroups(presets) {
    const tags = allTags();
    const sel = presetView.tags.filter((t) => tags.includes(t));
    const list = sel.length ? presets.filter((p) => p.tags.some((t) => sel.includes(t))) : presets.slice();
    if (presetView.sort === 'name') return [[null, list.sort(byName)]];
    if (presetView.sort === 'tags') {
      const groups = (sel.length ? sel.slice().sort((a, b) => a.localeCompare(b, 'de')) : tags).map((t) => [t, list.filter((p) => p.tags.includes(t)).sort(byName)]);
      const rest = list.filter((p) => !p.tags.length).sort(byName);
      if (rest.length) groups.push(['Ohne Tag', rest]);
      return groups.filter(([, l]) => l.length);
    }
    return [[null, list.reverse()]]; // neueste zuerst (neue Presets kommen ans Ende der Liste)
  }
  // Tag umbenennen – bei allen Presets (und Pools). Gibt es den neuen Namen schon, werden beide Tags zusammengelegt.
  function renameTag(old) {
    const name = (prompt(`Tag „${old}“ umbenennen in:`, old) || '').trim();
    if (!name || name === old) return;
    const swap = (list) => [...new Set(list.map((t) => (t === old ? name : t)))];
    for (const p of state.presets) if (p.tags.includes(old)) p.tags = swap(p.tags);
    for (const pl of state.pools) if (pl.tags.includes(old)) pl.tags = swap(pl.tags);
    if (presetView.tags.includes(old)) { presetView.tags = swap(presetView.tags); savePresetView(); }
    renderDeck(); renderParams(); sync();
  }
  function renderPresetFilter() {
    const box = $('#presetFilter');
    const tags = allTags(), presetsTab = $('[data-deck="presets"]').classList.contains('active');
    box.classList.toggle('hidden', !state.presets.length || !presetsTab);
    // + unten in der Ecke (Effekte und Presets): aktuellen Effekt als Preset speichern
    $('#presetAdd').classList.toggle('hidden', $('[data-deck="pools"]')?.classList.contains('active') || $('[data-deck="dmx"]')?.classList.contains('active') || false);
    box.innerHTML = '';
    // Tags als kleine Schildchen: antippen = filtern (mehrere = oder). Nur bei „Sortieren: Tags“ – klappen dann weich auf
    const showTags = presetView.sort === 'tags';
    if (tags.length) {
      const chips = document.createElement('div');
      const wasShown = renderPresetFilter.shown;
      // einfach auf- bzw. wegploppen mit kurzem Ein-/Ausblenden (0,1 s)
      chips.className = 'tag-pills' + (showTags ? (wasShown ? '' : ' fade-in') : (wasShown ? ' fade-out' : ' hidden'));
      if (!showTags && wasShown) chips.addEventListener('animationend', () => chips.classList.add('hidden'), { once: true });
      // nicht nochmal blenden, wenn die Leiste gleich wieder neu gezeichnet wird
      chips.addEventListener('animationend', () => chips.classList.remove('fade-in'), { once: true });
      for (const t of tags) {
        const b = document.createElement('button');
        b.className = 'tag-pill';
        b.textContent = t;
        const on = presetView.tags.includes(t);
        b.classList.toggle('on', on);
        b.onclick = () => { presetView.tags = on ? presetView.tags.filter((x) => x !== t) : [...presetView.tags.filter((x) => tags.includes(x)), t]; savePresetView(); renderDeck(); };
        chips.appendChild(b);
      }
      box.appendChild(chips);
    }
    renderPresetFilter.shown = showTags;
    // Sortieren als kleines Auswahlmenü
    const lab = document.createElement('label');
    lab.className = 'preset-sort';
    lab.innerHTML = '<span>Sortieren</span><select><option value="new">Neueste</option><option value="name">Name</option><option value="tags">Tags</option></select>';
    const sel = lab.querySelector('select');
    sel.value = presetView.sort;
    sel.onchange = () => {
      presetView.sort = sel.value;
      if (sel.value !== 'tags') presetView.tags = []; // Tags ausgeblendet → auch nicht mehr danach filtern
      savePresetView(); renderDeck();
    };
    box.appendChild(lab);
  }


  for (const b of document.querySelectorAll('[data-deck]')) {
    b.onclick = () => {
      for (const o of document.querySelectorAll('[data-deck]')) o.classList.toggle('active', o === b);
      renderPresetFilter();
      $('#deck-effects').classList.toggle('hidden', b.dataset.deck !== 'effects');
      $('#deck-presets').classList.toggle('hidden', b.dataset.deck !== 'presets');
      $('#deck-pools').classList.toggle('hidden', b.dataset.deck !== 'pools');
      $('#dmxWrap').classList.toggle('hidden', b.dataset.deck !== 'dmx');
      renderDmxEdit();
    };
  }

  // ---------- Pools (Cue-Listen aus Tags) ----------
  let editPoolId = null;
  const deepCopy = (o) => JSON.parse(JSON.stringify(o));
  const poolById = (id) => state.pools.find((p) => p.id === id) || null;
  const allTags = () => [...new Set(state.presets.flatMap((p) => p.tags))].sort((a, b) => a.localeCompare(b, 'de'));

  // Preset abspielen – mit "Wechsel auf …" und Überblendzeit des Pools
  function goToPreset(preset, pool) {
    const now = Date.now();
    E.applyPreset(state, preset, pool, now, E.quantTime(state.clock, state.quant, now));
    afterCue();
  }

  // dir: 0 = Pool starten, 1 = weiter, -1 = zurück
  function playPool(pool, dir) {
    const now = Date.now();
    if (!E.cuePool(state, pool, dir, now, E.quantTime(state.clock, state.quant, now))) {
      alert(`Im Effekt-Pool „${pool.name}“ sind noch keine Presets.\nGib Presets im Fenster „Effekt“ unter „Preset & Tags“ einen dieser Tags: ${pool.tags.join(', ') || '(noch keine Tags gewählt)'}`);
      return;
    }
    afterCue();
  }

  function afterCue() {
    state.live.clickAt = Date.now();
    activePreset = state.presets.findIndex((p) => p.id === state.live.presetId);
    renderDeck(); renderParams(); renderPoolsTab(); sync();
  }

  // Tempo oder START geändert: nächsten automatischen Wechsel neu berechnen
  function refreshAuto() {
    const pool = poolById(state.live.poolId);
    if (pool && pool.auto) state.live.nextAt = E.nextAutoAt(state, pool, Date.now());
  }

  function cueStep(dir) {
    const pool = poolById(state.live.poolId);
    if (pool) playPool(pool, dir);
  }
  $('#cueNext').onclick = () => cueStep(1);
  $('#cuePrev').onclick = () => cueStep(-1);
  $('#cueStop').onclick = () => { state.live = { poolId: null, presetId: state.live.presetId, history: [], nextAt: null, seq: (state.live.seq || 0) + 1 }; renderDeck(); renderPoolsTab(); sync(); };
  $('#quant').addEventListener('change', (e) => { state.quant = e.target.value; sync(); });
  // Überblenden ("Soft Switch") oben in der Leiste: jeder Wechsel blendet so lange weich über
  const xfadeFmt = (v) => (Number(v) > 0 ? `${Number(v) < 10 ? Number(v).toFixed(1).replace('.', ',') : Math.round(v)} s` : 'aus');
  function renderXfade() {
    const input = $('#xfade');
    // beim Ziehen die Regler-Stellung nicht zurücksetzen – Balken und Anzeige aber immer mitführen
    const dragging = input.closest('.vbar').classList.contains('dragging') || (document.activeElement === input && input.matches(':active'));
    if (!dragging && E.xfadeFromPos(input.value) !== (state.xfade || 0)) input.value = E.xfadeToPos(state.xfade || 0);
    fillBar(input);
    $('#xfadeVal').textContent = xfadeFmt(state.xfade || 0);
  }
  // Regler-Stellung (0–1, mit Kurve) ↔ Sekunden; ✎ / Rechtsklick tippt Sekunden ein
  $('#xfade').closest('.vbar')._map = { to: E.xfadeFromPos, from: E.xfadeToPos, min: 0, max: E.XFADE_MAX, unit: 's' };
  $('#xfade').addEventListener('input', (e) => { state.xfade = E.xfadeFromPos(e.target.value); renderXfade(); sync(); });
  $('#xfade').addEventListener('dblclick', () => { state.xfade = 0; renderXfade(); sync(); });

  // Live-Anzeige: Pool, laufendes Preset (grün), was als Nächstes kommt, ruhiger Fortschrittsbalken bis zum Wechsel
  const lastLive = {};
  const setText = (id, text) => { if (lastLive[id] !== text) { lastLive[id] = text; $('#' + id).textContent = text; } };
  function updateCueStatus(now) {
    const tr = state.transition;
    const pool = poolById(state.live.poolId);
    const preset = state.presets.find((p) => p.id === state.live.presetId);
    const pending = tr && now < tr.at;
    // während auf den Wechsel gewartet wird, läuft noch das vorige Preset bzw. der vorige Effekt
    const prev = pending ? state.presets.find((p) => p.id === state.live.prevPresetId) : null;
    const current = pending ? (prev ? prev.name : E.EFFECTS[tr.from.effect].name) : preset ? preset.name : E.EFFECTS[state.effect].name;
    setText('livePool', pool ? pool.name : preset ? 'Preset' : 'Kein Effekt-Pool aktiv');
    setText('livePreset', pool || preset || pending ? current : '');
    setText('liveNext', pending && preset ? `Als Nächstes: ${preset.name}` : '');
    setText('liveAuto', pool ? (pool.auto ? `alle ${pool.auto} ${pool.auto === 1 ? 'Takt' : 'Takte'}` : 'manuell') : '');
  }

  function addPool() {
    const tags = allTags();
    // erster Tag, für den es noch keinen Pool gibt, sonst "Pool n"
    const name = tags.find((t) => !state.pools.some((p) => p.name === t)) || `Effekt-Pool ${state.pools.length + 1}`;
    const pool = { id: E.newId(), name, tags: tags.includes(name) ? [name] : [], order: [], mode: 'seq', fade: 0, auto: 8 };
    state.pools.push(pool);
    editPoolId = pool.id;
    sync(); renderPoolsTab(); renderDeck();
    showPanel('pools');
    const input = $('#poolName');
    if (input) { input.focus(); input.select(); }
  }
  $('#addPool').onclick = (e) => { e.stopPropagation(); addPool(); };

  function renderPoolsTab() {
    // Liste der Pools
    const list = $('#poolList');
    list.innerHTML = state.pools.length ? '' : '<div class="empty">Noch keine Effekt-Pools. Ein Effekt-Pool sammelt alle Presets mit bestimmten Tags und spielt sie wie eine Cue-Liste ab.</div>';
    let ed = null;
    for (const pool of state.pools) {
      const b = document.createElement('button');
      const open = pool.id === editPoolId, isLive = state.live.poolId === pool.id;
      b.className = 'list-row pool-row' + (open ? ' open' : '') + (isLive ? ' is-live' : '');
      b.innerHTML = `<i class="pool-chev">${open ? '▾' : '▸'}</i><span class="pool-name"></span><small></small>`;
      b.querySelector('.pool-name').textContent = pool.name;
      b.querySelector('small').textContent = `${E.poolPresets(state, pool).length} Presets`;
      b.title = open ? 'Einstellungen zuklappen' : 'Einstellungen dieses Effekt-Pools öffnen';
      b.onclick = () => { editPoolId = open ? null : pool.id; renderPoolsTab(); };
      list.appendChild(b);
      if (open) { ed = document.createElement('div'); ed.className = 'pool-editor'; list.appendChild(ed); }
    }

    // Einstellungen des gewählten Pools (eingerückt direkt darunter)
    const pool = poolById(editPoolId);
    if (pool && ed) {
      const tags = allTags();
      const cues = E.poolPresets(state, pool);
      ed.innerHTML = `
          <div class="pool-editor-body">
            <label class="row"><span>Name</span><input type="text" id="poolName"></label>
            <div class="row"><span>Tags</span><div class="chips" id="poolTags"></div></div>
            <div id="poolMode"></div>
            <label class="row"><span>Automatisch</span>
              <select id="poolAuto" style="width:130px" title="Nach wie vielen Takten das nächste Preset kommt (gezählt ab START)">
                <option value="0">Aus (manuell)</option><option value="1">jeden Takt</option><option value="2">alle 2 Takte</option>
                <option value="4">alle 4 Takte</option><option value="8">alle 8 Takte</option><option value="16">alle 16 Takte</option><option value="32">alle 32 Takte</option>
              </select></label>
            <div id="poolFade"></div>
          </div>
          <div class="cue-head"><span>Cue-Liste</span></div>
          <div class="cue-list" id="cueList"></div>
          <div class="pool-editor-foot"><button class="btn danger wide" id="poolDel">Effekt-Pool löschen</button></div>`;
      $('#poolName').value = pool.name;
      $('#poolName').addEventListener('input', (e) => {
        pool.name = e.target.value;
        const row = document.querySelector('#poolList .pool-row.open .pool-name');
        if (row) row.textContent = pool.name;
        sync(); renderDeck();
      });
      $('#poolName').addEventListener('change', renderPoolsTab);
      const chips = $('#poolTags');
      if (!tags.length) chips.innerHTML = '<small class="hint-text">Noch keine Tags – vergib sie im Fenster „Effekt“ unter „Preset &amp; Tags“.</small>';
      for (const t of tags) {
        const c = document.createElement('button');
        c.className = 'chip' + (pool.tags.includes(t) ? ' on' : '');
        c.textContent = t;
        c.onclick = () => {
          pool.tags = pool.tags.includes(t) ? pool.tags.filter((x) => x !== t) : [...pool.tags, t];
          sync(); renderPoolsTab(); renderDeck();
        };
        chips.appendChild(c);
      }
      $('#poolAuto').value = String(pool.auto);
      $('#poolAuto').onchange = (e) => {
        pool.auto = Number(e.target.value);
        if (state.live.poolId === pool.id) state.live.nextAt = E.nextAutoAt(state, pool, Date.now());
        sync(); renderPoolsTab();
      };
      $('#poolMode').appendChild(segRow('Reihenfolge', [['seq', 'Liste'], ['random', 'Zufall']], pool.mode, (v) => { pool.mode = v; sync(); renderPoolsTab(); }));
      $('#poolFade').appendChild(sliderRow('Überblenden', { min: 0, max: 10, step: 0.1, fmt: (v) => `${Number(v).toFixed(1)} s` }, pool.fade, 0, (v) => { pool.fade = v; sync(); }));
      $('#poolDel').onclick = (e) => {
        e.stopPropagation();
        askDanger(`Effekt-Pool „${pool.name}“ löschen?`, 'Die Presets darin bleiben erhalten.', 'Löschen', () => {
          state.pools = state.pools.filter((p) => p !== pool);
          if (state.live.poolId === pool.id) state.live.poolId = null;
          editPoolId = null;
          sync(); renderPoolsTab(); renderDeck();
        });
      };
      // Cue-Liste mit Reihenfolge
      const cl = $('#cueList');
      if (!cues.length) cl.innerHTML = '<div class="empty">Keine Presets mit diesen Tags.</div>';
      cues.forEach((p, i) => {
        const row = document.createElement('div');
        const isLive = state.live.poolId === pool.id && state.live.presetId === p.id;
        row.className = 'cue-row' + (isLive ? ' live' : '');
        row.innerHTML = `<span class="cue-no">${i + 1}</span><span class="cue-name"></span>
          <button class="btn mini" data-a="play" title="Jetzt abspielen">▶</button>
          <button class="btn mini" data-a="edit" title="Einstellungen &amp; Tags dieses Presets">⚙</button>
          <button class="btn mini" data-a="up" title="Nach oben" ${i === 0 ? 'disabled' : ''}>↑</button>
          <button class="btn mini" data-a="down" title="Nach unten" ${i === cues.length - 1 ? 'disabled' : ''}>↓</button>`;
        row.querySelector('.cue-name').textContent = p.name;
        const move = (d) => {
          const ids = cues.map((x) => x.id);
          [ids[i], ids[i + d]] = [ids[i + d], ids[i]];
          pool.order = ids;
          sync(); renderPoolsTab(); renderDeck();
        };
        row.querySelector('[data-a=play]').onclick = () => goToPreset(p, pool);
        row.querySelector('[data-a=edit]').onclick = () => editClip({ kind: 'preset', id: p.id });
        row.querySelector('[data-a=up]').onclick = () => move(-1);
        row.querySelector('[data-a=down]').onclick = () => move(1);
        cl.appendChild(row);
      });
      if (pool.mode === 'random' && cues.length) {
        const n = document.createElement('p');
        n.className = 'note'; n.style.margin = '6px 10px';
        n.textContent = 'Zufall: „Weiter“ wählt ein zufälliges anderes Preset, „Zurück“ geht den Verlauf zurück.';
        cl.appendChild(n);
      }
    }

    $('#tagList').innerHTML = allTags().map((t) => `<option value="${esc(t)}">`).join('');
    applyCollapse($('#tab-pools'));
  }

  // ---------- Flash: Preset überschreibt alles, solange es gedrückt ist ----------
  function sendFlash() { if (connected) ws.send(JSON.stringify({ type: 'flash', flash: flashNow })); }
  function startFlash(p) {
    flashNow = { id: E.newId(), presetId: p.id, effect: p.effect, params: deepCopy(p.params || {}), stack: deepCopy(p.stack || []), mode: p.flashMode };
    sendFlash(); markFlashClips();
  }
  function endFlash(p) {
    if (!flashNow || (p && flashNow.presetId !== p.id)) return;
    flashNow = null;
    sendFlash(); markFlashClips();
  }
  function markFlashClips() {
    for (const el of document.querySelectorAll('.flash-clip, .flash-test')) el.classList.toggle('flashing', !!flashNow && el.dataset.flashId === flashNow.presetId);
  }
  // Maus/Finger gedrückt = Flash an, loslassen = aus
  let mouseFlash = null;
  function flashButton(el, p) {
    el.dataset.flashId = p.id;
    el.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 || midi.learn || e.target.closest('.gear, .del')) return;
      mouseFlash = p; startFlash(p);
    });
  }
  const releaseMouseFlash = () => { if (mouseFlash) { endFlash(mouseFlash); mouseFlash = null; } };
  window.addEventListener('pointerup', releaseMouseFlash);
  window.addEventListener('pointercancel', releaseMouseFlash);
  window.addEventListener('blur', releaseMouseFlash);

  // ---------- Was zeigt das Effekt-Fenster? ----------
  // null = das, was gerade live läuft. Über das Zahnrad an einem Clip kann man einen Effekt oder ein Preset
  // bearbeiten, ohne es live zu schalten: { kind: 'effect', key } oder { kind: 'preset', id }
  function editCtx() {
    const t = editTarget;
    if (t && t.kind === 'preset') {
      const p = state.presets.find((x) => x.id === t.id);
      if (p) { p.params = p.params || {}; return { eff: p.effect, preset: p, live: activePreset >= 0 && state.presets[activePreset] === p }; }
    }
    if (t && t.kind === 'effect' && E.EFFECTS[t.key] && !(t.key === state.effect && activePreset < 0)) return { eff: t.key, preset: null, live: false };
    editTarget = null;
    const p = activePreset >= 0 ? state.presets[activePreset] : null;
    if (p && p.effect === state.effect) { p.params = p.params || {}; return { eff: state.effect, preset: p, live: true }; }
    return { eff: state.effect, preset: null, live: true };
  }
  // Zustand, aus dem die Werte gelesen werden (beim Preset: seine eigenen Werte)
  const ctxState = (c) => (c.preset ? { effectParams: { [c.eff]: c.preset.params } } : state);
  const ctxKey = (c) => (c.preset ? 'p:' + c.preset.id : 'e:' + c.eff);
  // Stapel weiterer Effekte des gerade gezeigten Effekts bzw. Presets
  function ctxStack(c) {
    if (c.preset) return (c.preset.stack = c.preset.stack || []);
    return (state.stacks[c.eff] = state.stacks[c.eff] || []);
  }
  // nach einer Änderung am Stapel: läuft das Preset gerade, bekommt die Ausgabe den neuen Stapel auch
  function stackChanged(c) {
    if (c.preset && c.live) state.stacks[c.eff] = deepCopy(c.preset.stack);
    sync();
  }

  function editClip(target) {
    editTarget = target;
    editCtx(); // fällt auf "live" zurück, wenn das Ziel gerade sowieso live läuft
    showPanel('effect');
    renderParams(); renderDeck();
  }
  function goLiveFromEdit() {
    const c = editCtx();
    const el = document.querySelector(`[data-midi="${CSS.escape(c.preset ? 'preset:' + c.preset.id : 'effect:' + c.eff)}"]`);
    if (el) el.click();
  }

  function renderEditBar() { $('#editBar').classList.add('hidden'); }

  // Preset & Tags – direkt beim Effekt
  function tagChips(box, tags, onChange) {
    for (const t of tags) {
      const c = document.createElement('span');
      c.className = 'chip on tag';
      c.innerHTML = `<span></span><button title="Tag entfernen">×</button>`;
      c.firstChild.textContent = t;
      c.lastChild.onclick = () => onChange(tags.filter((x) => x !== t));
      box.appendChild(c);
    }
    const input = document.createElement('input');
    input.type = 'text'; input.className = 'tag-input'; input.placeholder = '+ Tag';
    input.autocomplete = 'off'; input.spellcheck = false;
    let done = false;
    const addTag = (v) => {
      if (done) return;
      const t = String(v ?? input.value).trim();
      closeTagMenu();
      if (t && !tags.includes(t)) { done = true; onChange([...tags, t], true); } else input.value = '';
    };
    // eigene Vorschlagsliste: klappt unter dem Feld auf, alphabetisch, scrollbar, filtert beim Tippen
    const suggestions = () => {
      const q = input.value.trim().toLowerCase();
      return allTags().filter((t) => !tags.includes(t) && (!q || t.toLowerCase().includes(q)));
    };
    const show = () => openTagMenu(input, suggestions(), addTag);
    input.addEventListener('focus', show);
    input.addEventListener('input', show);
    input.addEventListener('blur', () => { closeTagMenu(); if (input.value.trim()) addTag(); });
    input.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); moveTagMenu(e.key === 'ArrowDown' ? 1 : -1); }
      else if (e.key === 'Enter') { e.preventDefault(); addTag(tagMenuPick() ?? input.value); }
      else if (e.key === 'Escape') { if (tagMenu.el) { e.stopPropagation(); closeTagMenu(); } else input.blur(); }
    });
    box.appendChild(input);
    return input;
  }

  // ---------- Vorschlagsliste für Tags ----------
  const tagMenu = { el: null, items: [], hi: -1 };
  function openTagMenu(input, items, pick) {
    closeTagMenu();
    if (!items.length) return;
    const el = document.createElement('div');
    el.className = 'tag-menu';
    items.forEach((t, i) => {
      const it = document.createElement('div');
      it.className = 'tag-menu-item';
      it.textContent = t;
      it.addEventListener('mousedown', (e) => { e.preventDefault(); pick(t); }); // mousedown: bevor das Feld den Fokus verliert
      it.addEventListener('mousemove', () => { if (tagMenu.hi !== i) { tagMenu.hi = i; markTagMenu(); } });
      el.appendChild(it);
    });
    document.body.appendChild(el);
    // unter dem Feld; reicht der Platz nach unten nicht, wird die Liste kürzer (scrollt)
    const r = input.getBoundingClientRect();
    el.style.left = Math.min(r.left, window.innerWidth - 170) + 'px';
    el.style.top = r.bottom + 2 + 'px';
    el.style.minWidth = Math.max(140, r.width) + 'px';
    el.style.maxHeight = Math.max(80, Math.min(200, window.innerHeight - r.bottom - 10)) + 'px';
    Object.assign(tagMenu, { el, items, hi: -1 });
  }
  function closeTagMenu() { if (tagMenu.el) tagMenu.el.remove(); Object.assign(tagMenu, { el: null, items: [], hi: -1 }); }
  function markTagMenu() {
    [...tagMenu.el.children].forEach((c, i) => c.classList.toggle('hi', i === tagMenu.hi));
    const c = tagMenu.el.children[tagMenu.hi];
    if (c) c.scrollIntoView({ block: 'nearest' });
  }
  function moveTagMenu(d) {
    if (!tagMenu.el) return;
    tagMenu.hi = Math.max(0, Math.min(tagMenu.items.length - 1, tagMenu.hi + d));
    markTagMenu();
  }
  const tagMenuPick = () => (tagMenu.el && tagMenu.hi >= 0 ? tagMenu.items[tagMenu.hi] : null);
  window.addEventListener('resize', closeTagMenu);
  document.addEventListener('scroll', (e) => { if (e.target !== tagMenu.el) closeTagMenu(); }, true);

  function renderPresetBox(c) {
    const box = $('#presetBox');
    box.innerHTML = '';
    $('#presetHead').textContent = c.preset ? 'Preset & Tags' : 'Als Preset speichern';
    const p = c.preset;
    if (draftFor !== ctxKey(c)) { draftTags = []; draftFlash = false; draftFor = ctxKey(c); }
    box.innerHTML = `
      <label class="row"><span>Name</span><input type="text" id="presetName"></label>
      <label class="row" title="Flash: läuft nur, solange das Pad oder der Clip gedrückt ist, und überschreibt dabei alle anderen Effekte"><span>Flash</span>
        <span class="flash-opt"><input type="checkbox" class="switch" id="presetFlash"><small>nur solange gedrückt</small></span></label>
      <div class="row tags-row"><span>Tags</span><div class="chips" id="presetTagChips"></div></div>
      <div class="row hint-row hidden" id="presetPools"><span></span><small></small></div>
      <div class="btn-row" id="presetBtns"></div>`;
    const name = $('#presetName');
    name.value = p ? p.name : E.EFFECTS[c.eff].name;
    const refocus = (again) => { if (again) { const i = $('#presetTagChips .tag-input'); if (i) i.focus(); } };
    if (p) {
      name.addEventListener('input', () => { p.name = name.value; sync(); });
      name.addEventListener('change', () => { if (!p.name.trim()) p.name = E.EFFECTS[p.effect].name; renderDeck(); renderPoolsTab(); renderParams(); });
      $('#presetFlash').checked = p.flash;
      flashModeRow(p.flash, p.flashMode, (v) => { p.flashMode = v; sync(); renderPresetBox(c); });
      $('#presetFlash').onchange = (e) => {
        p.flash = e.target.checked;
        // ein Flash läuft nie dauerhaft: war es live, bleibt der Effekt einfach ohne Preset stehen
        if (p.flash && activePreset >= 0 && state.presets[activePreset] === p) { activePreset = -1; state.live = { ...state.live, presetId: null, seq: (state.live.seq || 0) + 1 }; editTarget = { kind: 'preset', id: p.id }; }
        sync(); renderDeck(); renderParams(); renderPoolsTab();
      };
      tagChips($('#presetTagChips'), p.tags, (tags, again) => { p.tags = tags; sync(); renderPresetBox(c); renderDeck(); renderPoolsTab(); refocus(again); });
      // In welchen Effekt-Pools landet das Preset?
      const pools = state.pools.filter((pl) => E.poolPresets(state, pl).includes(p)).map((pl) => pl.name);
      const hint = $('#presetPools');
      if (!E.POOLS) hint.remove(); else hint.classList.remove('hidden');
      hint.querySelector('span').textContent = 'Effekt-Pools';
      hint.querySelector('small').textContent = p.flash ? 'Flash-Presets laufen nicht in Effekt-Pools'
        : pools.length ? pools.join(', ') : p.tags.length ? 'noch in keinem' : 'Tags bestimmen, in welchen Effekt-Pools es landet';
      const btns = $('#presetBtns');
      btns.innerHTML = (p.flash ? '<button class="btn flash-test" id="presetTest" title="Gedrückt halten: Flash testen">Testen</button>' : '')
        + '<button class="btn" id="presetCopy">Als neues Preset</button><button class="btn danger" id="presetDel">Löschen</button>';
      if (p.flash) flashButton($('#presetTest'), p);
      $('#presetCopy').onclick = () => savePresetFrom(c, p.name + ' Kopie', p.tags.slice(), p.flash, p.flashMode);
      $('#presetDel').onclick = () => {
        askDanger(`Preset „${p.name}“ löschen?`, 'Mit ⌘Z lässt es sich zurückholen.', 'Löschen', () => {
          const idx = state.presets.indexOf(p); if (idx < 0) return;
          state.presets.splice(idx, 1);
          if (activePreset === idx) activePreset = -1; else if (activePreset > idx) activePreset--;
          editTarget = null;
          renderDeck(); renderParams(); renderPoolsTab(); sync();
        });
      };
    } else {
      $('#presetFlash').checked = draftFlash;
      flashModeRow(draftFlash, draftFlashMode, (v) => { draftFlashMode = v; const n = name.value; renderPresetBox(c); $('#presetName').value = n; });
      $('#presetFlash').onchange = (e) => { draftFlash = e.target.checked; const n = name.value; renderPresetBox(c); $('#presetName').value = n; };
      tagChips($('#presetTagChips'), draftTags, (tags, again) => { draftTags = tags; const n = name.value; renderPresetBox(c); $('#presetName').value = n; refocus(again); });
      const btns = $('#presetBtns');
      btns.innerHTML = '<button class="btn wide" id="savePreset">Als Preset speichern</button>';
      $('#savePreset').onclick = () => savePresetFrom(c, name.value.trim() || E.EFFECTS[c.eff].name, draftTags.slice(), draftFlash, draftFlashMode);
      name.addEventListener('keydown', (e) => { if (e.key === 'Enter') $('#savePreset').click(); });
    }
  }

  // "Flash-Art" direkt unter dem Flash-Schalter – ausgegraut, solange Flash aus ist
  function flashModeRow(on, mode, onPick) {
    const row = segRow('Flash-Art', [['replace', 'Ersetzen'], ['over', 'Drüber']], mode, onPick);
    row.title = 'Ersetzen: nur der Flash ist zu sehen · Drüber: der Flash legt sich über alles, Schwarz im Flash ist durchsichtig';
    row.classList.add('sub');
    row.classList.toggle('disabled', !on);
    $('#presetFlash').closest('.row').after(row);
  }

  function savePresetFrom(c, name, tags, isFlash, flashMode) {
    const src = ctxState(c), params = {};
    const keys = Object.keys(E.EFFECTS[c.eff].params);
    if (E.canSync(c.eff)) keys.push('sync', 'mult');
    keys.push('excluded');
    for (const key of keys) params[key] = deepCopy(E.getParam(src, c.eff, key));
    const preset = { id: E.newId(), name, effect: c.eff, params, tags, flash: !!isFlash, flashMode: flashMode || (c.preset ? c.preset.flashMode : 'replace'), stack: deepCopy(ctxStack(c)) };
    state.presets.push(preset);
    draftTags = []; draftFlash = false; draftFlashMode = 'replace';
    if (c.live && !preset.flash) { activePreset = state.presets.length - 1; editTarget = null; state.live = { ...state.live, presetId: preset.id, seq: (state.live.seq || 0) + 1 }; }
    else editTarget = { kind: 'preset', id: preset.id };
    renderDeck(); renderParams(); renderPoolsTab(); sync();
    document.querySelector('[data-deck=presets]').click();
  }

  // „+“ in den Clips: kleines Fenster – Name, Flash, Tags – dann Speichern oder Abbrechen.
  // Gespeichert wird, was gerade live läuft (Effekt mit seinen Werten und weiteren Effekten).
  $('#presetAdd').onclick = (e) => { e.stopPropagation(); openSavePresetDialog(); };
  function openSavePresetDialog() {
    const c = { eff: state.effect, preset: null, live: true };
    const running = activePreset >= 0 ? state.presets[activePreset] : null;
    const draft = { name: running ? running.name + ' 2' : E.EFFECTS[c.eff].name, flash: false, flashMode: 'replace', tags: running ? running.tags.slice() : [] };
    const box = document.createElement('div');
    box.className = 'save-preset';
    box.innerHTML = `
      <label class="row"><span>Name</span><input type="text" class="sp-name"></label>
      <label class="row" title="Flash: läuft nur, solange das Pad oder der Clip gedrückt ist"><span>Flash</span>
        <span class="flash-opt"><input type="checkbox" class="switch sp-flash"><small>nur solange gedrückt</small></span></label>
      <div class="sp-mode"></div>
      <div class="row tags-row"><span>Tags</span><div class="chips sp-tags"></div></div>`;
    const name = box.querySelector('.sp-name');
    name.value = draft.name;
    name.addEventListener('input', () => { draft.name = name.value; });
    const flash = box.querySelector('.sp-flash');
    const drawMode = () => {
      const row = segRow('Flash-Art', [['replace', 'Ersetzen'], ['over', 'Drüber']], draft.flashMode, (v) => { draft.flashMode = v; drawMode(); });
      row.title = 'Ersetzen: nur der Flash ist zu sehen · Drüber: der Flash legt sich über alles, Schwarz im Flash ist durchsichtig';
      row.classList.add('sub');
      row.classList.toggle('disabled', !draft.flash);
      box.querySelector('.sp-mode').replaceChildren(row);
    };
    flash.onchange = () => { draft.flash = flash.checked; drawMode(); };
    drawMode();
    const drawTags = (again) => {
      const t = box.querySelector('.sp-tags'); t.innerHTML = '';
      tagChips(t, draft.tags, (tags, more) => { draft.tags = tags; drawTags(more); });
      if (again) { const i = t.querySelector('.tag-input'); if (i) i.focus(); }
    };
    drawTags(false);
    dialog('Als Preset speichern', box, [
      { label: 'Abbrechen', action: () => { closeTagMenu(); } },
      { label: 'Speichern', primary: true, action: () => {
        closeTagMenu();
        savePresetFrom(c, draft.name.trim() || E.EFFECTS[c.eff].name, draft.tags.slice(), draft.flash, draft.flashMode);
      } },
    ]);
  }

  // ---------- Effekt-Parameter ----------
  // ändert den Effekt bzw. das Preset, das gerade im Effekt-Fenster zu sehen ist
  function setParam(key, v) {
    const c = editCtx();
    if (c.preset) c.preset.params[key] = v;
    if (!c.preset || c.live) {
      state.effectParams[c.eff] = state.effectParams[c.eff] || {};
      state.effectParams[c.eff][key] = v;
    }
    // Effekt läuft live, aber als (anderes) Preset: das Preset ist dann nicht mehr aktiv
    if (!c.preset && c.eff === state.effect && activePreset >= 0) { activePreset = -1; renderDeck(); }
    sync();
  }
  // MIDI-Regler wirken immer auf das, was live läuft
  function setLiveParam(key, v) {
    const eff = state.effect;
    state.effectParams[eff] = state.effectParams[eff] || {};
    state.effectParams[eff][key] = v;
    const p = activePreset >= 0 ? state.presets[activePreset] : null;
    if (p && p.effect === eff) { p.params = p.params || {}; p.params[key] = v; }
    sync();
  }

  function segRow(label, options, value, onPick) {
    const row = document.createElement('div');
    row.className = 'row';
    row.innerHTML = `<span>${label}</span><div class="seg"></div>`;
    const seg = row.querySelector('.seg');
    for (const [val, text] of options) {
      const b = document.createElement('button');
      b.textContent = text;
      b.classList.toggle('active', val === value);
      b.onclick = () => onPick(val);
      seg.appendChild(b);
    }
    return row;
  }

  function sliderRow(label, pd, value, def, onInput, midiKey) {
    const row = document.createElement('div');
    row.className = 'row';
    row.innerHTML = `<span>${label}</span><div class="vbar">
      <input type="range" min="${pd.min}" max="${pd.max}" step="${pd.step}" value="${value}"><output></output></div>`;
    const input = row.querySelector('input'), out = row.querySelector('output');
    if (midiKey) row.querySelector('.vbar').dataset.midi = 'param:' + midiKey;
    const fmt = (v) => E.fmtParam(pd, v);
    const show = () => { out.textContent = fmt(input.value); fillBar(input); };
    show();
    input.addEventListener('input', () => {
      if (pd.snapTo && !input.dataset.typed && !mods.alt && !mods.shift) {
        // magnetisch bei 0°, 45°, 90° … (⌥ = frei)
        const v = Number(input.value), s = Math.round(v / pd.snapTo) * pd.snapTo;
        if (Math.abs(v - s) <= 5) input.value = s;
      }
      onInput(Number(input.value)); show();
    });
    input.title = 'Doppelklick = Standardwert';
    input.addEventListener('dblclick', () => { input.value = def; onInput(Number(def)); show(); });
    return row;
  }

  function colorsRow(label, pd, value, onChange) {
    const cols = (Array.isArray(value) ? value : []).slice();
    const row = document.createElement('div');
    row.className = 'row';
    row.innerHTML = `<span>${label}</span><div class="palette"></div>`;
    const box = row.querySelector('.palette');
    const draw = () => {
      box.innerHTML = '';
      cols.forEach((c, i) => {
        const sw = document.createElement('button');
        sw.className = 'swatch pal';
        sw.style.background = c;
        sw.title = c.toUpperCase();
        sw.onclick = () => openColorPicker(sw, c, (hex) => { cols[i] = hex; sw.style.background = hex; onChange(cols.slice()); });
        box.appendChild(sw);
      });
      if (cols.length < pd.max) {
        const add = document.createElement('button');
        add.className = 'btn pal-btn'; add.textContent = '+'; add.title = 'Farbe hinzufügen';
        add.onclick = () => { cols.push(cols[cols.length - 1] || '#ffffff'); onChange(cols.slice()); draw(); };
        box.appendChild(add);
      }
      if (cols.length > pd.min) {
        const rem = document.createElement('button');
        rem.className = 'btn pal-btn'; rem.textContent = '−'; rem.title = 'Letzte Farbe entfernen';
        rem.onclick = () => { cols.pop(); onChange(cols.slice()); draw(); };
        box.appendChild(rem);
      }
    };
    draw();
    return row;
  }

  function colorRow(label, value, onChange) {
    const row = document.createElement('div');
    row.className = 'row';
    row.innerHTML = `<span>${label}</span><div class="color-ctl"><code></code><button class="swatch"></button></div>`;
    const sw = row.querySelector('.swatch'), code = row.querySelector('code');
    const show = (v) => { sw.style.background = v; code.textContent = v; };
    show(value);
    sw.onclick = () => openColorPicker(sw, value, (hex) => { value = hex; show(hex); onChange(hex); });
    return row;
  }

  function renderParams() {
    paramsKey = curParamsKey();
    const c = editCtx(), ps = ctxState(c);
    renderEditBar(c);
    renderTargets(c);
    renderPresetBox(c);
    const box = $('#params');
    box.innerHTML = '';
    const def = E.EFFECTS[c.eff];
    $('#effectName').textContent = c.preset ? `${c.preset.name} · ${def.name}` : def.name;
    buildParams(box, c.eff, ps, setParam, c.live, renderParams);
    renderStack(c);
  }

  // Regler eines Effekts aufbauen. ps = Zustand zum Lesen, set(key, wert) zum Schreiben, midi = Regler per MIDI belegbar
  function buildParams(box, eff, ps, set, midi, redraw) {
    const def = E.EFFECTS[eff];
    if (E.canSync(eff)) {
      const synced = !!E.getParam(ps, eff, 'sync');
      box.appendChild(segRow('Timing', [[false, 'Eigenes'], [true, 'BPM']], synced, (v) => { set('sync', v); redraw(); }));
      if (synced) {
        const mult = Number(E.getParam(ps, eff, 'mult'));
        const labels = { 0.25: '¼', 0.5: '½', 1: '1×', 2: '2×', 4: '4×' };
        const row = segRow('Multiplikator', E.MULTS.map((m) => [m, labels[m]]), mult, (v) => { set('mult', v); redraw(); });
        row.classList.add('sub');
        box.appendChild(row);
      } else {
        const row = sliderRow('Tempo', E.PARAMS.speed, E.getParam(ps, eff, 'speed'), def.params.speed, (v) => set('speed', v), midi ? 'speed' : null);
        row.classList.add('sub');
        box.appendChild(row);
      }
    }


    for (const key of Object.keys(def.params)) {
      if (key === 'speed') continue;
      const pd = E.PARAMS[key], value = E.getParam(ps, eff, key);
      const label = (def.labels && def.labels[key]) || pd.label;
      if (!E.paramVisible(ps, eff, key)) continue; // z. B. Farbe im Modus "Bunt"
      if (pd.type === 'colors') { box.appendChild(colorsRow(label, pd, value, (v) => set(key, v))); continue; }
      if (pd.type === 'choice' && pd.options.length <= 3) {
        box.appendChild(segRow(label, pd.options, value, (v) => { set(key, v); redraw(); }));
        continue;
      }
      if (pd.type === 'choice') {
        // viele Optionen: Auswahlmenü statt Segment-Knöpfen
        const row = document.createElement('div');
        row.className = 'row';
        row.innerHTML = `<span>${label}</span><select style="width:120px">${pd.options.map(([v, t]) => `<option value="${v}">${t}</option>`).join('')}</select>`;
        const sel = row.querySelector('select');
        sel.value = value;
        sel.onchange = () => { set(key, sel.value); redraw(); };
        box.appendChild(row);
        continue;
      }
      box.appendChild(pd.type === 'color'
        ? colorRow(label, value, (v) => set(key, v))
        : sliderRow(label, pd, value, def.params[key], (v) => set(key, v), midi ? key : null));
    }
  }

  // ---------- Weitere Effekte (Stapel) ----------
  // Über dem Effekt können weitere Effekte liegen, jeder mit Mischmodus, Deckkraft, Auge und eigenen Reglern.
  // Der Stapel gehört zum Effekt bzw. Preset: Presets, Pools, Überblendungen und Flash nehmen ihn mit.
  const EYE_ON = '<svg viewBox="0 0 16 16" width="15" height="15"><path fill="currentColor" d="M8 3C4.4 3 1.7 5.6 1 8c.7 2.4 3.4 5 7 5s6.3-2.6 7-5c-.7-2.4-3.4-5-7-5zm0 8a3 3 0 1 1 0-6 3 3 0 0 1 0 6z"/></svg>';
  const EYE_OFF = '<svg viewBox="0 0 16 16" width="15" height="15"><path fill="currentColor" d="M2.3 1.6 1.2 2.7l2 2C2.1 5.6 1.4 6.8 1 8c.7 2.4 3.4 5 7 5 1.3 0 2.5-.3 3.5-.9l2.2 2.2 1.1-1.1zM8 11a3 3 0 0 1-3-3c0-.5.1-.9.3-1.3l4 4c-.4.2-.8.3-1.3.3zm7-3c-.7-2.4-3.4-5-7-5-.8 0-1.5.1-2.2.3l1.7 1.7H8a3 3 0 0 1 3 3v.5l2.3 2.3c.8-.8 1.4-1.8 1.7-2.8z"/></svg>';
  const CROSS = '<svg viewBox="0 0 16 16" width="14" height="14"><path fill="currentColor" d="M3.6 2.2 8 6.6l4.4-4.4 1.4 1.4L9.4 8l4.4 4.4-1.4 1.4L8 9.4l-4.4 4.4-1.4-1.4L6.6 8 2.2 3.6z"/></svg>';
  let stackDrag = null;
  function renderStack(c) {
    const box = $('#stackBox');
    box.innerHTML = '';
    const stack = ctxStack(c);
    $('#stackInfo').textContent = stack.length ? `${stack.length} · oben liegt vorn` : '';
    // oberster Effekt zuerst
    stack.slice().reverse().forEach((L) => {
      const open = openStack.has(L.id);
      const el = document.createElement('div');
      el.className = 'sfx' + (open ? ' open' : '') + (L.on ? '' : ' off');
      el.dataset.id = L.id;
      el.innerHTML = `
        <div class="sfx-head">
          <span class="grip" draggable="true" title="Ziehen: Reihenfolge ändern">⋮⋮</span>
          <button class="sfx-chev" title="Regler auf-/zuklappen"><i class="chev ${open ? 'down' : 'right'}"></i></button>
          <span class="sfx-name"></span>
          <button class="lr-btn eye" title="Ein-/Ausblenden">${L.on ? EYE_ON : EYE_OFF}</button>
          <button class="lr-btn" data-a="del" title="Effekt entfernen">${CROSS}</button>
        </div>
        <div class="sfx-mix">
          <select title="Mischmodus – Normal: Schwarz ist durchsichtig · Addieren: Farben addieren sich · Aufhellen: die hellere Farbe gewinnt · Maske: darunter scheint nur dort durch, wo dieser Effekt hell ist">${E.BLEND_MODES.map(([v, t]) => `<option value="${v}">${t}</option>`).join('')}</select>
          <div class="vbar" title="Deckkraft"><input type="range" min="0" max="1" step="0.01"><output></output></div>
        </div>
        <div class="sfx-body"></div>`;
      el.querySelector('.sfx-name').textContent = E.EFFECTS[L.effect].name;
      const toggleOpen = () => { if (openStack.has(L.id)) openStack.delete(L.id); else openStack.add(L.id); renderStack(c); };
      el.querySelector('.sfx-chev').onclick = toggleOpen;
      el.querySelector('.sfx-name').onclick = toggleOpen;
      el.querySelector('.eye').onclick = () => { L.on = !L.on; stackChanged(c); renderStack(c); };
      el.querySelector('[data-a=del]').onclick = () => { stack.splice(stack.indexOf(L), 1); openStack.delete(L.id); stackChanged(c); renderStack(c); };
      const sel = el.querySelector('select');
      sel.value = L.mode;
      sel.onchange = () => { L.mode = sel.value; stackChanged(c); };
      const range = el.querySelector('input[type=range]'), out = el.querySelector('output');
      const show = () => { range.value = L.opacity; fillBar(range); out.textContent = Math.round(L.opacity * 100) + ' %'; };
      show();
      range.addEventListener('input', () => { L.opacity = Number(range.value); show(); stackChanged(c); });
      range.addEventListener('dblclick', () => { L.opacity = 1; show(); stackChanged(c); });
      if (open) {
        const body = el.querySelector('.sfx-body');
        const params = document.createElement('div');
        params.className = 'group-body';
        const ps = { effectParams: { [L.effect]: L.params } };
        buildParams(params, L.effect, ps, (k, v) => { L.params[k] = v; stackChanged(c); }, false, () => renderStack(c));
        body.appendChild(params);
        // "Wirkt auf" für diesen Effekt
        const t = document.createElement('div');
        t.className = 'sfx-targets';
        t.innerHTML = '<div class="sfx-sub"><span>Wirkt auf</span><span class="sub"></span></div><div class="targets"></div>';
        buildTargets(t.querySelector('.targets'), t.querySelector('.sub'), L.params.excluded, (v) => { L.params.excluded = v; stackChanged(c); });
        body.appendChild(t);
      }
      box.appendChild(el);
    });
    // Ablagefläche: Clips aus dem Clips-Fenster hierher ziehen
    const add = document.createElement('div');
    add.className = 'sfx-add';
    add.textContent = stack.length ? 'Weiteren Effekt aus den Clips hierher ziehen' : 'Effekt aus den Clips hierher ziehen, um ihn drüberzulegen';
    box.appendChild(add);
  }
  // Reihenfolge per Drag & Drop am Griff
  $('#stackBox').addEventListener('dragstart', (e) => {
    const g = e.target.closest('.grip');
    if (!g) return;
    stackDrag = g.closest('.sfx').dataset.id;
    e.dataTransfer.setData('text/x-stack', stackDrag);
    e.dataTransfer.effectAllowed = 'move';
  });
  // Clip aus dem Clips-Fenster in den Stapel legen (an Lücke gap, gezählt von oben; null/undefined = ganz oben)
  function addClipToStack(data, gap) {
    const c = editCtx(), stack = ctxStack(c);
    let items = [];
    if (data.kind === 'effect' && E.EFFECTS[data.key]) {
      const params = deepCopy(state.effectParams[data.key] || {});
      delete params.excluded;
      items = [{ effect: data.key, params, mode: 'normal', opacity: 1, on: true }];
    } else if (data.kind === 'preset') {
      const p = state.presets.find((x) => x.id === data.id);
      if (!p) return;
      // Preset: sein Effekt und dessen Stapel, unten -> oben
      items = [{ effect: p.effect, params: deepCopy(p.params || {}), mode: 'normal', opacity: 1, on: true }, ...deepCopy(p.stack || [])];
    }
    if (!items.length) return;
    if (stack.length + items.length > 8) return alert('Mehr als 8 Effekte im Stapel gehen nicht.');
    items = items.map((L) => ({ ...L, id: E.newId() }));
    const shown = stack.slice().reverse();
    const at = gap === null || gap === undefined ? 0 : Math.max(0, Math.min(shown.length, gap));
    shown.splice(at, 0, ...items.slice().reverse());
    stack.splice(0, stack.length, ...shown.reverse());
    openStack.clear();
    openStack.add(items[items.length - 1].id); // nur der neue Effekt ist aufgeklappt
    stackChanged(c); renderStack(c);
  }
  const isClipDrag = (e) => e.dataTransfer && [...e.dataTransfer.types].includes('text/x-clip');

  function stackGap(e) {
    const rows = [...$('#stackBox').querySelectorAll('.sfx')];
    const t = e.target.closest('.sfx');
    let gap = rows.length;
    if (t) { const r = t.getBoundingClientRect(); gap = rows.indexOf(t) + (e.clientY > r.top + r.height / 2 ? 1 : 0); }
    const own = rows.findIndex((x) => x.dataset.id === stackDrag);
    return { rows, gap: own >= 0 && (gap === own || gap === own + 1) ? null : gap };
  }
  const clearStackMarks = () => { for (const r of document.querySelectorAll('.sfx')) r.classList.remove('drop-before', 'drop-after'); };
  $('#stackBox').addEventListener('dragover', (e) => {
    if (!stackDrag && !isClipDrag(e)) return;
    if (!stackDrag) e.dataTransfer.dropEffect = 'copy';
    e.preventDefault();
    clearStackMarks();
    const { rows, gap } = stackGap(e);
    if (gap === null || !rows.length) return;
    if (gap < rows.length) rows[gap].classList.add('drop-before'); else rows[rows.length - 1].classList.add('drop-after');
  });
  $('#stackBox').addEventListener('dragend', () => { stackDrag = null; clearStackMarks(); });
  $('#stackBox').addEventListener('drop', (e) => {
    if (!stackDrag && isClipDrag(e)) {
      e.preventDefault();
      const { gap } = stackGap(e);
      clearStackMarks();
      document.body.classList.remove('dragging-clip');
      let data; try { data = JSON.parse(e.dataTransfer.getData('text/x-clip')); } catch { return; }
      addClipToStack(data, gap === null ? 0 : gap);
      return;
    }
    if (!stackDrag) return;
    e.preventDefault();
    const { gap } = stackGap(e);
    clearStackMarks();
    const c = editCtx(), stack = ctxStack(c);
    if (gap !== null) {
      // Anzeige ist von oben nach unten, gespeichert wird von unten nach oben
      const shown = stack.slice().reverse();
      const own = shown.findIndex((L) => L.id === stackDrag);
      const [L] = shown.splice(own, 1);
      shown.splice(own < gap ? gap - 1 : gap, 0, L);
      stack.splice(0, stack.length, ...shown.reverse());
      stackChanged(c);
    }
    stackDrag = null;
    renderStack(c);
  });

  // Welche Streifen/Abschnitte spricht der Effekt an? Standard: alle. Abgewählte bleiben dunkel.
  const openTargets = new Set(); // aufgeklappte Streifen in "Wirkt auf"
  function renderTargets(c) {
    buildTargets($('#targets'), $('#targetsInfo'), E.getParam(ctxState(c), c.eff, 'excluded'),
      (v) => { setParam('excluded', v); renderTargets(editCtx()); });
  }
  // Liste "Wirkt auf": ausgeschlossene Abschnitte (Liste "streifenId:abschnittId"), save(neue Liste oder null)
  function buildTargets(box, info, excluded, save0) {
    box.innerHTML = '';
    const ex = new Set(excluded || []);
    const save = () => save0(ex.size ? [...ex] : null);
    const redrawSelf = () => buildTargets(box, info, ex.size ? [...ex] : null, save0);
    let active = 0, total = 0;
    for (const f of state.fixtures) {
      const keys = f.segs.map((sg) => f.id + ':' + sg.id);
      const usable = f.segs.map((sg, k) => !sg.off && !sg.cable ? k : -1).filter((k) => k >= 0);
      const onCount = usable.filter((k) => !ex.has(keys[k])).length;
      total += usable.length; active += onCount;
      const multi = f.segs.filter((sg) => !sg.cable).length > 1, open = multi && openTargets.has(f.id);

      const el = document.createElement('div');
      el.className = 't-strip' + (open ? ' open' : '');
      el.innerHTML = `
        <div class="t-row" title="${multi ? 'Doppelklick oder Pfeil: Abschnitte anzeigen' : ''}">
          <button class="t-chev" ${multi ? '' : 'disabled'}>${multi ? '▸' : ''}</button>
          <span class="t-name"></span>
          <small class="t-info"></small>
          <input type="checkbox" class="switch">
        </div>
        <div class="t-segs"></div>`;
      el.querySelector('.t-name').textContent = f.name;
      el.querySelector('.t-info').textContent = !usable.length ? 'deaktiviert'
        : onCount === usable.length ? (multi ? 'alle Abschnitte' : '') : onCount === 0 ? 'aus' : `${onCount} von ${usable.length}`;
      const sw = el.querySelector('.switch');
      sw.checked = onCount > 0;
      sw.classList.toggle('partial', onCount > 0 && onCount < usable.length);
      sw.disabled = !usable.length;
      sw.onchange = () => { for (const k of usable) { if (sw.checked) ex.delete(keys[k]); else ex.add(keys[k]); } save(); };
      const toggle = () => { if (!multi) return; if (openTargets.has(f.id)) openTargets.delete(f.id); else openTargets.add(f.id); redrawSelf(); };
      el.querySelector('.t-chev').onclick = toggle;
      el.querySelector('.t-row').addEventListener('dblclick', (e) => { if (e.target !== sw) toggle(); });

      if (open) {
        const segBox = el.querySelector('.t-segs');
        f.segs.forEach((sg, k) => {
          if (sg.cable) return;
          const row = document.createElement('label');
          row.className = 't-seg' + (sg.off ? ' dead' : '');
          row.innerHTML = `<span></span><small></small><input type="checkbox" class="switch">`;
          row.querySelector('span').textContent = E.segName(f, k);
          row.querySelector('small').textContent = sg.off ? 'dauerhaft aus' : `${sg.n} px`;
          const s2 = row.querySelector('input');
          s2.checked = !sg.off && !ex.has(keys[k]);
          s2.disabled = sg.off;
          s2.onchange = () => { if (s2.checked) ex.delete(keys[k]); else ex.add(keys[k]); save(); };
          segBox.appendChild(row);
        });
      }
      box.appendChild(el);
    }
    // Plug-in-Geräte (z. B. Spots): je eine Zeile mit Schalter
    for (const pl of itemPlugins()) {
      for (const it of itemsOf(pl.id)) {
        const key = E.itemKey(pl.id, it.id);
        total++; if (!ex.has(key)) active++;
        const row = document.createElement('div');
        row.className = 't-strip';
        row.innerHTML = `<div class="t-row"><button class="t-chev" disabled></button><span class="t-name"></span><small class="t-info"></small><input type="checkbox" class="switch"></div>`;
        row.querySelector('.t-name').textContent = it.name;
        row.querySelector('.t-info').textContent = pl.item.label;
        const sw = row.querySelector('.switch');
        sw.checked = !ex.has(key);
        sw.onchange = () => { if (sw.checked) ex.delete(key); else ex.add(key); save(); };
        box.appendChild(row);
      }
    }
    if (!state.fixtures.length && !(map.items && map.items.length)) box.innerHTML = '<div class="empty">Keine Streifen vorhanden.</div>';
    info.innerHTML = ex.size
      ? `${active} von ${total} Abschnitten · <button class="link t-all">alle an</button>`
      : 'alle Streifen';
    const all = info.querySelector('.t-all');
    if (all) all.onclick = (e) => { e.stopPropagation(); ex.clear(); save(); };
  }

  // ---------- Aufklappbare Gruppen ----------
  const COLLAPSE_KEY = 'lichtmatrix-collapsed';
  let collapsed;
  try { collapsed = new Set(JSON.parse(localStorage.getItem(COLLAPSE_KEY)) || []); } catch { collapsed = new Set(); }
  function applyCollapse(root) {
    for (const g of (root || document).querySelectorAll('.group[data-collapse]')) {
      g.classList.toggle('collapsed', collapsed.has(g.dataset.collapse));
      g.classList.toggle('hidden-group', panelPrefs.groups.includes(g.dataset.collapse));
    }
  }

  // ---------- Fenster-Menü: Rechtsklick in der Seitenleiste wählt, was angezeigt wird ----------
  const PANELS = [
    { tab: 'clips', label: 'Clips', groups: [] },
    { tab: 'effect', label: 'Effekt', groups: [['fx-params', 'Effekt-Einstellungen'], ['fx-targets', 'Wirkt auf'], ['fx-stack', 'Weitere Effekte'], ['fx-preset', 'Preset & Tags']] },
  ];
  const PANEL_KEY = 'lichtmatrix-panels';
  let panelPrefs = { tabs: [], groups: [] }; // ausgeblendete Tabs / Gruppen
  try { Object.assign(panelPrefs, JSON.parse(localStorage.getItem(PANEL_KEY)) || {}); } catch {}
  const savePanels = () => { try { localStorage.setItem(PANEL_KEY, JSON.stringify(panelPrefs)); } catch {} };
  const toggleIn = (arr, key) => (arr.includes(key) ? arr.filter((k) => k !== key) : [...arr, key]);

  function applyPanels() { renderDock(); }

  // Hauptmenü: Tabs (an/aus). Fährt man auf einen Tab, klappt rechts daneben das Untermenü mit seinen Bereichen auf.
  const ctxMenu = $('#ctxMenu'), ctxSub = $('#ctxSub');
  let ctxOpenTab = null;
  function ctxItem(box, label, on, cls, onClick, disabled) {
    const b = document.createElement('button');
    b.className = 'ctx-item ' + (cls || '');
    b.disabled = !!disabled;
    b.innerHTML = `<i>${on ? '✓' : ''}</i><span></span>`;
    b.querySelector('span').textContent = label;
    b.onclick = (e) => { e.stopPropagation(); onClick(); savePanels(); applyPanels(); renderCtxMenu(); };
    box.appendChild(b);
    return b;
  }
  function renderCtxMenu() {
    ctxMenu.innerHTML = '<div class="ctx-title">Fenster</div>';
    const visibleTabs = PANELS.filter((p) => !panelPrefs.tabs.includes(p.tab)).length;
    for (const p of PANELS) {
      const tabOn = !panelPrefs.tabs.includes(p.tab);
      const b = ctxItem(ctxMenu, p.label, tabOn, 'ctx-tab', () => { panelPrefs.tabs = toggleIn(panelPrefs.tabs, p.tab); }, tabOn && visibleTabs <= 1);
      b.disabled = false; // Untermenü soll trotzdem aufgehen
      if (tabOn && visibleTabs <= 1) { b.onclick = (e) => e.stopPropagation(); b.classList.add('locked'); }
      const arrow = document.createElement('em'); arrow.textContent = '▸'; b.appendChild(arrow);
      b.classList.toggle('sub-open', ctxOpenTab === p.tab);
      b.addEventListener('mouseenter', () => showCtxSub(p, b));
    }
    const sep = document.createElement('div'); sep.className = 'ctx-sep'; ctxMenu.appendChild(sep);
    const plain = (label, fn) => { const b = ctxItem(ctxMenu, label, false, '', fn); b.addEventListener('mouseenter', hideCtxSub); };
    plain('Darstellung …', () => { closeCtx(); openSetup('project'); });
    plain('Alles einblenden', () => { panelPrefs = { tabs: [], groups: [] }; });
    plain('Seitenleiste einklappen', () => { closeCtx(); $('#sideCollapse').click(); });
    if (ctxOpenTab) {
      const p = PANELS.find((x) => x.tab === ctxOpenTab), b = [...ctxMenu.querySelectorAll('.ctx-tab')][PANELS.indexOf(p)];
      if (p && b) showCtxSub(p, b);
    }
  }
  function showCtxSub(p, anchor) {
    ctxOpenTab = p.tab;
    for (const x of ctxMenu.querySelectorAll('.ctx-tab')) x.classList.toggle('sub-open', x === anchor);
    ctxSub.innerHTML = `<div class="ctx-title">${p.label}</div>`;
    const tabOn = !panelPrefs.tabs.includes(p.tab);
    for (const [key, label] of p.groups) {
      ctxItem(ctxSub, label, !panelPrefs.groups.includes(key), '', () => { panelPrefs.groups = toggleIn(panelPrefs.groups, key); }, !tabOn);
    }
    if (!tabOn) { const n = document.createElement('div'); n.className = 'ctx-note'; n.textContent = 'Tab ist ausgeblendet'; ctxSub.appendChild(n); }
    ctxSub.classList.remove('hidden');
    const r = anchor.getBoundingClientRect(), m = ctxMenu.getBoundingClientRect(), w = ctxSub.offsetWidth, h = ctxSub.offsetHeight;
    let x = m.right + 2;
    if (x + w > innerWidth - 8) x = m.left - w - 2; // kein Platz rechts: links aufklappen
    ctxSub.style.left = x + 'px';
    ctxSub.style.top = Math.max(8, Math.min(r.top - 5, innerHeight - h - 8)) + 'px';
  }
  function hideCtxSub() { ctxOpenTab = null; ctxSub.classList.add('hidden'); for (const x of ctxMenu.querySelectorAll('.ctx-tab')) x.classList.remove('sub-open'); }
  function closeCtx() {
    ctxMenu.classList.add('hidden'); hideCtxSub();
    curMenu = null;
    for (const b of document.querySelectorAll('#menubar button')) b.classList.remove('open');
  }
  for (const dock of document.querySelectorAll('.inspector')) dock.addEventListener('contextmenu', (e) => {
    if (e.target.closest('.vbar, input, textarea, select, #setup')) return; // eigene Menüs dort
    e.preventDefault();
    ctxOpenTab = null; hideCtxSub();
    const head = e.target.closest('.group-head'), grp = head && head.parentElement.dataset.collapse;
    if (grp && groupInfo(grp)) { e.stopPropagation(); openGroupMenu(e, grp); return; }
    renderCtxMenu();
    ctxMenu.classList.remove('hidden');
    const w = ctxMenu.offsetWidth, h = ctxMenu.offsetHeight;
    ctxMenu.style.left = Math.min(e.clientX, innerWidth - w - 8) + 'px';
    ctxMenu.style.top = Math.min(e.clientY, innerHeight - h - 8) + 'px';
  });
  document.addEventListener('pointerdown', (e) => { if (!ctxMenu.contains(e.target) && !ctxSub.contains(e.target)) closeCtx(); }, true);
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeCtx(); });
  document.addEventListener('click', (e) => {
    const head = e.target.closest('.group[data-collapse] > .group-head');
    if (!head || e.target.closest('button, input, select, label')) return;
    const g = head.parentElement, key = g.dataset.collapse;
    if (collapsed.has(key)) collapsed.delete(key); else collapsed.add(key);
    try { localStorage.setItem(COLLAPSE_KEY, JSON.stringify([...collapsed])); } catch {}
    applyCollapse();
  });

  $('#resetParams').onclick = (e) => {
    e.stopPropagation();
    const c = editCtx();
    if (c.preset) c.preset.params = {};
    if (!c.preset || c.live) delete state.effectParams[c.eff];
    if (!c.preset && c.eff === state.effect) activePreset = -1;
    renderParams(); renderDeck(); sync();
  };

  // ---------- Fixtures ----------
  function uniShort(f) {
    const u = E.fixtureUniverses(f);
    return u.length === 1 ? `U${u[0].universe}` : `U${u[0].universe}–${u[u.length - 1].universe}`;
  }

  function renderFixtureList() {
    const box = $('#fixtureList');
    box.innerHTML = state.fixtures.length ? '' : '<div class="empty">Keine Streifen vorhanden.</div>';
    for (const f of state.fixtures) {
      const b = document.createElement('button');
      b.className = 'list-row' + (f.id === selectedId ? ' active' : inGroup(f) ? ' active also' : '');
      b.innerHTML = '<span></span><small></small>';
      b.firstChild.textContent = f.name;
      b.lastChild.textContent = `${f.pixels} px · ${uniShort(f)}`;
      b.onclick = (e) => (e.shiftKey ? toggleGroup(f.id) : select(f.id));
      b.title = '⇧ + Klick = mehrere Streifen auswählen und zusammen verschieben';
      box.appendChild(b);
    }
    for (const id of ['#dupStrip', '#flipStrip', '#delStrip']) $(id).disabled = !selected();
    renderUniverses();
    renderItemLists();
  }

  // ---------- Plug-in-Geräte (z. B. DMX-Spots) ----------
  function itemsChanged() {
    // Werte prüfen lassen (wie auf dem Server), damit Browser und Server dasselbe sehen
    for (const pl of itemPlugins()) if (state.plugins && state.plugins[pl.id]) state.plugins[pl.id] = E.normalizePlugins({ [pl.id]: state.plugins[pl.id] })[pl.id];
    fixturesChanged();
  }
  function selectItem(pid, id) {
    selectedId = null; groupIds.clear();
    selItem = id ? { plugin: pid, id } : null;
    renderFixtureList();
    renderFixtureProps();
  }
  function renderItemLists() {
    renderDmxDeck();
    const box = $('#pluginLists');
    if (!box) return;
    const pls = itemPlugins();
    if (!pls.length) { box.innerHTML = ''; return; }
    box.innerHTML = '';
    for (const pl of pls) {
      const g = document.createElement('div');
      g.className = 'group';
      g.dataset.collapse = 'pl-' + pl.id;
      g.innerHTML = `<div class="group-head"><span></span><button class="link" data-add></button></div><div class="list"></div>
        <div class="group-foot btn-row"><button class="btn" data-dup>Duplizieren</button><button class="btn danger" data-del>Löschen</button></div>`;
      g.querySelector('.group-head span').textContent = pl.item.plural || pl.name;
      const add = g.querySelector('[data-add]');
      add.textContent = pl.item.add || `+ ${pl.item.label}`;
      add.title = `${pl.item.label} hinzufügen (Plug-in „${pl.name}“)`;
      add.onclick = () => addItem(pl);
      const list = g.querySelector('.list');
      const items = itemsOf(pl.id);
      if (!items.length) list.innerHTML = `<div class="empty">Noch keine ${esc(pl.item.plural || 'Geräte')}.</div>`;
      for (const it of items) {
        const b = document.createElement('button');
        const on = selItem && selItem.plugin === pl.id && selItem.id === it.id;
        b.className = 'list-row' + (on ? ' active' : '');
        b.innerHTML = '<span></span><small></small>';
        b.firstChild.textContent = it.name;
        b.lastChild.textContent = pl.describe ? pl.describe(it) : '';
        b.onclick = () => selectItem(pl.id, it.id);
        list.appendChild(b);
      }
      const cur = selItem && selItem.plugin === pl.id ? selectedItem() : null;
      g.querySelector('[data-dup]').disabled = !cur;
      g.querySelector('[data-del]').disabled = !cur;
      g.querySelector('[data-dup]').onclick = () => duplicateItem(pl);
      g.querySelector('[data-del]').onclick = () => deleteItem();
      box.appendChild(g);
    }
    applyCollapse(box);
  }
  // freie Adresse hinter dem letzten Gerät
  function nextAddress(pl) {
    let end = 1;
    for (const it of itemsOf(pl.id)) end = Math.max(end, it.address + (pl.channels ? pl.channels(it).length : 3));
    return Math.min(512, end);
  }
  function addItem(pl) {
    const d = E.pluginData(state, pl.id), last = d.items[d.items.length - 1], g = state.stage.grid;
    const it = { id: E.newId(), name: `${pl.item.label} ${d.items.length + 1}`,
      x: last ? round1(last.x + 4 * g) : round1(state.stage.w * 0.5), y: last ? last.y : round1(Math.max(g, state.stage.h * 0.08)) };
    for (const fd of pl.fields) it[fd.key] = last && fd.key !== 'address' ? last[fd.key] : E.fieldValue(fd, undefined);
    if ('address' in it) it.address = nextAddress(pl);
    d.items.push(it);
    itemsChanged();
    selectItem(pl.id, it.id);
  }
  function duplicateItem(pl) {
    const cur = selectedItem(); if (!cur) return;
    const d = E.pluginData(state, pl.id);
    const it = { ...cur, id: E.newId(), name: cur.name + ' Kopie', x: round1(cur.x + 2 * state.stage.grid) };
    if ('address' in it) it.address = nextAddress(pl);
    d.items.splice(d.items.indexOf(cur) + 1, 0, it);
    itemsChanged();
    selectItem(pl.id, it.id);
  }
  function deleteItem() {
    const cur = selectedItem(); if (!cur) return;
    const pid = selItem.plugin;
    askDanger(`„${cur.name}“ löschen?`, 'Das Gerät wird entfernt. Mit ⌘Z lässt es sich zurückholen.', 'Löschen', () => {
      const d = E.pluginData(state, pid), idx = d.items.indexOf(cur);
      if (idx < 0) return;
      d.items.splice(idx, 1);
      if (identifyId === E.itemKey(pid, cur.id)) setIdentify(null, true);
      itemsChanged();
      const next = d.items[Math.min(idx, d.items.length - 1)];
      selectItem(pid, next ? next.id : null);
    });
  }
  // Eingabefeld für ein Feld aus der Plug-in-Beschreibung
  function fieldHtml(fd, value, attr, extraOptions) {
    const t = fd.title ? ` title="${esc(fd.title)}"` : '';
    if (fd.type === 'select') {
      const opts = [...(fd.options || []), ...(extraOptions || [])];
      if (fd.free && value && !opts.some(([o]) => o === value)) opts.push([value, value]);
      return `<label class="row"${t}><span>${esc(fd.label)}</span><select ${attr}>${opts.map(([o, l]) => `<option value="${esc(o)}"${o === value ? ' selected' : ''}>${esc(l)}</option>`).join('')}</select></label>`;
    }
    if (fd.type === 'check') return `<label class="row"${t}><span>${esc(fd.label)}</span><input type="checkbox" class="switch" ${attr}${value ? ' checked' : ''}></label>`;
    if (fd.type === 'range') return `<div class="row"${t}><span>${esc(fd.label)}</span><div class="vbar"><input type="range" ${attr} min="${fd.min}" max="${fd.max}" step="${fd.step ?? 1}" value="${esc(value)}"><output></output></div></div>`;
    if (fd.type === 'color') return `<label class="row"${t}><span>${esc(fd.label)}</span><input type="color" class="color-in" ${attr} value="${esc(value)}"></label>`;
    if (fd.type === 'number') return `<label class="row"${t}><span>${esc(fd.label)}</span><input type="number" class="short" ${attr} min="${fd.min ?? ''}" max="${fd.max ?? ''}" step="${fd.step ?? 1}" value="${esc(value)}"></label>`;
    return `<label class="row"${t}><span>${esc(fd.label)}</span><input type="text" spellcheck="false" ${attr} placeholder="${esc(fd.placeholder || '')}" value="${esc(value)}"></label>`;
  }
  const fieldRead = (el) => (el.type === 'checkbox' ? el.checked : el.type === 'number' || el.type === 'range' ? Number(el.value) : el.value);

  function renderItemProps(box, pl, it) {
    const key = E.itemKey(pl.id, it.id), on = identifyId === key;
    const fields = pl.fields.filter((fd) => !fd.show || fd.show(it));
    box.innerHTML = `
      <div class="group" data-collapse="pl-item-${pl.id}">
        <div class="group-head"><span>${esc(pl.item.label)}</span><span class="sub">${esc(pl.describe ? pl.describe(it) : '')}</span></div>
        <div class="group-body">
          <label class="row"><span>Name</span><input type="text" data-ik="name" value="${esc(it.name)}"></label>
          <div class="row"><span>Position</span><div class="xy">
            <input type="number" step="1" class="short" data-ipos="x" value="${round1(it.x)}"><small>x</small>
            <input type="number" step="1" class="short" data-ipos="y" value="${round1(it.y)}"><small>y cm</small></div></div>
          ${fields.map((fd) => fieldHtml(fd, it[fd.key], `data-if="${fd.key}"`)).join('')}
          <div class="row"><span></span><div><button class="btn${on ? ' on' : ''}" id="itemIdentify" title="Nur dieses Gerät blinkt weiß, alles andere ist aus – so siehst du, ob die Adresse stimmt">Identifizieren</button></div></div>
          <p class="note">${esc(pl.itemNote ? pl.itemNote(it) : 'Das Gerät nimmt die Effektfarbe an seiner Stelle auf der Bühne an – wie ein großer einzelner Pixel. Verschieben: auf der Bühne ziehen.')}</p>
        </div>
      </div>`;
    box.querySelector('[data-ik="name"]').addEventListener('input', (e) => { it.name = e.target.value.slice(0, 60); sync(); renderItemLists(); });
    for (const el of box.querySelectorAll('[data-ipos]')) {
      el.addEventListener('change', () => { const v = Number(el.value); if (Number.isFinite(v)) it[el.dataset.ipos] = round1(v); itemsChanged(); });
    }
    for (const el of box.querySelectorAll('[data-if]')) {
      const fd = pl.fields.find((x) => x.key === el.dataset.if);
      el.addEventListener('change', () => {
        it[fd.key] = E.fieldValue(fd, fieldRead(el));
        itemsChanged(); renderItemLists(); renderFixtureProps();
      });
    }
    $('#itemIdentify').onclick = () => setIdentify(on ? null : key);
    applyCollapse(box);
  }
  function refreshItemFields() {
    const it = selectedItem(); if (!it) return;
    for (const el of document.querySelectorAll('#fixtureProps [data-ipos]')) if (document.activeElement !== el) el.value = round1(it[el.dataset.ipos]);
  }

  // Einstellungen der Plug-ins unter Ausgabe (z. B. „DMX-Spots: USB oder Art-Net“)
  let pluginStatus = {};
  function renderPluginOutputs() {
    const box = $('#pluginOutputs');
    if (!box) return;
    const pls = E.pluginList().filter((p) => p.settings && p.settings.length);
    const extra = serverStatus && serverStatus.plugins ? serverStatus.plugins.filter((p) => !pls.some((x) => x.id === p.id) && p.status) : [];
    if (!pls.length && !extra.length) { box.innerHTML = ''; return; }
    if (editingIn('#pluginOutputs') || (document.activeElement && document.activeElement.closest && document.activeElement.closest('#pluginOutputs select'))) return;
    box.innerHTML = '';
    for (const pl of pls) {
      const d = E.pluginData(state, pl.id), st = pluginStatus[pl.id];
      const g = document.createElement('div');
      g.className = 'group'; g.dataset.collapse = 'pl-out-' + pl.id;
      const dyn = (fd) => (fd.dynamic === 'ports' && st && Array.isArray(st.ports) ? st.ports.map((p) => [p.path, p.path.replace(/^\/dev\//, '') + (p.name ? ` (${p.name})` : '')]) : []);
      g.innerHTML = `<div class="group-head"><span>${esc(pl.name)}</span><span class="sub">Plug-in</span></div>
        <div class="group-body">
          ${pl.settings.filter((fd) => !fd.show || fd.show(d.settings)).map((fd) => fieldHtml(fd, d.settings[fd.key], `data-ps="${fd.key}"`, dyn(fd))).join('')}
          <div class="status plugin-status" data-pstatus="${pl.id}"></div>
        </div>`;
      for (const el of g.querySelectorAll('[data-ps]')) {
        const fd = pl.settings.find((x) => x.key === el.dataset.ps);
        el.addEventListener('change', () => { d.settings[fd.key] = E.fieldValue(fd, fieldRead(el)); sync(); el.blur(); renderPluginOutputs(); });
      }
      box.appendChild(g);
    }
    for (const p of extra) {
      const g = document.createElement('div');
      g.className = 'group';
      g.innerHTML = `<div class="group-head"><span></span><span class="sub">Plug-in</span></div><div class="group-body"><div class="status plugin-status" data-pstatus="${esc(p.id)}"></div></div>`;
      g.querySelector('.group-head span').textContent = p.name;
      box.appendChild(g);
    }
    applyCollapse(box);
    renderPluginStatus();
  }
  function renderPluginStatus() {
    const list = (serverStatus && serverStatus.plugins) || [];
    let rebuild = false;
    for (const p of list) {
      const prev = pluginStatus[p.id];
      const ports = (x) => JSON.stringify((x && x.ports) || []);
      if (ports(prev) !== ports(p.status)) rebuild = true;
      pluginStatus[p.id] = p.status;
    }
    if (rebuild) return renderPluginOutputs();
    for (const el of document.querySelectorAll('[data-pstatus]')) {
      const st = pluginStatus[el.dataset.pstatus];
      el.textContent = st ? st.text || '' : connected ? 'Plug-in nicht aktiv (Twilight neu starten?)' : 'Keine Verbindung zum Server';
      el.className = 'status plugin-status ' + (st ? ({ ok: 'ok', wait: 'warn', error: 'err' }[st.level] || '') : '');
    }
  }

  // ---------- DMX-Clips (Fenster Clips → DMX): Strobo, Nebel … ----------
  // Ein Clip läuft, solange er gedrückt ist (Maus, Taste, MIDI-Pad) – oder bis zum nächsten Klick (Modus an/aus).
  // Solange er läuft, meldet die Seite das alle 0,3 s an den Server. Fällt die Meldung weg, geht er von selbst aus.
  const holds = new Map(); // "pluginId:clipId" -> Set der Quellen (mouse, toggle, midi:…)
  let holdTimer = null;
  const holdSend = (m) => { if (connected) ws.send(JSON.stringify(m)); };
  const splitRef = (k) => { const i = k.indexOf(':'); return [k.slice(0, i), k.slice(i + 1)]; };
  function sendHolds() { for (const k of holds.keys()) { const [id, clip] = splitRef(k); holdSend({ type: 'pluginHold', id, clip, on: true }); } }
  function setHold(id, clip, src, on) {
    const k = id + ':' + clip, set = holds.get(k) || new Set();
    if (on) set.add(src); else set.delete(src);
    if (set.size) holds.set(k, set);
    else if (holds.delete(k)) holdSend({ type: 'pluginHold', id, clip, on: false });
    if (on) sendHolds();
    if (holds.size && !holdTimer) holdTimer = setInterval(sendHolds, 300);
    if (!holds.size && holdTimer) { clearInterval(holdTimer); holdTimer = null; }
    markDmxClips();
  }
  const pluginClip = (pid, cid) => { const d = state.plugins && state.plugins[pid]; return (d && Array.isArray(d.clips) && d.clips.find((c) => c.id === cid)) || null; };
  // Drücken / Loslassen eines DMX-Clips (Maus, Taste oder MIDI)
  function pressDmxClip(pid, clip, src, press) {
    if (clip.mode === 'toggle') { if (press) { const on = holds.has(pid + ':' + clip.id); setHold(pid, clip.id, 'toggle', !on); } return; }
    setHold(pid, clip.id, src, press);
  }
  function markDmxClips() {
    for (const el of document.querySelectorAll('.dmx-clip')) el.classList.toggle('flashing', holds.has(el.dataset.hold));
  }
  window.addEventListener('pointerup', () => { for (const k of [...holds.keys()]) if (holds.get(k).has('mouse')) { const [id, clip] = splitRef(k); setHold(id, clip, 'mouse', false); } });
  window.addEventListener('blur', () => { for (const k of [...holds.keys()]) if (holds.get(k).has('mouse')) { const [id, clip] = splitRef(k); setHold(id, clip, 'mouse', false); } });

  const clipPlugins = () => E.pluginList().filter((pl) => pl.clips);
  let dmxSel = null; // [pluginId, clipId] – Clip, dessen Einstellungen unten stehen
  // kleine Vorschau auf der Kachel: Strobo blinkt in Farbe und Tempo, Nebel als Wolke
  function dmxPreview(pl, clip) {
    if (clip.kind === 'strobe') {
      const hz = pl.clipHz ? pl.clipHz(clip, state.clock.bpm) : 10;
      return `<div class="dmx-prev strobe" style="--c:${clip.color};--o:${Math.max(0.15, clip.level)};--t:${(1 / hz).toFixed(3)}s"></div>`;
    }
    const tint = clip.light === 'color' ? clip.color : clip.light === 'effect' ? '#9aa0b4' : '#dce1eb';
    return `<div class="dmx-prev fog${clip.fog === false ? ' light-only' : ''}" style="--c:${tint};--o:${clip.light === 'off' ? 0.55 : Math.max(0.3, clip.level)}"></div>`;
  }
  function dmxSub(pl, clip) {
    if (clip.kind !== 'strobe') return `${clip.fog === false ? 'nur Licht' : 'Nebel'}${clip.light === 'effect' ? ' · Effektfarbe' : clip.light === 'color' && clip.fog !== false ? ' + Farbe' : ''}`;
    const t = clip.sync === 'free' ? `${String(clip.hz).replace('.', ',')} Hz` : ({ 1: '1/4', 2: '1/8', 4: '1/16', 8: '1/32' })[clip.sync];
    return `${t} · ${Math.round(clip.level * 100)} %`;
  }
  function renderDmxDeck() {
    const seg = $('[data-deck="dmx"]'), box = $('#deck-dmx');
    if (!seg || !box) return;
    const pls = clipPlugins();
    seg.classList.toggle('hidden', !pls.length);
    if (!pls.length) { if (seg.classList.contains('active')) $('[data-deck="effects"]').click(); return; }
    box.innerHTML = '';
    for (const pl of pls) {
      const d = E.pluginData(state, pl.id);
      d.clips = d.clips || [];
      const shown = d.clips.filter((c) => matchesQuery(c.name, (pl.clips.kinds.find((k) => k.kind === c.kind) || {}).label || ''));
      for (const clip of shown) {
        const el = document.createElement('div');
        const ref = pl.id + ':' + clip.id;
        el.className = 'clip dmx-clip flash-clip';
        el.dataset.hold = ref; el.dataset.midi = 'plug:' + ref;
        el.innerHTML = `${dmxPreview(pl, clip)}<div class="name"></div><span class="flash-badge">${clip.mode === 'toggle' ? 'AN/AUS' : 'FLASH'}</span><span class="dmx-sub"></span>`;
        el.querySelector('.name').textContent = clip.name;
        el.querySelector('.dmx-sub').textContent = dmxSub(pl, clip);
        el.title = `${clip.name} – ${clip.mode === 'toggle' ? 'Klick: an / aus' : 'gedrückt halten'} · Zahnrad: Einstellungen`;
        el.classList.toggle('editing', !!dmxSel && dmxSel[1] === clip.id);
        el.addEventListener('pointerdown', (e) => {
          if (e.button !== 0 || midi.learn || e.target.closest('.gear, .del')) return;
          e.preventDefault();
          if (!dmxSel || dmxSel[1] !== clip.id) { dmxSel = [pl.id, clip.id]; renderDmxEdit(); for (const x of box.querySelectorAll('.dmx-clip')) x.classList.toggle('editing', x === el); }
          pressDmxClip(pl.id, clip, 'mouse', true);
        });
        addGear({ el }, 'Einstellungen dieses Clips', () => { dmxSel = [pl.id, clip.id]; renderDmxDeck(); });
        const del = document.createElement('button');
        del.className = 'del'; del.textContent = '×'; del.title = 'Clip löschen';
        del.onclick = (e) => {
          e.stopPropagation();
          askDanger(`Clip „${clip.name}“ löschen?`, 'Mit ⌘Z lässt er sich zurückholen.', 'Löschen', () => {
            setHold(pl.id, clip.id, 'toggle', false);
            d.clips = d.clips.filter((c) => c !== clip);
            if (dmxSel && dmxSel[1] === clip.id) dmxSel = null;
            renderDmxDeck(); sync();
          });
        };
        el.appendChild(del);
        box.appendChild(el);
      }
      // ＋ Strobo / ＋ Nebel – nur, wenn es so ein Gerät gibt
      for (const k of pl.clips.kinds) {
        const ok = !pl.clips.available || pl.clips.available(d, k.kind);
        const add = document.createElement('div');
        add.className = 'clip add' + (ok ? '' : ' off');
        add.innerHTML = `<b>＋</b><span>${esc(k.label)}</span>`;
        add.title = ok ? `Neuen ${k.label}-Clip anlegen` : `Lege zuerst unter Einstellungen → Streifen ein DMX-Gerät „${k.label}“ an`;
        add.onclick = () => {
          if (!ok) { toast(add.title); return; }
          const n = d.clips.filter((c) => c.kind === k.kind).length + 1;
          const clip = E.normalizePlugins({ [pl.id]: { items: [], clips: [{ kind: k.kind, name: `${k.label} ${n}` }] } })[pl.id].clips[0];
          d.clips.push(clip);
          dmxSel = [pl.id, clip.id];
          renderDmxDeck(); sync();
        };
        box.appendChild(add);
      }
    }
    markDmxClips();
    renderDmxEdit();
  }
  // Einstellungen des gewählten DMX-Clips (unter den Kacheln)
  function renderDmxEdit() {
    const box = $('#dmxEdit');
    if (!box) return;
    const pl = dmxSel && E.pluginList().find((x) => x.id === dmxSel[0]);
    const clip = pl && pluginClip(pl.id, dmxSel[1]);
    const onDeck = $('[data-deck="dmx"]') && $('[data-deck="dmx"]').classList.contains('active');
    if (!clip) { dmxSel = null; box.classList.add('hidden'); box.innerHTML = ''; return; }
    box.classList.toggle('hidden', !onDeck);
    if (editingIn('#dmxEdit') || (box.querySelector('.vbar.dragging'))) return;
    const k = pl.clips.kinds.find((x) => x.kind === clip.kind);
    const fields = (k.fields || []).filter((fd) => !fd.show || fd.show(clip));
    box.innerHTML = `<div class="group" data-collapse="dmx-clip">
        <div class="group-head"><span>${esc(k.label)}-Clip</span><span class="sub">${esc(clip.name)}</span></div>
        <div class="group-body">
          <label class="row"><span>Name</span><input type="text" data-dk="name" value="${esc(clip.name)}"></label>
          ${fields.map((fd) => fieldHtml(fd, clip[fd.key], `data-df="${fd.key}"`)).join('')}
          <p class="note">${clip.kind === 'strobe' ? 'Gilt für alle Strobos. Laufen mehrere Strobo-Clips, gilt der zuletzt gedrückte.' : 'Gilt für alle Nebelmaschinen. Die Sicherheitsgrenze (Max. Sekunden) stellst du am Gerät unter Streifen ein.'} Per MIDI/Taste belegbar: Steuerung → MIDI lernen.</p>
        </div></div>`;
    box.querySelector('[data-dk="name"]').addEventListener('input', (e) => {
      clip.name = e.target.value.slice(0, 60) || clip.name; sync();
      const t = document.querySelector(`.dmx-clip[data-hold="${CSS.escape(pl.id + ':' + clip.id)}"] .name`); if (t) t.textContent = clip.name;
      box.querySelector('.group-head .sub').textContent = clip.name;
    });
    for (const el of box.querySelectorAll('[data-df]')) {
      const fd = k.fields.find((x) => x.key === el.dataset.df);
      const apply = (rerender) => {
        clip[fd.key] = E.fieldValue(fd, fieldRead(el));
        if (fd.type === 'range') fieldBarShow(el, fd);
        sync();
        const tile = document.querySelector(`.dmx-clip[data-hold="${CSS.escape(pl.id + ':' + clip.id)}"]`);
        if (tile) {
          tile.querySelector('.dmx-prev').outerHTML = dmxPreview(pl, clip);
          tile.querySelector('.dmx-sub').textContent = dmxSub(pl, clip);
          tile.querySelector('.flash-badge').textContent = clip.mode === 'toggle' ? 'AN/AUS' : 'FLASH';
        }
        if (rerender) { if (fd.key === 'mode') setHold(pl.id, clip.id, 'toggle', false); renderDmxEdit(); }
      };
      el.addEventListener(fd.type === 'range' || fd.type === 'color' ? 'input' : 'change', () => apply(fd.type === 'select' || fd.type === 'check'));
      if (fd.type === 'range') { fieldBarShow(el, fd); el.addEventListener('dblclick', () => { el.value = fd.default; apply(false); }); }
    }
    applyCollapse(box);
  }
  // Wertanzeige eines Plug-in-Reglers (z. B. „10 Hz“, „80 %“)
  function fieldBarShow(el, fd) {
    fillBar(el);
    const v = Number(el.value), out = el.closest('.vbar').querySelector('output');
    out.textContent = fd.unit === '%' ? `${Math.round(v * 100)} %` : `${String(v).replace('.', ',')} ${fd.unit || ''}`.trim();
  }

  function universeLinesHtml(f) {
    return E.fixtureUniverses(f).map((e) =>
      `<div class="uni-line"><span class="uni-badge">U${e.universe}</span>Kanal ${e.from}–${e.to} · Pixel ${e.first + 1}–${e.first + e.count}</div>`).join('');
  }

  function renderFixtureProps() {
    const box = $('#fixtureProps');
    const f = selected();
    const it = !f && selectedItem();
    if (it) { renderItemProps(box, pluginDef(selItem.plugin), it); placeDetached(); return; }
    if (!f) { box.innerHTML = `<p class="note">${itemPlugins().length ? 'Streifen oder Gerät anklicken, um es zu bearbeiten.' : 'Streifen anklicken, um ihn zu bearbeiten.'}</p>`; placeDetached(); return; }
    const on = idBase(identifyId) === f.id;
    const findPx = on ? idPixel(identifyId) : 0;
    const groupN = groupList().length;
    const kinked = f.segs.length > 1;
    const nextPixelSeg = (k) => { let j = k + 1; while (j < f.segs.length && f.segs[j].cable) j++; return j < f.segs.length ? j : -1; };
    const segCards = f.segs.map((sg, k) => sg.cable ? `
          <div class="seg-card cable">
            <div class="seg-card-info"><span>⌁ Kabel</span><small>keine Pixel</small></div>
            <div class="seg-card-body">
              <label title="Länge des Kabels (frei, beim Ziehen passt sie sich an)"><small>Länge</small><input type="number" min="0" step="0.5" data-cablelen="${k}"><small>cm</small></label>
              <label class="ang"><input type="number" step="1" data-ang="${k}" title="Richtung in Grad"><small>°</small></label>
              <button class="btn x-del" data-delcable="${k}" title="Kabel entfernen">×</button>
            </div>
          </div>` : `
          <div class="seg-card ${sg.off ? 'is-off' : ''}">
            <div class="seg-card-head">
              <input type="text" class="seg-name" data-segname="${k}" placeholder="${esc(E.segName({ ...f, segs: f.segs.map((x, i) => (i === k ? { ...x, name: '' } : x)) }, k))}" title="Name des Abschnitts">
              <label class="seg-toggle" title="Aus = dieser Abschnitt leuchtet nie"><span>${sg.off ? 'Aus' : 'Aktiv'}</span><input type="checkbox" class="switch" data-segon="${k}"></label>
            </div>
            <div class="seg-card-info"><span data-range="${k}"></span><small class="seg-len" data-seglen="${k}"></small></div>
            <div class="seg-card-body">
              ${nextPixelSeg(k) >= 0
                ? `<label title="Knick nach Pixel … (gezählt ab Streifenanfang)"><small>Knick nach Pixel</small><input type="number" min="1" max="${f.pixels - 1}" data-kink="${k}"></label>`
                : '<small>bis zum Ende</small>'}
              <label class="ang"><input type="number" step="1" data-ang="${k}" title="Richtung in Grad (0° = nach rechts, 90° = nach unten)"><small>°</small></label>
              ${k > 0 && !f.segs[k - 1].cable ? `<button class="btn x-del" data-del="${k}" title="Knick vor diesem Abschnitt entfernen">×</button>` : ''}
            </div>
          </div>`).join('');
    const pixelSegCount = f.segs.filter((sg) => !sg.cable).length, cableCount = f.segs.length - pixelSegCount;

    box.innerHTML = (groupN > 1 ? `<div class="multi-note">${groupN} Streifen ausgewählt · Ziehen oder Pfeiltasten verschieben alle zusammen. Unten stehen die Einstellungen von „${esc(f.name)}“.</div>` : '') + `
      <div class="group" data-collapse="fx-basic">
        <div class="group-head"><span>Allgemein</span><span class="sub" id="fxLen"></span></div>
        <div class="group-body">
          <label class="row"><span>Name</span><input type="text" data-k="name"></label>
          <label class="row"><span>Pixel</span><input type="number" data-k="pixels" min="1" max="2000" class="short"></label>
          <div class="row"><span>Länge</span><div class="xy">
            <input type="number" step="1" min="1" id="fxLength" class="short"><small>cm</small><small class="seg-len">ohne Kabel</small></div></div>
          <div class="row"><span>Pixelabstand</span><div class="xy">
            <input type="number" step="0.01" min="0.1" id="pitch" class="short" title="Abstand von Pixel zu Pixel in cm"><small>cm</small><small class="seg-len" id="ppm"></small></div></div>
          <label class="row"><span>Farbfolge</span><select data-k="order" style="width:90px">${E.ORDERS.map((o) => `<option>${o}</option>`).join('')}</select></label>
          <label class="row"><span>Universum</span><input type="number" data-k="universe" min="0" max="32767" class="short"></label>
          <label class="row"><span>Startkanal</span><input type="number" data-k="address" min="1" max="510" class="short"></label>
          <div class="row"><span>Leistung</span><div class="xy">
            <input type="number" data-k="watts" min="1" max="5000" step="1" class="short" placeholder="?"><small>W bei Weiß</small></div></div>
          <div class="uni-lines" id="fxUnis"></div>
          <div class="row"><span>Testen</span><div><button id="identify" class="btn ${on ? 'active' : ''}" title="${on ? 'Nochmal klicken = aus' : 'Streifen aufleuchten lassen: Anfang grün, Ende rot'}">Identifizieren</button></div></div>
          <div class="px-find${findPx ? ' on' : ''}">
            <div class="row"><span>Pixel suchen</span>
              <div class="pf-ctl"><button class="btn mini" id="pfPrev" title="Ein Pixel zurück">◀</button><input type="range" id="pfRange" min="1" step="1" data-fine title="Ziehen = Pixel suchen · ⇧ gedrückt = 10× feiner"><button class="btn mini" id="pfNext" title="Ein Pixel weiter">▶</button><input type="number" id="pfNum" min="1" class="short"></div></div>
            <div class="btn-row pf-btns">
              <button class="btn" id="pfKink" title="Hier knickt der Streifen ab: Knick direkt nach diesem Pixel setzen">Knick nach diesem Pixel</button>
              <button class="btn" id="pfCable" title="Hier geht es mit einem Kabel (ohne Pixel) weiter: Kabel direkt nach diesem Pixel einfügen">Kabel nach diesem Pixel</button>
            </div>
          </div>
        </div>
      </div>

      <div class="group" data-collapse="fx-pos">
        <div class="group-head"><span>Position</span><span class="sub" id="fxEnd"></span></div>
        <div class="group-body">
          <div class="row"><span>Anfang X / Y</span><div class="xy">
            <input type="number" step="0.5" data-start="0" title="X (cm)"><input type="number" step="0.5" data-start="1" title="Y (cm)"></div></div>
          <div class="row"><span>Drehen</span><div class="btn-row" style="margin:0">
            <button class="btn" id="rotL" title="Um den Anfang 90° gegen den Uhrzeigersinn drehen">↺ 90°</button>
            <button class="btn" id="rotR" title="Um den Anfang 90° im Uhrzeigersinn drehen">↻ 90°</button>
            <button class="btn" id="flipHere" title="Anfang und Ende tauschen">⇄</button></div></div>
        </div>
      </div>

      <div class="group" data-collapse="fx-segs">
        <div class="group-head"><span>Knicke &amp; Abschnitte</span><span class="sub">${pixelSegCount} ${pixelSegCount === 1 ? 'Abschnitt' : 'Abschnitte'}${cableCount ? ` · ${cableCount} Kabel` : ''}</span></div>
        <div class="group-body seg-cards">${segCards}</div>
        <div class="group-foot">
          <div class="kink-row">
            <span>Knick nach Pixel</span>
            <input type="number" id="kinkPixel" min="1" max="${f.pixels - 1}" value="${Math.floor(f.pixels / 2)}">
            <button class="btn" id="addKink">Einfügen</button>
          </div>
          <div class="kink-row" style="margin-top:6px">
            <span>Kabel nach Pixel</span>
            <input type="number" id="cablePixel" min="1" max="${f.pixels - 1}" value="${Math.floor(f.pixels / 2)}">
            <button class="btn" id="addCable">Einfügen</button>
          </div>
          ${kinked ? '<div class="foot-link"><button class="link" id="straighten">Alle Knicke &amp; Kabel entfernen</button></div>' : ''}
        </div>
      </div>`;

    const changed = (rerender) => { fixturesChanged(); renderFixtureList(); if (rerender) renderFixtureProps(); else refreshPositionFields(); };
    const numVal = (input) => { const v = Number(input.value); return input.value === '' || !Number.isFinite(v) ? null : v; };

    for (const input of box.querySelectorAll('[data-k]')) {
      const k = input.dataset.k;
      input.value = f[k];
      input.addEventListener(input.tagName === 'SELECT' ? 'change' : 'input', () => {
        if (k === 'name' || k === 'order') f[k] = input.value;
        else {
          const v = numVal(input);
          if (k === 'watts') { f.watts = v > 0 ? Math.min(5000, v) : null; changed(false); return; }
          if (v === null) return;
          if (k === 'pixels') E.setTotalPixels(f, v);
          else Object.assign(f, E.normalizeFixture({ ...f, [k]: v }));
        }
        changed(false);
        if (k === 'name') renderParams();
      });
      if (k === 'pixels') input.addEventListener('change', () => renderFixtureProps());
    }
    for (const input of box.querySelectorAll('[data-start]')) {
      const ax = Number(input.dataset.start);
      input.addEventListener('input', () => { const v = numVal(input); if (v === null) return; f.start[ax] = v; E.layout(f); changed(false); });
    }
    $('#pitch').addEventListener('input', (e) => { const v = numVal(e.target); if (v === null || v <= 0) return; E.setPitch(f, v); changed(false); });
    // Länge eingeben: die Pixelzahl bleibt, der Pixelabstand passt sich an
    $('#fxLength').addEventListener('change', (e) => {
      const v = numVal(e.target);
      if (v === null || v <= 0) return refreshPositionFields(true);
      E.setPitch(f, v / f.pixels);
      changed(false); refreshPositionFields(true);
    });
    $('#fxLength').addEventListener('keydown', (e) => { if (e.key === 'Enter') e.target.blur(); });
    for (const input of box.querySelectorAll('[data-kink]')) {
      const k = Number(input.dataset.kink);
      const apply = () => {
        const v = numVal(input);
        const before = f.segs.slice(0, k).reduce((a, sg) => a + sg.n, 0);
        const end = before + f.segs[k].n + f.segs[nextPixelSeg(k)].n;
        if (v === null || !E.moveKink(f, k, v)) {
          alert(`Dieser Knick muss zwischen Pixel ${before + 1} und ${end - 1} liegen (wegen der Knicke davor und danach).`);
          refreshPositionFields(true);
          return;
        }
        changed(false);
      };
      input.addEventListener('change', apply);
      input.addEventListener('keydown', (e) => { if (e.key === 'Enter') input.blur(); });
    }
    for (const input of box.querySelectorAll('[data-ang]')) {
      const k = Number(input.dataset.ang);
      input.addEventListener('input', () => { const v = numVal(input); if (v === null) return; f.segs[k].a = E.normAngle(v); E.layout(f); changed(false); });
    }
    for (const input of box.querySelectorAll('[data-segname]')) {
      const k = Number(input.dataset.segname);
      input.value = f.segs[k].name;
      input.addEventListener('input', () => { f.segs[k].name = input.value; sync(); });
      input.addEventListener('change', renderParams);
    }
    for (const input of box.querySelectorAll('[data-segon]')) {
      const k = Number(input.dataset.segon);
      input.checked = !f.segs[k].off;
      input.addEventListener('change', () => { f.segs[k].off = !input.checked; changed(true); renderParams(); });
    }
    for (const input of box.querySelectorAll('[data-cablelen]')) {
      const k = Number(input.dataset.cablelen);
      input.addEventListener('input', () => { const v = numVal(input); if (v === null || v < 0) return; f.segs[k].len = v; E.layout(f); changed(false); });
    }
    for (const b of box.querySelectorAll('[data-delcable]')) b.onclick = () => { E.removeCable(f, Number(b.dataset.delcable)); changed(true); };
    const addCable = () => {
      const n = Math.round(Number($('#cablePixel').value));
      if (!(n >= 1 && n < f.pixels)) { alert(`Bitte eine Zahl zwischen 1 und ${f.pixels - 1} eingeben.`); return; }
      if (E.insertCable(f, n) < 0) { alert(`Nach Pixel ${n} gibt es schon ein Kabel.`); return; }
      changed(true); renderParams();
    };
    $('#addCable').onclick = addCable;
    $('#cablePixel').addEventListener('keydown', (e) => { if (e.key === 'Enter') addCable(); });
    for (const b of box.querySelectorAll('[data-del]')) b.onclick = () => { E.removeKink(f, Number(b.dataset.del)); changed(true); renderParams(); };
    const addKink = () => {
      const n = Math.round(Number($('#kinkPixel').value));
      if (!(n >= 1 && n < f.pixels)) { alert(`Bitte eine Zahl zwischen 1 und ${f.pixels - 1} eingeben.`); return; }
      if (E.kinkAfterPixel(f, n) < 0) { alert(`Nach Pixel ${n} gibt es schon einen Knick.`); return; }
      changed(true); renderParams();
    };
    $('#addKink').onclick = addKink;
    $('#kinkPixel').addEventListener('keydown', (e) => { if (e.key === 'Enter') addKink(); });
    $('#rotL').onclick = () => { E.rotateFixture(f, -90); changed(false); };
    $('#rotR').onclick = () => { E.rotateFixture(f, 90); changed(false); };
    $('#flipHere').onclick = () => { E.reverseFixture(f); changed(true); };
    if ($('#straighten')) $('#straighten').onclick = () => { E.straighten(f); changed(true); renderParams(); };
    $('#identify').onclick = () => setIdentify(on ? null : f.id); // an = nochmal klicken schaltet aus
    // Pixel suchen
    const pfRange = $('#pfRange'), pfNum = $('#pfNum');
    pfRange.max = f.pixels; pfNum.max = f.pixels;
    const pfShow = (k) => { pfRange.value = k; pfNum.value = k; fillBar(pfRange); };
    pfShow(findPx || 1);
    const pfSet = (k) => {
      k = Math.max(1, Math.min(f.pixels, Math.round(k) || 1));
      pfShow(k);
      const was = idPixel(identifyId);
      setIdentify(f.id + '#' + k, true);
      if (!was) { document.querySelector('.px-find').classList.add('on'); $('#identify').classList.add('active'); $('#identify').title = 'Nochmal klicken = aus'; }
    };
    pfRange.addEventListener('input', () => pfSet(Number(pfRange.value)));
    pfNum.addEventListener('change', () => pfSet(Number(pfNum.value)));
    pfNum.addEventListener('keydown', (e) => { if (e.key === 'Enter') pfSet(Number(pfNum.value)); });
    $('#pfPrev').onclick = () => pfSet(Number(pfRange.value) - 1);
    $('#pfNext').onclick = () => pfSet(Number(pfRange.value) + 1);
    $('#pfCable').onclick = () => {
      const k = Number(pfRange.value);
      if (!(k >= 1 && k < f.pixels)) { alert('Nach dem letzten Pixel kann kein Kabel kommen.'); return; }
      if (E.insertCable(f, k) < 0) { alert(`Nach Pixel ${k} gibt es schon ein Kabel.`); return; }
      changed(true); renderParams(); renderFixtureProps();
    };
    $('#pfKink').onclick = () => {
      const k = Number(pfRange.value);
      if (!(k >= 1 && k < f.pixels)) { alert('Nach dem letzten Pixel kann kein Knick kommen.'); return; }
      if (E.kinkAfterPixel(f, k) < 0) { alert(`Nach Pixel ${k} gibt es schon einen Knick.`); return; }
      changed(true); renderParams(); renderFixtureProps();
    };
    applyCollapse(box);
    refreshPositionFields(true);
    placeDetached(); // herausgelöste Gruppen (z. B. „Position“) wieder in ihr eigenes Fenster
  }

  // Felder aktualisieren, ohne das Panel neu aufzubauen (z. B. während des Ziehens)
  function refreshPositionFields(all) {
    const f = selected();
    if (!f) return;
    const set = (el, v) => { if (el && (all || document.activeElement !== el)) el.value = v; };
    for (const el of document.querySelectorAll('#fixtureProps [data-start]')) set(el, round1(f.start[Number(el.dataset.start)]));
    let acc = 0;
    f.segs.forEach((sg, k) => {
      if (sg.cable) { set(document.querySelector(`#fixtureProps [data-cablelen="${k}"]`), round1(sg.len)); return; }
      const from = acc + 1; acc += sg.n;
      const r = document.querySelector(`#fixtureProps [data-range="${k}"]`);
      if (r) r.textContent = `Pixel ${from}–${acc} · ${sg.n} px`;
      set(document.querySelector(`#fixtureProps [data-kink="${k}"]`), acc);
    });
    for (const el of document.querySelectorAll('#fixtureProps [data-ang]')) set(el, f.segs[Number(el.dataset.ang)].a);
    for (const el of document.querySelectorAll('#fixtureProps [data-seglen]')) {
      const k = Number(el.dataset.seglen);
      if (k < f.segs.length) el.textContent = `${round1(E.segLength(f, k))} cm`;
    }
    set($('#pitch'), f.pitch);
    set($('#fxLength'), round1(E.fixtureLength(f)));
    const ppm = $('#ppm'); if (ppm) ppm.textContent = `${round1(100 / f.pitch)} Pixel/m`;
    const end = f.points[f.points.length - 1], endEl = $('#fxEnd');
    if (endEl) endEl.textContent = `Ende ${round1(end[0])} / ${round1(end[1])} cm`;
    const u = $('#fxUnis'), l = $('#fxLen');
    if (u) u.innerHTML = universeLinesHtml(f);
    if (l) l.textContent = `${f.pixels} px · ${round1(E.fixtureLength(f))} cm · ${f.order}`;
  }

  function select(id) {
    selectedId = id;
    selItem = null;
    groupIds.clear();
    renderFixtureList();
    renderFixtureProps();
  }

  function toggleGroup(id) {
    const f = state.fixtures.find((x) => x.id === id);
    if (!f) return;
    if (inGroup(f)) {
      groupIds.delete(id);
      if (selectedId === id) { const rest = groupList(); selectedId = rest.length ? rest[rest.length - 1].id : null; groupIds.delete(selectedId); }
    } else {
      if (selectedId) groupIds.add(selectedId);
      selectedId = id;
    }
    renderFixtureList();
    renderFixtureProps();
  }

  function addStrip() {
    const g = state.stage.grid, last = state.fixtures[state.fixtures.length - 1];
    const y = last ? Math.max(...last.points.map((p) => p[1])) + 4 * g : state.stage.h / 2;
    const u = last ? Math.max(...E.fixtureUniverses(last).map((e) => e.universe)) + 1 : 0;
    const f = E.normalizeFixture({
      name: `Streifen ${state.fixtures.length + 1}`, order: 'BGR', universe: u, address: 1,
      pitch: last ? last.pitch : 3.2, start: [round1(state.stage.w * 0.1), y], segs: [{ n: 50, a: 0 }],
    }, state.fixtures.length);
    state.fixtures.push(f);
    fixturesChanged();
    select(f.id);
  }

  function duplicateStrip() {
    const f = selected(); if (!f) return;
    const g = state.stage.grid * 2;
    const u = Math.max(...state.fixtures.flatMap((x) => E.fixtureUniverses(x).map((e) => e.universe))) + 1;
    const c = E.normalizeFixture({ ...f, id: E.newId(), name: f.name + ' Kopie', universe: u, start: [f.start[0], f.start[1] + g] });
    state.fixtures.splice(state.fixtures.indexOf(f) + 1, 0, c);
    fixturesChanged();
    select(c.id);
  }

  function flipStrip() {
    const f = selected(); if (!f) return;
    E.reverseFixture(f);
    fixturesChanged();
    renderFixtureProps();
  }

  function deleteStrip() {
    const f = selected(); if (!f) return;
    askDanger(`„${f.name}“ löschen?`, 'Der Streifen wird entfernt. Mit ⌘Z lässt er sich zurückholen.', 'Löschen', () => deleteStripNow(f));
  }
  function deleteStripNow(f) {
    const idx = state.fixtures.indexOf(f);
    state.fixtures.splice(idx, 1);
    if (idBase(identifyId) === f.id) setIdentify(null);
    fixturesChanged();
    const next = state.fixtures[Math.min(idx, state.fixtures.length - 1)];
    select(next ? next.id : null);
  }

  $('#addStrip').onclick = addStrip;
  $('#dupStrip').onclick = duplicateStrip;
  $('#flipStrip').onclick = flipStrip;
  $('#delStrip').onclick = deleteStrip;

  $('#autoSeparate').onclick = () => {
    // Jeder Streifen beginnt in einem neuen Universum (lange Streifen bekommen entsprechend mehrere)
    let u = 0;
    for (const f of state.fixtures) {
      f.universe = u; f.address = 1;
      u = E.pixelAddress(f, f.pixels - 1)[0] + 1;
    }
    fixturesChanged(); renderFixtureList(); renderFixtureProps();
  };
  $('#autoChain').onclick = () => {
    let u = state.fixtures[0] ? state.fixtures[0].universe : 0, ch = 0;
    for (const f of state.fixtures) {
      if (ch + 3 > 512) { u++; ch = 0; }
      f.universe = u; f.address = ch + 1;
      const [lu, lch] = E.pixelAddress(f, f.pixels - 1);
      u = lu; ch = lch + 3;
    }
    fixturesChanged(); renderFixtureList(); renderFixtureProps();
  };

  // ---------- Universen-Übersicht ----------
  function renderUniverses() {
    const box = $('#universeList');
    const usage = E.universeUsage(state);
    if (!usage.length) { box.innerHTML = '<div class="empty">Keine Universen belegt.</div>'; return; }
    box.innerHTML = usage.map((u) => `
      <div class="uni-block">
        <div class="uni-head"><span class="uni-badge">U${u.universe}</span><small>${Math.min(512, u.used)} / 512 Kanäle</small></div>
        <div class="uni-bar">${u.parts.map((p) => `<i style="left:${((p.from - 1) / 512) * 100}%;width:${((p.to - p.from + 1) / 512) * 100}%"></i>`).join('')}</div>
        ${u.parts.map((p) => `<div class="uni-part">${esc(p.fixture.name)} · Kanal ${p.from}–${p.to} (${p.count} px)</div>`).join('')}
        ${u.overlaps.map(([a, b]) => `<div class="uni-warn">⚠︎ ${esc(a.name)} und ${esc(b.name)} überschneiden sich!</div>`).join('')}
      </div>`).join('');
  }

  // ---------- Ausgabe / Projekt ----------
  function renderOutput() {
    renderLimit();
    renderPluginOutputs();
    $('#ip').value = state.output.ip;
    $('#enabled').checked = state.output.enabled;
    $('#gamma').checked = state.output.gamma;
    $('#spread').checked = state.output.spread;
    $('#artsync').checked = state.output.artsync;
    $('#fps').value = state.output.fps;
  }
  $('#ip').addEventListener('change', (e) => { state.output.ip = e.target.value.trim(); sync(); });
  $('#enabled').addEventListener('change', (e) => { state.output.enabled = e.target.checked; sync(); renderStatus(); });
  $('#gamma').addEventListener('change', (e) => { state.output.gamma = e.target.checked; sync(); });
  $('#spread').addEventListener('change', (e) => { state.output.spread = e.target.checked; sync(); });
  $('#artsync').addEventListener('change', (e) => { state.output.artsync = e.target.checked; sync(); });
  $('#fps').addEventListener('change', (e) => { state.output.fps = Math.min(60, Math.max(1, Math.round(+e.target.value || 40))); renderOutput(); sync(); });

  // Decoder im Netzwerk suchen (ArtPoll über den Server)
  $('#discoverBtn').onclick = () => {
    const list = $('#nodeList');
    list.classList.remove('hidden');
    if (!connected) { list.innerHTML = '<div class="empty">Keine Verbindung zum Server.</div>'; return; }
    list.innerHTML = '<div class="empty">Suche läuft …</div>';
    $('#discoverBtn').disabled = true;
    ws.send(JSON.stringify({ type: 'discover' }));
  };
  function renderNodes(m) {
    $('#discoverBtn').disabled = false;
    const list = $('#nodeList');
    list.classList.remove('hidden');
    if (!m.ok) { list.innerHTML = '<div class="empty">Suche nicht möglich: Port 6454 ist belegt (läuft z. B. QLC+ gleichzeitig?). Senden funktioniert trotzdem.</div>'; return; }
    const own = m.ownReply ? '<div class="empty warn-text">Ein Art-Net-Programm auf diesem Mac hat geantwortet (z. B. QLC+). Bitte beenden – es ist kein Decoder und kann stören.</div>' : '';
    if (!m.nodes.length) {
      list.innerHTML = own + '<div class="empty">Kein Decoder gefunden. Viele günstige Decoder antworten nicht auf die Suche – dann einfach die Ziel-IP von Hand eintragen (z. B. 192.168.1.255). Der Mac braucht dafür eine feste IP im selben Bereich.</div>';
      return;
    }
    list.innerHTML = '';
    for (const n of m.nodes) {
      const row = document.createElement('div');
      row.className = 'node-row' + (n.ip === state.output.ip ? ' current' : '');
      row.innerHTML = '<div class="node-info"><b></b><small></small></div><button class="btn"></button>';
      row.querySelector('b').textContent = n.short || n.long || 'Art-Net-Gerät';
      row.querySelector('small').textContent = [n.ip, n.universes.length ? 'Univ. ' + n.universes.join(', ') : '', n.long && n.long !== n.short ? n.long : ''].filter(Boolean).join(' · ');
      const b = row.querySelector('button');
      b.textContent = n.ip === state.output.ip ? 'Aktiv' : 'Verwenden';
      b.disabled = n.ip === state.output.ip;
      b.onclick = () => { state.output.ip = n.ip; renderOutput(); sync(); renderNodes(m); };
      list.appendChild(row);
    }
  }

  // Sicherungen (macht der Server automatisch)
  let backups = [];
  function backupLabel(name) {
    const m = name.match(/(\d{4})-(\d\d)-(\d\d)_(\d\d)-(\d\d)-(\d\d)/);
    return m ? `${m[3]}.${m[2]}.${m[1]}  ${m[4]}:${m[5]}:${m[6]}` : name;
  }
  function renderBackups() {
    const sel = $('#backupSel');
    const keep = sel.value;
    const fmt = backupLabel;
    sel.innerHTML = backups.length ? backups.map((b) => `<option value="${esc(b.name)}">${fmt(b.name)}</option>`).join('') : '<option value="">(noch keine)</option>';
    if (backups.some((b) => b.name === keep)) sel.value = keep;
    $('#backupRestore').disabled = !backups.length;
  }
  $('#backupRestore').onclick = () => {
    const name = $('#backupSel').value;
    if (!name || !connected) return;
    if (!confirm(`Sicherung vom ${$('#backupSel').selectedOptions[0].textContent} laden?\nDer jetzige Stand wird vorher gesichert und lässt sich mit ⌘Z zurückholen.`)) return;
    ws.send(JSON.stringify({ type: 'restoreBackup', name }));
  };
  $('#backupNow').onclick = () => { if (connected) ws.send(JSON.stringify({ type: 'backupNow' })); };
  renderBackups();

  // Presets & Effekt-Pools als eigene Datei – zum Weitergeben oder für fertige Pakete (z. B. "Deep Hypnotic Groove")
  $('#libExport').onclick = () => {
    const data = { twilightLibrary: 1, presets: state.presets, pools: state.pools };
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
    a.download = 'twilight-presets.json';
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  };
  $('#libImport').onclick = () => $('#libImportFile').click();
  $('#libImportFile').addEventListener('change', async (e) => {
    const file = e.target.files[0];
    e.target.value = '';
    if (!file) return;
    let data;
    try { data = JSON.parse(await file.text()); } catch { return alert('Die Datei konnte nicht gelesen werden.'); }
    // geht auch mit einer ganzen Projektdatei: dann werden nur deren Presets und Pools übernommen
    const lib = E.normalizeState({ presets: data.presets || [], pools: data.pools || [] });
    if (!lib.presets.length && !lib.pools.length) return alert('In der Datei sind keine Presets oder Effekt-Pools.');
    const ids = new Set([...state.presets.map((p) => p.id), ...state.pools.map((p) => p.id)]);
    const names = new Set(state.presets.map((p) => p.name));
    const remap = new Map();
    for (const p of lib.presets) {
      if (ids.has(p.id)) { const n = E.newId(); remap.set(p.id, n); p.id = n; }
      // gleicher Name schon vorhanden: Nummer anhängen
      let name = p.name, k = 2;
      while (names.has(name)) name = `${p.name} (${k++})`;
      p.name = name; names.add(name); ids.add(p.id);
      state.presets.push(p);
    }
    for (const pl of lib.pools) {
      if (ids.has(pl.id)) pl.id = E.newId();
      pl.order = pl.order.map((id) => remap.get(id) || id);
      ids.add(pl.id);
      state.pools.push(pl);
    }
    renderDeck(); renderPoolsTab(); renderParams(); sync();
    alert(`Hinzugefügt: ${lib.presets.length} Presets und ${lib.pools.length} Effekt-Pools.`);
  });

  // ---------- Handy-Fernbedienung (Einstellungen am Computer) ----------
  function renderRemote() {
    const on = $('#remoteOn'), pin = $('#remotePin');
    if (!on) return;
    on.checked = !!remoteCfg.enabled;
    $('#remoteEdit').checked = remoteCfg.edit !== false;
    if (document.activeElement !== pin) pin.value = remoteCfg.pin || '';
    const ifs = ((serverStatus && serverStatus.interfaces) || []).filter((i) => !i.address.startsWith('169.254.'));
    const port = (serverStatus && serverStatus.port) || remoteCfg.port || 3000;
    $('#remoteUrls').innerHTML = !remoteCfg.enabled ? ''
      : ifs.length ? ifs.map((i) => `<div><code>http://${esc(i.address)}${port === 80 ? '' : ':' + port}</code><small>${esc(i.name)}</small></div>`).join('')
      : '<div class="warn-text">Dieser Computer ist gerade mit keinem WLAN verbunden.</div>';
    const n = (serverStatus && serverStatus.remoteClients) || 0;
    $('#remoteInfo').textContent = !remoteCfg.enabled ? 'aus' : n ? `an · ${n} Handy${n > 1 ? 's' : ''} verbunden` : 'an';
  }
  const sendRemoteCfg = (set) => { if (connected) ws.send(JSON.stringify({ type: 'remoteConfig', set })); };
  $('#remoteOn').addEventListener('change', (e) => {
    const pin = $('#remotePin').value.replace(/\D/g, '');
    if (e.target.checked && pin.length < 4) {
      e.target.checked = false;
      alert('Bitte zuerst einen PIN mit 4 bis 8 Ziffern eingeben.');
      $('#remotePin').focus();
      return;
    }
    sendRemoteCfg({ enabled: e.target.checked, pin });
  });
  $('#remoteEdit').addEventListener('change', (e) => sendRemoteCfg({ edit: e.target.checked }));
  $('#remotePin').addEventListener('change', (e) => {
    const pin = e.target.value.replace(/\D/g, '').slice(0, 8);
    e.target.value = pin;
    sendRemoteCfg({ enabled: remoteCfg.enabled && pin.length >= 4, pin });
  });

  // ---------- Projekte: Neu, Öffnen, Speichern, Speichern unter, Datei ----------
  // Ein Projekt enthält alles: Streifen, Effekte, Presets, Pools, MIDI, Ausgabe und die Fensteranordnung ("ui").
  // "Ungespeichert" = der Inhalt weicht von dem ab, was beim letzten Speichern drin war (Fingerabdruck savedSig).
  const SIG_SKIP = ['live', 'transition', 'clock', 'master', 'blackout', 'recentColors', 'project', 'effect'];
  function projectSig() {
    const str = JSON.stringify(Object.fromEntries(Object.entries(state).filter(([k]) => !SIG_SKIP.includes(k))));
    let h = 5381;
    for (let i = 0; i < str.length; i++) h = ((h * 33) ^ str.charCodeAt(i)) >>> 0;
    return h.toString(36) + ':' + str.length;
  }
  // neues oder gerade geöffnetes Projekt ohne Fingerabdruck: der jetzige Stand gilt als "unverändert"
  const isDirty = () => {
    if (state.project.savedSig === null) { state.project.savedSig = projectSig(); sync(true); }
    return state.project.savedSig !== projectSig();
  };
  let projTimer = null;
  function renderProject() {
    clearTimeout(projTimer);
    projTimer = setTimeout(() => {
      $('#projName').textContent = state.project.name;
      $('#projDirty').classList.toggle('hidden', !isDirty());
      document.title = `${state.project.name}${isDirty() ? ' •' : ''} – Twilight`;
    }, 120);
  }
  // Fensteranordnung gehört mit ins Projekt
  const UI_KEYS = { layout: 'lichtmatrix-layout', panels: 'lichtmatrix-panels', collapsed: 'lichtmatrix-collapsed' };
  function collectUi() {
    const ui = {};
    for (const [k, key] of Object.entries(UI_KEYS)) { try { ui[k] = JSON.parse(localStorage.getItem(key)); } catch {} }
    return ui;
  }
  function applyUi(ui) {
    if (!ui) return false;
    for (const [k, key] of Object.entries(UI_KEYS)) { try { if (ui[k] != null) localStorage.setItem(key, JSON.stringify(ui[k])); } catch {} }
    return true;
  }
  const wsSend = (m) => { if (!connected) { alert('Keine Verbindung zum Twilight-Server.'); return false; } ws.send(JSON.stringify(m)); return true; };

  // --- kleine Dialoge (statt Browser-Fenstern) ---
  let dlgSeq = 0;
  function dialog(title, body, buttons) {
    const wrap = $('#dlgWrap'), dlg = $('#dlg'), my = ++dlgSeq;
    dlg.innerHTML = `<div class="dlg-title"></div><div class="dlg-body"></div><div class="dlg-btns"></div>`;
    dlg.querySelector('.dlg-title').textContent = title;
    const b = dlg.querySelector('.dlg-body');
    if (typeof body === 'string') b.innerHTML = body; else if (body) b.appendChild(body);
    const close = () => { document.removeEventListener('keydown', onKey, true); if (dlgSeq === my) wrap.classList.add('hidden'); };
    const btnBox = dlg.querySelector('.dlg-btns');
    let primary = null;
    for (const bt of buttons) {
      const el = document.createElement('button');
      el.className = 'btn' + (bt.primary ? ' primary' : '') + (bt.danger ? ' danger' : '');
      el.textContent = bt.label;
      // false = Dialog bleibt offen; hat die Aktion schon einen neuen Dialog geöffnet, bleibt der stehen
      el.onclick = () => { if (bt.action && bt.action() === false) return; if (dlgSeq === my) close(); };
      btnBox.appendChild(el);
      if (bt.primary) primary = el;
    }
    const onKey = (e) => {
      // Tag-Feld: Enter fügt den Tag hinzu, Esc schließt erst die Vorschlagsliste
      const inTag = e.target.classList && e.target.classList.contains('tag-input');
      if (e.key === 'Escape') { if (inTag && tagMenu.el) { closeTagMenu(); e.preventDefault(); e.stopPropagation(); return; } e.preventDefault(); closeTagMenu(); close(); }
      else if (e.key === 'Enter' && primary && !(e.target.tagName === 'BUTTON') && !(inTag && (e.target.value.trim() || tagMenu.el))) { e.preventDefault(); primary.click(); }
    };
    document.addEventListener('keydown', onKey, true);
    wrap.classList.remove('hidden');
    const first = dlg.querySelector('input, .dlg-list button, .btn.primary');
    if (first) { first.focus(); if (first.select) first.select(); }
    return close;
  }
  // Rückfrage vor etwas Endgültigem (Löschen …): roter Knopf statt der grauen Browser-Abfrage
  function askDanger(title, text, label, fn, onCancel) {
    const p = document.createElement('p'); p.style.margin = '0'; p.textContent = text || '';
    dialog(title, p, [
      { label: 'Abbrechen', action: () => { if (onCancel) onCancel(); } },
      { label, primary: true, danger: true, action: fn },
    ]);
  }
  // vor Neu / Öffnen: ungespeicherte Änderungen?
  function confirmUnsaved(then) {
    if (!isDirty()) return then();
    dialog(`Änderungen an „${state.project.name}“ speichern?`, '<p>Sonst gehen die Änderungen seit dem letzten Speichern verloren.</p>', [
      { label: 'Abbrechen' },
      { label: 'Nicht speichern', danger: true, action: () => { then(); } },
      { label: 'Speichern', primary: true, action: () => { saveProject(then); } },
    ]);
  }
  let projectList = [], afterSave = null;
  function saveProject(then) {
    if (state.project.name === 'Unbenannt') return saveProjectAs(then);
    afterSave = then || null;
    state.project.savedSig = projectSig();
    wsSend({ type: 'saveProject', name: state.project.name, ui: collectUi(), sig: state.project.savedSig });
  }
  function saveProjectAs(then) {
    const box = document.createElement('div');
    box.innerHTML = '<label class="dlg-field"><span>Name</span><input type="text" maxlength="60" spellcheck="false"></label><p class="dlg-hint"></p>';
    const input = box.querySelector('input'), hint = box.querySelector('.dlg-hint');
    input.value = state.project.name === 'Unbenannt' ? '' : state.project.name;
    input.placeholder = 'z. B. Club Halle';
    const check = () => { const n = input.value.trim(); hint.textContent = n && n !== state.project.name && projectList.some((p) => p.name.toLowerCase() === n.toLowerCase()) ? `„${n}“ gibt es schon und wird überschrieben.` : ''; };
    input.addEventListener('input', check);
    wsSend({ type: 'projects' });
    dialog('Projekt speichern unter', box, [
      { label: 'Abbrechen' },
      { label: 'Speichern', primary: true, action: () => {
        const n = input.value.trim();
        if (!n) { input.focus(); return false; }
        afterSave = then || null;
        state.project.name = n;
        state.project.savedSig = projectSig();
        wsSend({ type: 'saveProject', name: n, ui: collectUi(), sig: state.project.savedSig });
      } },
    ]);
    setTimeout(check, 300);
  }
  let openListBox = null;
  function openProjectDialog() {
    confirmUnsaved(() => {
      const box = document.createElement('div');
      box.className = 'dlg-list';
      box.innerHTML = '<p class="dlg-hint">Lade Projekte …</p>';
      const close = dialog('Projekt öffnen', box, [{ label: 'Andere Datei …', action: () => { openListBox = null; $('#importFile').click(); } }, { label: 'Abbrechen' }]);
      openListBox = { box, close };
      wsSend({ type: 'projects' });
    });
  }
  function renderOpenList() {
    if (!openListBox || !document.body.contains(openListBox.box)) { openListBox = null; return; }
    const { box, close } = openListBox;
    if (!projectList.length) { box.innerHTML = '<p class="dlg-hint">Noch keine gespeicherten Projekte. Speichere eins mit „Speichern unter …“.</p>'; return; }
    box.innerHTML = '';
    for (const p of projectList) {
      const row = document.createElement('div');
      row.className = 'dlg-row' + (p.name === state.project.name ? ' current' : '');
      row.innerHTML = '<button class="dlg-open"><b></b><small></small></button><button class="dlg-del" title="Projekt löschen">✕</button>';
      row.querySelector('b').textContent = p.name;
      row.querySelector('small').textContent = new Date(p.mtime).toLocaleString('de-DE', { dateStyle: 'medium', timeStyle: 'short' });
      row.querySelector('.dlg-open').onclick = () => { close(); openListBox = null; wsSend({ type: 'openProject', name: p.name }); };
      row.querySelector('.dlg-del').onclick = () => {
        askDanger(`Projekt „${p.name}“ löschen?`, 'Das Projekt wird endgültig gelöscht.', 'Löschen',
          () => { wsSend({ type: 'deleteProject', name: p.name }); setTimeout(openProjectDialog, 0); }, () => setTimeout(openProjectDialog, 0));
      };
      box.appendChild(row);
    }
  }
  function newProject() { confirmUnsaved(() => wsSend({ type: 'newProject' })); }
  function exportProjectFile() {
    const doExport = (name) => {
      const data = { ...state, project: { ...state.project, name }, ui: collectUi() };
      const a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
      a.download = name + '.twilight.json';
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    };
    const box = document.createElement('div');
    box.innerHTML = '<label class="dlg-field"><span>Dateiname</span><input type="text" maxlength="60" spellcheck="false"></label><p class="dlg-hint">Die Datei landet in deinem Downloads-Ordner und enthält das komplette Projekt.</p>';
    const input = box.querySelector('input');
    input.value = state.project.name === 'Unbenannt' ? '' : state.project.name;
    input.placeholder = 'z. B. Club Halle';
    dialog('Als Datei exportieren', box, [
      { label: 'Abbrechen' },
      { label: 'Exportieren', primary: true, action: () => { const n = input.value.replace(/[\\/:*?"<>|]/g, '').trim(); if (!n) { input.focus(); return false; } doExport(n); } },
    ]);
  }
  function importProjectFile() { confirmUnsaved(() => $('#importFile').click()); }
  $('#importFile').addEventListener('change', async (e) => {
    const file = e.target.files[0];
    e.target.value = '';
    if (!file) return;
    let data;
    try { data = JSON.parse(await file.text()); } catch { return alert('Die Datei konnte nicht gelesen werden.'); }
    wsSend({ type: 'openData', data, name: (data.project && data.project.name) || file.name.replace(/(\.twilight)?\.json$/i, '') });
  });
  // Projektdatei ins Fenster ziehen = öffnen
  window.addEventListener('dragover', (e) => { if (e.dataTransfer && [...e.dataTransfer.types].includes('Files')) e.preventDefault(); });
  window.addEventListener('drop', (e) => {
    const file = e.dataTransfer && e.dataTransfer.files[0];
    if (!file) return;
    e.preventDefault();
    if (!/\.json$/i.test(file.name)) return alert('Nur Twilight-Projektdateien (.json) lassen sich hier öffnen.');
    confirmUnsaved(async () => {
      let data;
      try { data = JSON.parse(await file.text()); } catch { return alert('Die Datei konnte nicht gelesen werden.'); }
      wsSend({ type: 'openData', data, name: (data.project && data.project.name) || file.name.replace(/(\.twilight)?\.json$/i, '') });
    });
  });
  // Antworten vom Server
  function onProjectMessage(m) {
    if (m.type === 'projects') { projectList = m.list || []; renderOpenList(); }
    else if (m.type === 'projectSaved') {
      projectList = m.list || projectList;
      renderProject();
      toast(`„${m.name}“ gespeichert`);
      const t = afterSave; afterSave = null; if (t) t();
    } else if (m.type === 'projectOpened') {
      // Fensteranordnung des Projekts übernehmen: einmal neu laden, damit alles sauber aufgebaut wird
      if (applyUi(m.ui)) { location.reload(); return; }
      toast(`„${m.name}“ geöffnet`);
      fitView();
    } else if (m.type === 'projectError') alert(m.text);
  }
  // Läuft im Hintergrund noch ein alter Twilight-Server? Dann passen Oberfläche und Server nicht zusammen.
  function checkServerVersion(v) {
    const mine = $('.brand .ver').textContent.replace(/^v/, '');
    const old = $('#versionWarn');
    if (v === mine) { if (old) old.remove(); return; }
    if (old) return;
    const t = document.createElement('div');
    t.id = 'versionWarn'; t.className = 'toast warn';
    t.textContent = `Im Hintergrund läuft noch ein alter Twilight-Server (${v ? 'v' + v : 'älter als v1.73'}). Bitte Twilight beenden und neu starten.`;
    document.body.appendChild(t);
  }
  function toast(text) {
    const t = document.createElement('div');
    t.className = 'toast'; t.textContent = text;
    document.body.appendChild(t);
    setTimeout(() => t.classList.add('out'), 1600);
    setTimeout(() => t.remove(), 2100);
  }
  // ---------- Menüleiste oben: Projekt · Fenster · Einrichten ----------
  // Wie in anderen Programmen: Klick öffnet, mit offenem Menü über die Leiste fahren wechselt, Esc / Klick daneben schließt.
  function menuItem(label, opts, fn) {
    const o = opts || {};
    const b = document.createElement('button');
    b.className = 'ctx-item' + (o.danger ? ' danger' : '');
    b.disabled = !!o.disabled;
    b.innerHTML = '<i></i><span></span><kbd></kbd>';
    b.querySelector('i').textContent = o.check ? '✓' : '';
    b.querySelector('span').textContent = label;
    b.querySelector('kbd').textContent = o.key || '';
    b.onclick = (ev) => { ev.stopPropagation(); closeCtx(); fn(); };
    b.addEventListener('mouseenter', hideCtxSub);
    ctxMenu.appendChild(b);
    return b;
  }
  const menuSep = () => ctxMenu.appendChild(Object.assign(document.createElement('div'), { className: 'ctx-sep' }));
  const MENUS = {
    project() {
      menuItem('Neu', {}, newProject);
      menuItem('Öffnen …', { key: '⌘O' }, openProjectDialog);
      menuItem('Speichern', { key: '⌘S' }, () => saveProject());
      menuItem('Speichern unter …', { key: '⇧⌘S' }, () => saveProjectAs());
      menuSep();
      menuItem('Sicherungen …', {}, backupDialog);
      menuSep();
      menuItem('Twilight beenden', { danger: true }, quitApp);
    },
    exchange() {
      menuItem('Projekt als Datei exportieren …', {}, exportProjectFile);
      menuItem('Projekt aus Datei öffnen …', {}, importProjectFile);
      menuSep();
      menuItem('Presets exportieren …', {}, () => $('#libExport').click());
      menuItem('Presets hinzufügen …', {}, () => $('#libImport').click());
    },
    strips() {
      menuItem('Streifen einrichten', { check: setupSec() === 'strips' }, () => openSetup('strips'));
      // Abkürzung: direkt zu einem Streifen springen und seine Einstellungen öffnen
      if (state.fixtures.length) {
        menuSep();
        for (const fx of state.fixtures) {
          const it = menuItem(fx.name, { check: setupSec() === 'strips' && fx.id === selectedId }, () => { select(fx.id); openSetup('strips'); });
          it.classList.add('sub');
          it.querySelector('kbd').textContent = `${fx.pixels ?? ''} px`;
        }
      }
    },
    output() {
      menuItem('Art-Net & Decoder', { check: setupSec() === 'output' }, () => openSetup('output'));
      menuItem('Helligkeit begrenzen …', { check: state.output.limit < 1 }, () => openSetupGroup('output', 'out-limit'));
      menuItem('Handy-Fernbedienung', { check: setupSec() === 'remote' }, () => openSetup('remote'));
      menuSep();
      menuItem('Blackout', { check: !!state.blackout }, () => $('#blackout').click());
    },
    midi() {
      menuItem('Steuerung einrichten', { check: setupSec() === 'midi' }, () => openSetup('midi'));
      menuSep();
      menuItem('MIDI lernen', { check: midi.learn === 'midi' }, () => setLearn(midi.learn === 'midi' ? false : 'midi'));
      menuItem('Tasten lernen', { check: midi.learn === 'key' }, () => setLearn(midi.learn === 'key' ? false : 'key'));
    },
    window() { renderCtxMenu(); },
    help() {
      menuItem('Handbuch', { key: 'F1' }, () => openHandbook());
      menuItem('Erste Schritte', {}, () => openHandbook('start'));
      menuItem('Probleme lösen', {}, () => openHandbook('probleme'));
      menuItem('Tastenkürzel …', {}, shortcutsDialog);
      menuSep();
      menuItem('Über Twilight', {}, aboutDialog);
    },
  };
  // Handbuch in eigenem Fenster (wird wiederverwendet, wenn es schon offen ist)
  function openHandbook(sec) {
    const w = window.open('handbuch.html' + (sec ? '#' + sec : ''), 'twilight-handbuch', 'width=1060,height=800');
    if (w) w.focus();
  }
  window.addEventListener('keydown', (e) => { if (e.key === 'F1') { e.preventDefault(); openHandbook(); } });
  function shortcutsDialog() {
    const rows = [['T', 'Tap (Tempo tippen)'], ['1', 'Start – Schlag 1 setzen'], ['F', 'Vorschau einpassen'],
      ['+ / −', 'Vorschau zoomen'], ['Leertaste + Ziehen', 'Ansicht verschieben'], ['⌘Z / ⇧⌘Z', 'Rückgängig / Wiederholen'],
      ['⌘S / ⇧⌘S', 'Speichern / Speichern unter'], ['⌘O', 'Projekt öffnen'], ['Entf', 'Streifen löschen (beim Einrichten)'], ['Esc', 'Menü, Dialog, Lern-Modus schließen'], ['⌘F', 'Clips durchsuchen'], ['F1', 'Handbuch']];
    const own = state.midi.mappings.filter((m) => isKeyMsg(m.msg));
    const ownRows = own.map((m) => [msgLabel(m.msg), esc(targetLabel(m.target))]);
    dialog('Tastenkürzel', `<table class="keys">${rows.map(([k, t]) => `<tr><td><kbd>${k}</kbd></td><td>${t}</td></tr>`).join('')}</table>`
      + `<p class="note" style="margin:12px 0 6px">${own.length ? 'Eigene Tastenkürzel (gehen vor):' : 'Eigene Tastenkürzel: Menü Steuerung → „Tasten lernen“, Element anklicken, Taste drücken.'}</p>`
      + (own.length ? `<table class="keys">${ownRows.map(([k, t]) => `<tr><td><kbd>${esc(k)}</kbd></td><td>${t}</td></tr>`).join('')}</table>` : ''),
      [{ label: 'OK', primary: true }]);
  }
  function aboutDialog() {
    const ver = $('.brand .ver').textContent;
    dialog('Über Twilight', `<div class="about"><span class="logo"></span><div><b>Twilight</b> ${esc(ver)}<br><span>Lichtsteuerung für Pixel-LED-Streifen über Art-Net.</span></div></div>`,
      [{ label: 'Handbuch', action: () => openHandbook() }, { label: 'OK', primary: true }]);
  }
  const setupSec = () => setupOpen && (layoutPrefs.setupSec || 'strips');
  const stripEdit = () => setupOpen && (layoutPrefs.setupSec || 'strips') === 'strips'; // Streifen-Fenster offen
  // welches Menü gehört zur offenen Einstellung (wird unterstrichen)
  const SETUP_MENU = { strips: 'strips', output: 'output', remote: 'output', midi: 'midi', project: 'window' };
  function openMenu(name, anchor) {
    closeCtx();
    ctxOpenTab = null;
    ctxMenu.innerHTML = '';
    MENUS[name]();
    curMenu = name;
    for (const b of document.querySelectorAll('#menubar button')) b.classList.toggle('open', b.dataset.menu === name);
    const r = anchor.getBoundingClientRect();
    ctxMenu.classList.remove('hidden');
    ctxMenu.style.left = Math.min(r.left, innerWidth - ctxMenu.offsetWidth - 8) + 'px';
    ctxMenu.style.top = r.bottom + 2 + 'px';
  }
  for (const b of document.querySelectorAll('#menubar button')) {
    b.onclick = (e) => {
      e.stopPropagation();
      // zweiter Klick auf dasselbe Menü schließt es nur
      if (justClosed === b.dataset.menu) { justClosed = null; return; }
      justClosed = null;
      openMenu(b.dataset.menu, b);
    };
    b.addEventListener('mouseenter', () => { if (curMenu && curMenu !== b.dataset.menu) openMenu(b.dataset.menu, b); });
  }
  $('#projBtn').onclick = (e) => {
    e.stopPropagation();
    if (justClosed === 'project') { justClosed = null; return; }
    openMenu('project', $('#projBtn'));
  };
  // merken, welches Menü offen war – bevor der Klick-daneben-Schließer (document, capture) es zumacht
  window.addEventListener('pointerdown', (e) => { justClosed = e.target.closest && e.target.closest('#menubar button, #projBtn') ? curMenu : null; }, true);
  // Einrichten öffnen und direkt zu einer Gruppe springen (aufgeklappt)
  function openSetupGroup(sec, key) {
    openSetup(sec);
    const g = document.querySelector(`.group[data-collapse="${key}"]`);
    if (!g) return;
    if (collapsed.has(key)) { collapsed.delete(key); g.classList.remove('collapsed'); try { localStorage.setItem(COLLAPSE_KEY, JSON.stringify([...collapsed])); } catch {} }
    g.scrollIntoView({ block: 'start', behavior: 'smooth' });
    g.classList.add('flash-hl'); setTimeout(() => g.classList.remove('flash-hl'), 1200);
  }
  // Sicherungen als kleiner Dialog
  function backupDialog() {
    const box = document.createElement('div');
    box.innerHTML = `<p class="note" style="margin:0 0 8px">Twilight sichert automatisch beim Start, beim Beenden und alle 10 Minuten (die letzten 40, Ordner <code>sicherungen</code>).</p>
      <select style="width:100%"></select>`;
    const sel = box.querySelector('select');
    sel.innerHTML = backups.length ? backups.map((b) => `<option value="${esc(b.name)}">${backupLabel(b.name)}</option>`).join('') : '<option value="">(noch keine)</option>';
    dialog('Sicherungen', box, [
      { label: 'Jetzt sichern', action: () => { if (wsSend({ type: 'backupNow' })) toast('Gesichert'); } },
      { label: 'Abbrechen' },
      { label: 'Wiederherstellen', primary: true, action: () => {
        const name = sel.value;
        if (!name) return false;
        dialog('Sicherung laden?', `<p style="margin:0">Sicherung vom ${esc(backupLabel(name))} laden?<br>Der jetzige Stand wird vorher gesichert und lässt sich mit ⌘Z zurückholen.</p>`, [
          { label: 'Abbrechen' },
          { label: 'Laden', primary: true, action: () => { wsSend({ type: 'restoreBackup', name }); } },
        ]);
      } },
    ]);
  }
  $('#projNewBtn').onclick = newProject;
  $('#projOpenBtn').onclick = openProjectDialog;
  $('#projSaveAsBtn').onclick = () => saveProjectAs();
  $('#projExportBtn').onclick = exportProjectFile;
  $('#projImportBtn').onclick = importProjectFile;
  window.addEventListener('keydown', (e) => {
    if (!(e.metaKey || e.ctrlKey) || e.altKey) return;
    const k = e.key.toLowerCase();
    if (k === 's') { e.preventDefault(); if (e.shiftKey) saveProjectAs(); else saveProject(); }
    else if (k === 'o') { e.preventDefault(); openProjectDialog(); }
  });

  function replaceState(s) {
    state = E.normalizeState(s);
    map = E.buildMap(state);
    selectedId = state.fixtures[0] ? state.fixtures[0].id : null;
    activePreset = -1;
    renderAll(); sync();
    fitView();
  }

  // ---------- Ansicht-Popover (Raster + Fläche) ----------
  function renderViewPop() {
    const v = state.view;
    $('#gridOn').checked = v.grid;
    $('#gridMajor').checked = v.gridMajor;
    $('#labelsOn').checked = v.labels;
    $('#bgOn').checked = v.bg;
    for (const b of document.querySelectorAll('#spaceSeg button')) b.classList.toggle('active', b.dataset.space === state.stage.space);
    for (const [id, val, fmt] of [['#gridOpacity', v.gridOpacity, (x) => Math.round(x * 100) + ' %'], ['#gridWidth', v.gridWidth, (x) => String(x).replace('.', ',') + ' px'], ['#bgOpacity', v.bgOpacity, (x) => Math.round(x * 100) + ' %']]) {
      const input = $(id);
      input.value = val; fillBar(input);
      input.nextElementSibling.textContent = fmt(Number(val));
    }
    $('#gridColor').style.background = v.gridColor;
    $('#stageGrid').value = state.stage.grid;
    $('#stageW').value = state.stage.w;
    $('#stageH').value = state.stage.h;
  }
  $('#viewBtn').onclick = () => {
    if (!viewPop.classList.contains('hidden')) { viewPop.classList.add('hidden'); return; }
    renderViewPop();
    placePopover(viewPop, $('#viewBtn'));
  };
  $('#gridOn').addEventListener('change', (e) => { state.view.grid = e.target.checked; sync(); });
  $('#gridMajor').addEventListener('change', (e) => { state.view.gridMajor = e.target.checked; sync(); });
  $('#labelsOn').addEventListener('change', (e) => { state.view.labels = e.target.checked; sync(); });
  $('#gridOpacity').addEventListener('input', (e) => { state.view.gridOpacity = Number(e.target.value); renderViewPop(); sync(); });
  $('#gridWidth').addEventListener('input', (e) => { state.view.gridWidth = Number(e.target.value); renderViewPop(); sync(); });
  $('#gridColor').onclick = () => openColorPicker($('#gridColor'), state.view.gridColor, (hex) => {
    state.view.gridColor = hex; $('#gridColor').style.background = hex; sync();
  });
  for (const [id, k, min] of [['#stageW', 'w', 1], ['#stageH', 'h', 1], ['#stageGrid', 'grid', 0.1]]) {
    $(id).addEventListener('change', (e) => {
      const v = Number(e.target.value);
      if (Number.isFinite(v) && v >= min) state.stage[k] = v;
      renderViewPop(); fixturesChanged();
    });
  }

  $('#bgOn').addEventListener('change', (e) => { state.view.bg = e.target.checked; sync(); });
  $('#bgOpacity').addEventListener('input', (e) => { state.view.bgOpacity = Number(e.target.value); renderViewPop(); sync(); });
  for (const b of document.querySelectorAll('#spaceSeg button')) {
    b.onclick = () => { state.stage.space = b.dataset.space; renderViewPop(); fixturesChanged(); };
  }

  // ---------- Zeichenfläche: Ansicht (Verschieben + Zoom) ----------
  const canvas = $('#canvas'), ctx = canvas.getContext('2d');
  const view = { scale: 1, ox: 0, oy: 0, w: 0, h: 0, fitScale: 1, ready: false };
  let lastColors = null;

  function contentBounds() {
    let minX = 0, minY = 0, maxX = state.stage.w, maxY = state.stage.h;
    for (const f of state.fixtures) {
      for (const [x, y] of f.points) {
        minX = Math.min(minX, x); maxX = Math.max(maxX, x);
        minY = Math.min(minY, y); maxY = Math.max(maxY, y);
      }
    }
    return { minX, minY, maxX, maxY };
  }

  function fitView() {
    const b = contentBounds(), padX = 50, padTop = 40, padBottom = 50;
    const bw = Math.max(1, b.maxX - b.minX), bh = Math.max(1, b.maxY - b.minY);
    view.scale = Math.max(0.01, Math.min((view.w - 2 * padX) / bw, (view.h - padTop - padBottom) / bh));
    view.fitScale = view.scale;
    view.ox = view.w / 2 - ((b.minX + b.maxX) / 2) * view.scale;
    view.oy = padTop + (view.h - padTop - padBottom) / 2 - ((b.minY + b.maxY) / 2) * view.scale;
    updateZoomLabel();
  }

  function resizeCanvas() {
    const r = canvas.parentElement.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    canvas.width = Math.round(r.width * dpr);
    canvas.height = Math.round(r.height * dpr);
    view.ox += (r.width - view.w) / 2;
    view.oy += (r.height - view.h) / 2;
    view.w = r.width; view.h = r.height;
    if (!view.ready && r.width > 0) { view.ready = true; fitView(); }
    if (lastColors) draw(lastColors); // sofort neu zeichnen, sonst blitzt die leere Fläche kurz auf
  }
  new ResizeObserver(resizeCanvas).observe(canvas.parentElement);

  function zoomAt(px, py, factor) {
    const [wx, wy] = toWorld(px, py);
    view.scale = Math.min(view.fitScale * 40, Math.max(view.fitScale / 20, view.scale * factor));
    view.ox = px - wx * view.scale;
    view.oy = py - wy * view.scale;
    updateZoomLabel();
  }

  function updateZoomLabel() { $('#zoomVal').textContent = Math.round((view.scale / view.fitScale) * 100) + '%'; }

  $('#zoomIn').onclick = () => zoomAt(view.w / 2, view.h / 2, 1.25);
  $('#zoomOut').onclick = () => zoomAt(view.w / 2, view.h / 2, 0.8);
  $('#zoomFit').onclick = fitView;

  const sx = (x) => view.ox + x * view.scale;
  const sy = (y) => view.oy + y * view.scale;
  const toWorld = (px, py) => [(px - view.ox) / view.scale, (py - view.oy) / view.scale];

  // ---------- Zeichnen ----------
  function rgba(hex, a) { const [r, g, b] = hexToRgb(hex); return `rgba(${r},${g},${b},${a})`; }

  function drawGrid() {
    const v = state.view;
    if (!v.grid || v.gridOpacity <= 0) return;
    const g = state.stage.grid;
    const [x0, y0] = toWorld(0, 0), [x1, y1] = toWorld(view.w, view.h);
    const lw = v.gridWidth, off = Math.round(lw) % 2 === 1 ? 0.5 : 0;
    const lines = (step, alpha, skipEvery) => {
      if (step * view.scale < 6 + lw * 2) return false;
      ctx.strokeStyle = rgba(v.gridColor, alpha);
      ctx.lineWidth = lw;
      ctx.beginPath();
      for (let i = Math.ceil(x0 / step); i * step <= x1; i++) {
        if (skipEvery && i % skipEvery === 0) continue;
        const X = Math.round(sx(i * step)) + off; ctx.moveTo(X, 0); ctx.lineTo(X, view.h);
      }
      for (let i = Math.ceil(y0 / step); i * step <= y1; i++) {
        if (skipEvery && i % skipEvery === 0) continue;
        const Y = Math.round(sy(i * step)) + off; ctx.moveTo(0, Y); ctx.lineTo(view.w, Y);
      }
      ctx.stroke();
      return true;
    };
    if (v.gridMajor) {
      lines(g, v.gridOpacity * 0.12, 10);
      lines(g * 10, v.gridOpacity * 0.28);
    } else {
      if (!lines(g, v.gridOpacity * 0.16)) lines(g * 10, v.gridOpacity * 0.16);
    }
  }

  // ---------- Effekt im Hintergrund ----------
  // Zeigt den laufenden Effekt über den ganzen Effektbereich, damit man sieht, wo was passiert
  const bgCanvas = document.createElement('canvas'), bgCtx = bgCanvas.getContext('2d');
  let bgImg = null, bgReady = false;
  const bgTmp = [0, 0, 0], bgP = { x: 0, y: 0, i: 0, n: 1, f: -1, gid: 0 }; // f = -1: gehört zu keinem Streifen

  // Effekte, die entlang der Streifen laufen, haben kein Bild auf der Fläche: dann leuchtet die Vorschau
  // nur um die echten Pixel herum (so wie es an den LEDs aussieht)
  function stripLook() {
    const isStrip = (k) => E.EFFECTS[k] && E.EFFECTS[k].strip;
    const stack = (state.stacks && state.stacks[state.effect]) || [];
    return isStrip(state.effect) || stack.some((L) => L.on !== false && isStrip(L.effect));
  }
  // für jede Zelle der Vorschau: nächstes Pixel und wie stark es dort leuchtet (wird nur neu berechnet, wenn sich die Streifen ändern)
  let glowCache = null;
  function glowMap(cols, rows, sp) {
    if (glowCache && glowCache.map === map && glowCache.cols === cols && glowCache.rows === rows) return glowCache;
    const n = cols * rows, idx = new Int32Array(n).fill(-1), w = new Float32Array(n);
    const pitch = state.fixtures.length ? state.fixtures.reduce((a, f) => a + f.pitch, 0) / state.fixtures.length : 3;
    const R = Math.max(pitch * 2.5, sp.w / cols * 2.5);
    // Pixel in ein grobes Raster einsortieren, damit die Suche schnell bleibt
    const cell = R, grid = new Map();
    map.pixels.forEach((p, k) => {
      const key = Math.floor(p.x / cell) + ',' + Math.floor(p.y / cell);
      if (!grid.has(key)) grid.set(key, []);
      grid.get(key).push(k);
    });
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const x = sp.minX + ((c + 0.5) / cols) * sp.w, y = sp.minY + ((r + 0.5) / rows) * sp.h;
        const gx = Math.floor(x / cell), gy = Math.floor(y / cell);
        let best = -1, bd = R;
        for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) {
          const list = grid.get((gx + dx) + ',' + (gy + dy));
          if (!list) continue;
          for (const k of list) { const p = map.pixels[k], dd = Math.hypot(p.x - x, p.y - y); if (dd < bd) { bd = dd; best = k; } }
        }
        idx[r * cols + c] = best;
        w[r * cols + c] = best < 0 ? 0 : Math.pow(1 - bd / R, 2);
      }
    }
    glowCache = { map, cols, rows, idx, w };
    return glowCache;
  }

  function renderBackground(colors) {
    bgReady = false;
    const sp = map.space;
    if (!state.view.bg || identifyId || !sp || sp.w < 1e-3 || sp.h < 1e-3) return;
    const cols = 120, rows = Math.max(2, Math.min(160, Math.round((cols * sp.h) / sp.w)));
    if (bgCanvas.width !== cols || bgCanvas.height !== rows) {
      bgCanvas.width = cols; bgCanvas.height = rows;
      bgImg = bgCtx.createImageData(cols, rows);
    }
    const d = bgImg.data;
    if (colors && stripLook()) {
      const g = glowMap(cols, rows, sp);
      for (let j = 0; j < cols * rows; j++) {
        const k = g.idx[j], a = g.w[j];
        d[j * 4] = k < 0 ? 0 : colors[k * 3] * 255 * a; d[j * 4 + 1] = k < 0 ? 0 : colors[k * 3 + 1] * 255 * a; d[j * 4 + 2] = k < 0 ? 0 : colors[k * 3 + 2] * 255 * a; d[j * 4 + 3] = 255;
      }
      bgCtx.putImageData(bgImg, 0, 0);
      bgReady = true;
      return;
    }
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        bgP.x = sp.minX + ((c + 0.5) / cols) * sp.w;
        bgP.y = sp.minY + ((r + 0.5) / rows) * sp.h;
        bgP.i = c; bgP.n = cols; bgP.gid = r * cols + c;
        E.placeInSpace(sp, bgP);
        renderer.sample(bgP, bgTmp);
        const k = (r * cols + c) * 4;
        d[k] = bgTmp[0] * 255; d[k + 1] = bgTmp[1] * 255; d[k + 2] = bgTmp[2] * 255; d[k + 3] = 255;
      }
    }
    bgCtx.putImageData(bgImg, 0, 0);
    bgReady = true;
  }

  function drawBackground() {
    const sp = map.space;
    if (!bgReady || !state.view.bg || identifyId) return;
    const master = E.outLevel(state); // wie an den LEDs: Master × Helligkeits-Limiter (Blackout = 0)
    ctx.save();
    ctx.globalAlpha = state.view.bgOpacity * master;
    ctx.imageSmoothingEnabled = true;
    ctx.drawImage(bgCanvas, sx(sp.minX), sy(sp.minY), sp.w * view.scale, sp.h * view.scale);
    ctx.restore();
  }

  function pixelRadius(f) {
    return Math.max(1.5, Math.min(6, ((E.fixtureLength(f) * view.scale) / f.pixels) * 0.32));
  }

  function polyline(f) {
    ctx.beginPath();
    f.points.forEach(([x, y], k) => (k ? ctx.lineTo(sx(x), sy(y)) : ctx.moveTo(sx(x), sy(y))));
  }

  function segmentPath(f, k) {
    ctx.beginPath();
    ctx.moveTo(sx(f.points[k][0]), sy(f.points[k][1]));
    ctx.lineTo(sx(f.points[k + 1][0]), sy(f.points[k + 1][1]));
  }

  function draw(colors) {
    const dpr = window.devicePixelRatio || 1;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = '#141414';
    ctx.fillRect(0, 0, view.w, view.h);
    drawBackground();
    drawGrid();

    // Fläche
    const W = state.stage.w, H = state.stage.h;
    ctx.fillStyle = 'rgba(255,255,255,0.02)';
    ctx.strokeStyle = 'rgba(255,255,255,0.14)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.roundRect ? ctx.roundRect(sx(0), sy(0), W * view.scale, H * view.scale, 6) : ctx.rect(sx(0), sy(0), W * view.scale, H * view.scale);
    ctx.fill(); ctx.stroke();
    ctx.fillStyle = 'rgba(255,255,255,0.3)';
    ctx.font = '11px -apple-system, BlinkMacSystemFont, sans-serif';
    ctx.textBaseline = 'top';
    ctx.fillText(`${W} × ${H} cm`, sx(0) + 2, sy(H) + 6);

    // Streifen: dünne Linie, ausgewählt in Blau, deaktivierte Abschnitte gestrichelt (Auswahl nur beim Einrichten)
    const sel = stripEdit() ? selected() : null;
    ctx.lineCap = 'round'; ctx.lineJoin = 'round';
    const radii = state.fixtures.map(pixelRadius);
    for (const f of state.fixtures) {
      const isSel = !!sel && inGroup(f);
      f.segs.forEach((sg, k) => {
        if (sg.cable) {
          // Kabel: gestrichelte Verbindung ohne Pixel
          ctx.strokeStyle = isSel ? accentA(0.8) : f.id === hoverId ? 'rgba(255,255,255,0.5)' : 'rgba(255,255,255,0.3)';
          ctx.lineWidth = 1.25;
          ctx.setLineDash([2, 4]);
          segmentPath(f, k); ctx.stroke();
          return;
        }
        ctx.strokeStyle = isSel ? accentA(1) : f.id === hoverId ? 'rgba(255,255,255,0.45)' : 'rgba(255,255,255,0.2)';
        ctx.lineWidth = isSel ? 2 : 1.5;
        ctx.setLineDash(sg.off ? [6, 4] : []);
        segmentPath(f, k); ctx.stroke();
      });
    }
    ctx.setLineDash([]);

    // Pixel wie echte LEDs: aus = dunkelgrau, die Farbe legt sich je nach Helligkeit darüber.
    // So ist ein fast dunkler Pixel fast grau – nie dunkler als ein ausgeschalteter.
    const master = E.outLevel(state); // wie an den LEDs: Master × Helligkeits-Limiter (Blackout = 0)
    for (let k = 0; k < map.pixels.length; k++) {
      const p = map.pixels[k];
      if (p.item) continue; // Plug-in-Geräte werden unten eigens gezeichnet
      const x = sx(p.x), y = sy(p.y), rad = radii[p.f];
      if (x < -20 || y < -20 || x > view.w + 20 || y > view.h + 20) continue;
      const r = colors[k * 3] * master, g = colors[k * 3 + 1] * master, b = colors[k * 3 + 2] * master;
      const lit = Math.min(1, Math.max(r, g, b)), base = p.off ? 28 : 46, rest = base * (1 - lit);
      ctx.fillStyle = lit < 0.004 ? (p.off ? '#1c1c1f' : '#2e2e33')
        : `rgb(${Math.round(rest + r * 255)},${Math.round(rest + g * 255)},${Math.round(rest * 1.1 + b * 255)})`;
      ctx.beginPath(); ctx.arc(x, y, rad, 0, Math.PI * 2); ctx.fill();
    }

    // Beschriftungen, Abschnittsnamen und Universums-Grenzen
    ctx.font = '10.5px -apple-system, BlinkMacSystemFont, sans-serif';
    state.fixtures.forEach((f, fi) => {
      const isSel = f === sel;
      if (!state.view.labels && !isSel) return;
      const [x, y] = f.points[0];
      ctx.textBaseline = 'bottom';
      ctx.fillStyle = isSel ? 'rgba(255,255,255,0.9)' : 'rgba(255,255,255,0.4)';
      const label = f.name;
      ctx.fillText(label, sx(x) - 3, sy(y) - radii[fi] - 9);
      const w = ctx.measureText(label).width;
      ctx.fillStyle = isSel ? 'rgba(236,230,223,0.85)' : 'rgba(236,230,223,0.4)';
      ctx.fillText(uniShort(f), sx(x) - 3 + w + 5, sy(y) - radii[fi] - 9);
      if (isSel && f.segs.length > 1) {
        // Abschnittsnamen mittig neben dem Abschnitt
        ctx.textBaseline = 'middle';
        f.segs.forEach((sg, k) => {
          const a = f.points[k], b = f.points[k + 1];
          const mx = sx((a[0] + b[0]) / 2), my = sy((a[1] + b[1]) / 2);
          const ang = Math.atan2(sy(b[1]) - sy(a[1]), sx(b[0]) - sx(a[0]));
          const nx = Math.sin(ang), ny = -Math.cos(ang), off = radii[fi] + 12;
          const text = sg.cable ? `Kabel ${round1(sg.len)} cm` : E.segName(f, k) + (sg.off ? ' (aus)' : '');
          const tw = ctx.measureText(text).width;
          ctx.fillStyle = sg.off ? 'rgba(255,255,255,0.35)' : 'rgba(255,255,255,0.7)';
          ctx.fillText(text, mx + nx * off - tw / 2, my + ny * off);
        });
      }
      // Markierung, wo ein neues Universum beginnt
      const unis = E.fixtureUniverses(f);
      for (let u = 1; u < unis.length; u++) {
        const p = map.pixels[map.starts[fi] + unis[u].first];
        if (!p) continue;
        const px = sx(p.x), py = sy(p.y);
        ctx.strokeStyle = 'rgba(236,230,223,0.6)'; ctx.lineWidth = 1;
        ctx.beginPath(); ctx.moveTo(px, py - radii[fi] - 6); ctx.lineTo(px, py + radii[fi] + 6); ctx.stroke();
        ctx.fillStyle = 'rgba(236,230,223,0.6)'; ctx.textBaseline = 'top';
        ctx.fillText(`U${unis[u].universe}`, px + 3, py + radii[fi] + 3);
      }
    });

    drawItems(colors, master);
    drawGuides();
    if (sel) drawHandles(sel);
    const findK = idPixel(identifyId);
    if (findK) {
      const fi = state.fixtures.findIndex((f) => f.id === idBase(identifyId));
      const p = fi >= 0 && map.pixels[map.starts[fi] + findK - 1];
      if (p) {
        ctx.strokeStyle = '#fff'; ctx.lineWidth = 1.5;
        ctx.beginPath(); ctx.arc(sx(p.x), sy(p.y), radii[fi] + 4, 0, Math.PI * 2); ctx.stroke();
        badge(sx(p.x), sy(p.y) - radii[fi] - 16, `Pixel ${findK}`);
      }
    }
    if (dragBadge) badge(sx(dragBadge.x), sy(dragBadge.y), dragBadge.text);
    if (state.blackout) {
      ctx.fillStyle = '#e0796b';
      ctx.font = '500 12px -apple-system, BlinkMacSystemFont, sans-serif';
      ctx.textBaseline = 'top';
      ctx.fillText('Blackout', view.w - 80, 20);
    }
  }

  // Plug-in-Geräte (z. B. Spots): runder "Scheinwerfer" in der Effektfarbe, darum ein Ring
  const ITEM_SIZE = 9; // Radius in cm
  const itemRadius = () => Math.max(7, Math.min(26, ITEM_SIZE * view.scale));
  function drawItems(colors, master) {
    if (!map.items || !map.items.length) return;
    const rad = itemRadius(), edit = stripEdit();
    ctx.font = '10.5px -apple-system, BlinkMacSystemFont, sans-serif';
    for (const mi of map.items) {
      const p = map.pixels[mi.gid], k = mi.gid * 3;
      const x = sx(p.x), y = sy(p.y);
      if (x < -40 || y < -40 || x > view.w + 40 || y > view.h + 40) continue;
      const r = colors[k] * master, g = colors[k + 1] * master, b = colors[k + 2] * master;
      const lit = Math.min(1, Math.max(r, g, b)), rest = 46 * (1 - lit);
      const isSel = edit && selItem && selItem.plugin === mi.plugin && selItem.id === mi.id;
      if (lit > 0.02) {
        // weicher Lichtschein
        const glow = ctx.createRadialGradient(x, y, rad * 0.6, x, y, rad * 2.6);
        glow.addColorStop(0, `rgba(${Math.round(r * 255)},${Math.round(g * 255)},${Math.round(b * 255)},${0.35 * lit})`);
        glow.addColorStop(1, 'rgba(0,0,0,0)');
        ctx.fillStyle = glow; ctx.beginPath(); ctx.arc(x, y, rad * 2.6, 0, Math.PI * 2); ctx.fill();
      }
      ctx.fillStyle = lit < 0.004 ? '#2e2e33' : `rgb(${Math.round(rest + r * 255)},${Math.round(rest + g * 255)},${Math.round(rest * 1.1 + b * 255)})`;
      ctx.beginPath(); ctx.arc(x, y, rad, 0, Math.PI * 2); ctx.fill();
      ctx.lineWidth = isSel ? 2 : 1.25;
      ctx.strokeStyle = isSel ? accentA(1) : mi.key === hoverId ? 'rgba(255,255,255,0.6)' : 'rgba(255,255,255,0.28)';
      ctx.beginPath(); ctx.arc(x, y, rad + 2.5, 0, Math.PI * 2); ctx.stroke();
      if (state.view.labels || isSel) {
        const it = itemsOf(mi.plugin).find((i) => i.id === mi.id), pl = pluginDef(mi.plugin);
        if (!it) continue;
        ctx.textBaseline = 'top';
        const label = it.name, w = ctx.measureText(label).width;
        ctx.fillStyle = isSel ? 'rgba(255,255,255,0.9)' : 'rgba(255,255,255,0.4)';
        ctx.fillText(label, x - w / 2, y + rad + 6);
        const info = pl && pl.describe ? pl.describe(it).split(' · ')[0] : '';
        if (info) {
          const w2 = ctx.measureText(info).width;
          ctx.fillStyle = isSel ? 'rgba(236,230,223,0.85)' : 'rgba(236,230,223,0.4)';
          ctx.fillText(info, x - w2 / 2, y + rad + 19);
        }
      }
    }
  }
  function hitItem(px, py) {
    if (!map.items) return null;
    const rad = itemRadius() + 4;
    for (let k = map.items.length - 1; k >= 0; k--) {
      const mi = map.items[k], p = map.pixels[mi.gid];
      if (Math.hypot(px - sx(p.x), py - sy(p.y)) < rad) return { mode: 'item', plugin: mi.plugin, id: mi.id, key: mi.key };
    }
    return null;
  }

  // Griffe: Anfang = grüner Kreis mit Pfeil in Datenrichtung, Ende = roter Ring, Knick = weiße Raute
  function drawHandles(f) {
    const n = f.points.length;
    ctx.save();
    f.points.forEach(([wx, wy], k) => {
      const x = sx(wx), y = sy(wy);
      const active = drag && drag.mode === 'point' && drag.f === f && drag.idx === k;
      const grow = active ? 1.25 : hoverHandle === k ? 1.15 : 1;
      ctx.shadowColor = 'rgba(0,0,0,0.6)'; ctx.shadowBlur = 6; ctx.shadowOffsetY = 1;
      if (k === 0) {
        const r = 6.5 * grow, a = (f.segs[0].a * Math.PI) / 180;
        ctx.fillStyle = '#32d74b';
        ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fill();
        ctx.shadowColor = 'transparent';
        // Pfeil zeigt, in welche Richtung die Daten laufen
        ctx.fillStyle = '#0b2a12';
        ctx.beginPath();
        ctx.moveTo(x + Math.cos(a) * r * 0.55, y + Math.sin(a) * r * 0.55);
        ctx.lineTo(x + Math.cos(a + 2.4) * r * 0.5, y + Math.sin(a + 2.4) * r * 0.5);
        ctx.lineTo(x + Math.cos(a - 2.4) * r * 0.5, y + Math.sin(a - 2.4) * r * 0.5);
        ctx.closePath(); ctx.fill();
      } else if (k === n - 1) {
        const r = 5.5 * grow;
        ctx.fillStyle = '#1a1a1d';
        ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fill();
        ctx.shadowColor = 'transparent';
        ctx.strokeStyle = '#ff453a'; ctx.lineWidth = 2.5;
        ctx.beginPath(); ctx.arc(x, y, r - 1.2, 0, Math.PI * 2); ctx.stroke();
        ctx.fillStyle = '#ff453a';
        ctx.beginPath(); ctx.arc(x, y, 2, 0, Math.PI * 2); ctx.fill();
      } else {
        const r = 5 * grow;
        ctx.fillStyle = '#f2f2f2';
        ctx.beginPath(); ctx.moveTo(x, y - r); ctx.lineTo(x + r, y); ctx.lineTo(x, y + r); ctx.lineTo(x - r, y); ctx.closePath(); ctx.fill();
        ctx.shadowColor = 'transparent';
        ctx.strokeStyle = accentA(1); ctx.lineWidth = 1.5; ctx.stroke();
      }
      if (active) {
        ctx.strokeStyle = accentA(0.5); ctx.lineWidth = 6;
        ctx.beginPath(); ctx.arc(x, y, 14, 0, Math.PI * 2); ctx.stroke();
      }
    });
    ctx.restore();
  }

  // kleines Info-Schild neben dem Griff (z. B. Winkel)
  function badge(x, y, text) {
    ctx.save();
    ctx.font = '600 11px -apple-system, BlinkMacSystemFont, sans-serif';
    const w = ctx.measureText(text).width + 14, h = 20, bx = x + 16, by = y - 30;
    ctx.fillStyle = 'rgba(30,30,34,0.92)';
    ctx.beginPath();
    ctx.roundRect ? ctx.roundRect(bx, by, w, h, 6) : ctx.rect(bx, by, w, h);
    ctx.fill();
    ctx.strokeStyle = 'rgba(255,255,255,0.12)'; ctx.lineWidth = 1; ctx.stroke();
    ctx.fillStyle = '#fff'; ctx.textBaseline = 'middle';
    ctx.fillText(text, bx + 7, by + h / 2 + 0.5);
    ctx.restore();
  }

  // ---------- Maus / Trackpad ----------
  let drag = null, spaceDown = false, hoverId = null, hoverHandle = -1, dragBadge = null;
  // Falls die Leertaste losgelassen wird, während das Fenster nicht aktiv ist
  window.addEventListener('blur', () => { spaceDown = false; });

  function nearestOnSegment(px, py, ax, ay, bx, by) {
    const dx = bx - ax, dy = by - ay, l2 = dx * dx + dy * dy;
    const t = l2 ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / l2)) : 0;
    return { t, d: Math.hypot(px - (ax + t * dx), py - (ay + t * dy)) };
  }

  function hitTest(px, py) {
    const sel = selected();
    if (sel) {
      for (let k = sel.points.length - 1; k >= 0; k--) {
        if (Math.hypot(px - sx(sel.points[k][0]), py - sy(sel.points[k][1])) < 11) return { f: sel, mode: 'point', idx: k };
      }
    }
    const hi = hitItem(px, py);
    if (hi) return hi;
    let best = null;
    for (let i = state.fixtures.length - 1; i >= 0; i--) {
      const f = state.fixtures[i], thr = Math.max(10, pixelRadius(f) * 1.6 + 4);
      for (let k = 1; k < f.points.length; k++) {
        const a = f.points[k - 1], b = f.points[k];
        const r = nearestOnSegment(px, py, sx(a[0]), sy(a[1]), sx(b[0]), sy(b[1]));
        if (r.d < thr && (!best || r.d < best.d)) best = { f, mode: 'body', seg: k, t: r.t, d: r.d };
      }
    }
    return best;
  }

  const localPos = (e) => { const r = canvas.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };

  // ---------- Einrasten ----------
  let guides = []; // Hilfslinien, die beim Ziehen anzeigen, woran gerade eingerastet wird
  const snapOn = (e) => $('#snap').checked && !e.altKey;

  // Raster-Schritt passend zur Ansicht: rastet immer auf Linien, die man gerade sieht
  function gridStep() {
    const g = state.stage.grid;
    return g * view.scale >= 6 + state.view.gridWidth * 2 ? g : g * 10;
  }
  const toGrid = (v) => { const g = gridStep(); return Math.round(v / g) * g; };

  // Fangpunkte: Punkte anderer Streifen sowie Ecken und Mitte der Fläche
  function snapTargets(skip) {
    const pts = [];
    for (const f of state.fixtures) f.points.forEach((p, k) => { if (!skip(f, k)) pts.push(p); });
    const W = state.stage.w, H = state.stage.h;
    pts.push([0, 0], [W, 0], [0, H], [W, H], [W / 2, H / 2], [W / 2, 0], [W / 2, H], [0, H / 2], [W, H / 2]);
    return pts;
  }

  // Fang an einem Punkt (beide Achsen) oder Ausrichtung auf gleiche X- bzw. Y-Position
  function objectSnap(x, y, targets) {
    const thr = 10 / view.scale;
    let pt = null, ax = null, ay = null;
    for (const t of targets) {
      const d = Math.hypot(t[0] - x, t[1] - y);
      if (d < thr && (!pt || d < pt.d)) pt = { d, t };
      const ddx = Math.abs(t[0] - x), ddy = Math.abs(t[1] - y);
      if (ddx < thr * 0.6 && (!ax || ddx < ax.d)) ax = { d: ddx, t };
      if (ddy < thr * 0.6 && (!ay || ddy < ay.d)) ay = { d: ddy, t };
    }
    if (pt) return { point: pt.t, cx: pt.t[0] - x, cy: pt.t[1] - y };
    return { cx: ax ? ax.t[0] - x : null, cy: ay ? ay.t[1] - y : null, tx: ax && ax.t, ty: ay && ay.t };
  }

  // Verschiebt eine Gruppe von Punkten so, dass einer davon einrastet. Gibt die Korrektur zurück.
  function snapGroup(pts, targets) {
    let ring = null, bx = null, by = null;
    for (const [x, y] of pts) {
      const r = objectSnap(x, y, targets);
      if (r.point) {
        const d = Math.hypot(r.cx, r.cy);
        if (!ring || d < ring.d) ring = { d, cx: r.cx, cy: r.cy, at: r.point };
        continue;
      }
      if (r.cx !== null && (!bx || Math.abs(r.cx) < Math.abs(bx.c))) bx = { c: r.cx, t: r.tx, p: [x, y] };
      if (r.cy !== null && (!by || Math.abs(r.cy) < Math.abs(by.c))) by = { c: r.cy, t: r.ty, p: [x, y] };
    }
    guides = [];
    if (ring) { guides.push({ type: 'ring', x: ring.at[0], y: ring.at[1] }); return [ring.cx, ring.cy]; }
    const cx = bx ? bx.c : toGrid(pts[0][0]) - pts[0][0];
    const cy = by ? by.c : toGrid(pts[0][1]) - pts[0][1];
    if (bx) guides.push({ type: 'v', x: bx.t[0], y1: bx.t[1], y2: bx.p[1] + cy });
    if (by) guides.push({ type: 'h', y: by.t[1], x1: by.t[0], x2: by.p[0] + cx });
    return [cx, cy];
  }

  // Winkel: ⇧ = 45°-Schritte, Einrasten = magnetisch bei 15°-Schritten, ⌥ = frei
  function snapAngle(deg, e) {
    if (e.shiftKey) return { deg: Math.round(deg / 45) * 45, snapped: true };
    if (snapOn(e)) {
      const s = Math.round(deg / 15) * 15;
      if (Math.abs(deg - s) < 5.5) return { deg: s, snapped: true };
      return { deg: Math.round(deg), snapped: false };
    }
    return { deg: Math.round(deg * 10) / 10, snapped: false };
  }

  function drawGuides() {
    if (!guides.length) return;
    ctx.save();
    ctx.strokeStyle = accentA(1); ctx.lineWidth = 1;
    ctx.setLineDash([4, 4]);
    for (const g of guides) {
      ctx.beginPath();
      if (g.type === 'v') { ctx.moveTo(sx(g.x), sy(Math.min(g.y1, g.y2)) - 30); ctx.lineTo(sx(g.x), sy(Math.max(g.y1, g.y2)) + 30); }
      else if (g.type === 'h') { ctx.moveTo(sx(Math.min(g.x1, g.x2)) - 30, sy(g.y)); ctx.lineTo(sx(Math.max(g.x1, g.x2)) + 30, sy(g.y)); }
      else if (g.type === 'line') { ctx.moveTo(sx(g.a[0]), sy(g.a[1])); ctx.lineTo(sx(g.b[0]), sy(g.b[1])); }
      else if (g.type === 'ray') {
        // Hilfslinie durch den Drehpunkt, verlängert über den Griff hinaus
        const ax = sx(g.a[0]), ay = sy(g.a[1]), bx = sx(g.b[0]), by = sy(g.b[1]);
        const L = Math.hypot(bx - ax, by - ay) || 1, ux = (bx - ax) / L, uy = (by - ay) / L;
        ctx.strokeStyle = g.hot ? accentA(1) : 'rgba(255,255,255,0.35)';
        ctx.moveTo(ax - ux * 40, ay - uy * 40); ctx.lineTo(bx + ux * 60, by + uy * 60);
        ctx.stroke(); ctx.beginPath();
        ctx.arc(ax, ay, 3, 0, Math.PI * 2);
      }
      ctx.stroke();
    }
    ctx.setLineDash([]);
    for (const g of guides) {
      if (g.type !== 'ring') continue;
      ctx.lineWidth = 2;
      ctx.beginPath(); ctx.arc(sx(g.x), sy(g.y), 11, 0, Math.PI * 2); ctx.stroke();
    }
    ctx.restore();
  }

  canvas.addEventListener('pointerdown', (e) => {
    if (e.button === 2) return;
    const [px, py] = localPos(e);
    canvas.setPointerCapture(e.pointerId);
    const hit = e.button === 1 || spaceDown || !stripEdit() ? null : hitTest(px, py);
    if (!hit) {
      // Leere Fläche: Ansicht verschieben (ein Klick ohne Bewegung hebt die Auswahl auf)
      drag = { mode: 'pan', px, py, ox: view.ox, oy: view.oy, moved: false };
      canvas.style.cursor = 'grabbing';
      return;
    }
    if (hit.mode === 'item') {
      // Plug-in-Gerät: auswählen und frei verschieben
      const it = itemsOf(hit.plugin).find((i) => i.id === hit.id);
      if (!it) return;
      if (!selItem || selItem.id !== hit.id) selectItem(hit.plugin, hit.id);
      drag = { mode: 'item', it, start: toWorld(px, py), orig: [it.x, it.y], moved: false };
      canvas.style.cursor = 'grabbing';
      return;
    }
    // ⇧ + Klick: Streifen zur Auswahl dazunehmen (oder wieder herausnehmen, wenn nicht gezogen wird)
    let onUp = null;
    if (e.shiftKey && hit.mode === 'body') {
      if (inGroup(hit.f)) onUp = () => toggleGroup(hit.f.id);
      else toggleGroup(hit.f.id);
    } else if (!inGroup(hit.f)) select(hit.f.id);
    else if (hit.f.id !== selectedId || groupIds.size) onUp = () => select(hit.f.id); // Klick ohne Ziehen: nur noch dieser
    const group = hit.mode === 'body' ? groupList() : [hit.f];
    drag = {
      ...hit, start: toWorld(px, py), moved: false, onUp,
      group: group.map((g) => ({ f: g, start: g.start.slice(), pts: g.points.map((p) => p.slice()) })),
      orig: hit.f.points.map((p) => p.slice()), origStart: hit.f.start.slice(), origSegs: hit.f.segs.map((sg) => ({ ...sg })),
    };
    canvas.style.cursor = hit.mode === 'body' ? 'grabbing' : 'move';
  });

  canvas.addEventListener('pointermove', (e) => {
    const [px, py] = localPos(e);
    if (!drag) {
      const hit = spaceDown || !stripEdit() ? null : hitTest(px, py); // im Live-Modus lassen sich Streifen nicht verschieben
      hoverId = hit ? (hit.f ? hit.f.id : hit.key) : null;
      hoverHandle = hit && hit.mode === 'point' ? hit.idx : -1;
      canvas.style.cursor = spaceDown ? 'grab' : hit ? (hit.mode === 'body' || hit.mode === 'item' ? 'grab' : 'move') : 'default';
      return;
    }
    if (drag.mode === 'pan') {
      if (Math.hypot(px - drag.px, py - drag.py) > 3) drag.moved = true;
      view.ox = drag.ox + (px - drag.px);
      view.oy = drag.oy + (py - drag.py);
      return;
    }
    const [wx, wy] = toWorld(px, py);
    const dx = wx - drag.start[0], dy = wy - drag.start[1];
    // Erst ab ein paar Pixeln Bewegung ziehen, damit ein einfacher Klick nichts verrückt
    if (!drag.moved && Math.hypot(dx, dy) * view.scale < 3) return;
    drag.moved = true;
    if (drag.mode === 'item') {
      let x = drag.orig[0] + dx, y = drag.orig[1] + dy;
      if (snapOn(e)) { const [cx, cy] = snapGroup([[x, y]], snapTargets(() => false)); x += cx; y += cy; }
      else guides = [];
      drag.it.x = round1(x); drag.it.y = round1(y);
      dragBadge = { x: drag.it.x, y: drag.it.y - ITEM_SIZE * 2.2, text: `${round1(drag.it.x)} / ${round1(drag.it.y)} cm` };
      fixturesChanged();
      refreshItemFields();
      return;
    }
    const f = drag.f, o = drag.orig;
    if (drag.mode === 'point') {
      // Ein Punkt dreht nur seinen Abschnitt – die Länge bleibt gleich (Pixelabstand ist fest)
      const i = drag.idx, segs = drag.origSegs.map((sg) => ({ ...sg }));
      const k = i === 0 ? 0 : i - 1;
      const pivot = i === 0 ? o[1] : o[i - 1];
      if (i > 0 && segs[k].cable) {
        // Ende eines Kabels: frei verschiebbar, das Kabel wird länger oder kürzer
        let x = o[i][0] + dx, y = o[i][1] + dy;
        if (snapOn(e)) { const [cx, cy] = snapGroup([[x, y]], snapTargets((g, kk) => g === f && kk >= i)); x += cx; y += cy; }
        else guides = [];
        segs[k].len = Math.round(Math.hypot(x - pivot[0], y - pivot[1]) * 10) / 10;
        segs[k].a = E.normAngle((Math.atan2(y - pivot[1], x - pivot[0]) * 180) / Math.PI);
        f.segs = segs;
        E.layout(f);
        dragBadge = { x: f.points[i][0], y: f.points[i][1], text: `Kabel ${round1(segs[k].len)} cm` };
        fixturesChanged();
        refreshPositionFields();
        return;
      }
      const deg = i === 0
        ? (Math.atan2(pivot[1] - wy, pivot[0] - wx) * 180) / Math.PI
        : (Math.atan2(wy - pivot[1], wx - pivot[0]) * 180) / Math.PI;
      const snapped = snapAngle(deg, e);
      segs[k].a = E.normAngle(snapped.deg);
      f.segs = segs;
      if (i === 0) {
        const L = segs[0].n * f.pitch, r = (segs[0].a * Math.PI) / 180;
        f.start = [pivot[0] - Math.cos(r) * L, pivot[1] - Math.sin(r) * L];
      }
      E.layout(f);
      guides = [{ type: 'ray', a: pivot, b: f.points[i], hot: snapped.snapped }];
      dragBadge = { x: f.points[i][0], y: f.points[i][1], text: `${Math.round(E.normAngle(snapped.deg))}°` };
    } else {
      // alle ausgewählten Streifen wandern gleich weit mit
      const moved = drag.group.flatMap((g) => g.pts.map(([x, y]) => [x + dx, y + dy]));
      let cx = 0, cy = 0;
      if (snapOn(e)) [cx, cy] = snapGroup(moved, snapTargets((g) => drag.group.some((x) => x.f === g)));
      else guides = [];
      for (const g of drag.group) {
        g.f.start = [round1(g.start[0] + dx + cx), round1(g.start[1] + dy + cy)];
        E.layout(g.f);
      }
      dragBadge = null;
    }
    fixturesChanged();
    refreshPositionFields();
  });

  const endDrag = () => {
    if (drag && drag.mode === 'pan' && !drag.moved) select(null);
    if (drag && drag.onUp && !drag.moved) drag.onUp();
    drag = null;
    guides = [];
    dragBadge = null;
    canvas.style.cursor = spaceDown ? 'grab' : 'default';
  };
  canvas.addEventListener('pointerup', endDrag);
  canvas.addEventListener('pointercancel', endDrag);
  canvas.addEventListener('pointerleave', () => { hoverId = null; hoverHandle = -1; });

  // Doppelklick: auf Streifen = Knick an der nächsten Pixelgrenze einfügen, auf Knick = Knick entfernen
  canvas.addEventListener('dblclick', (e) => {
    if (!stripEdit()) return;
    const [px, py] = localPos(e);
    const hit = hitTest(px, py);
    if (!hit || hit.mode === 'item') return;
    if (hit.mode === 'point') E.removeKink(hit.f, hit.idx);
    else if (hit.mode === 'body') E.kinkAtSegment(hit.f, hit.seg - 1, hit.t);
    fixturesChanged();
    select(hit.f.id);
  });

  // Trackpad: zwei Finger = verschieben, Pinch = Zoom. Maus: Rad = verschieben, ⌘/Ctrl + Rad = Zoom.
  canvas.addEventListener('wheel', (e) => {
    e.preventDefault();
    const [px, py] = localPos(e);
    let dx = e.deltaX, dy = e.deltaY;
    if (e.deltaMode === 1) { dx *= 16; dy *= 16; }
    if (e.ctrlKey || e.metaKey) zoomAt(px, py, Math.exp(-Math.max(-25, Math.min(25, dy)) * 0.01));
    else if (e.shiftKey && !dx) view.ox -= dy;
    else { view.ox -= dx; view.oy -= dy; }
  }, { passive: false });

  // Safari: Pinch-Gesten
  let gestureStart = 1;
  canvas.addEventListener('gesturestart', (e) => { e.preventDefault(); gestureStart = e.scale; });
  canvas.addEventListener('gesturechange', (e) => {
    e.preventDefault();
    const [px, py] = localPos(e);
    zoomAt(px, py, e.scale / gestureStart);
    gestureStart = e.scale;
  });

  const typing = () => {
    const el = document.activeElement;
    return /^(INPUT|SELECT|TEXTAREA)$/.test(el.tagName) && !['range', 'checkbox'].includes(el.type);
  };

  window.addEventListener('keydown', (e) => {
    if (typing() || e.metaKey || e.ctrlKey) return;
    if (e.key === ' ') { spaceDown = true; canvas.style.cursor = 'grab'; e.preventDefault(); return; }
    if (e.key === 't' || e.key === 'T') { if (!e.repeat) tap(); return; }
    if (e.key === '1') { if (!e.repeat) setDownbeat(); return; }
    if (E.POOLS && (e.key === 'n' || e.key === 'N' || e.key === 'PageDown')) { if (!e.repeat) cueStep(1); return; }
    if (E.POOLS && (e.key === 'b' || e.key === 'B' || e.key === 'PageUp')) { if (!e.repeat) cueStep(-1); return; }
    if (e.key === 'f' || e.key === 'F') { fitView(); return; }
    if (e.key === '+' || e.key === '=') { zoomAt(view.w / 2, view.h / 2, 1.25); return; }
    if (e.key === '-') { zoomAt(view.w / 2, view.h / 2, 0.8); return; }
    const sit = stripEdit() ? selectedItem() : null;
    if (sit) {
      if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); deleteItem(); return; }
      const st = e.shiftKey ? 1 : gridStep();
      const mv = { ArrowLeft: [-st, 0], ArrowRight: [st, 0], ArrowUp: [0, -st], ArrowDown: [0, st] }[e.key];
      if (!mv) return;
      e.preventDefault();
      sit.x = round1(sit.x + mv[0]); sit.y = round1(sit.y + mv[1]);
      fixturesChanged(); refreshItemFields();
      return;
    }
    const f = stripEdit() ? selected() : null; // Streifen per Tastatur nur beim Einrichten verschieben/löschen
    if (!f) return;
    if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); deleteStrip(); return; }
    const step = e.shiftKey ? 1 : gridStep();
    const moves = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] };
    const m = moves[e.key];
    if (!m) return;
    e.preventDefault();
    for (const g of groupList()) { g.start = [round1(g.start[0] + m[0]), round1(g.start[1] + m[1])]; E.layout(g); }
    fixturesChanged();
    refreshPositionFields();
  });
  window.addEventListener('keyup', (e) => {
    if (e.key === ' ') { spaceDown = false; canvas.style.cursor = 'default'; }
  });
  // ⌘F / Strg+F: in die Suche der Clip-Leiste springen
  window.addEventListener('keydown', (e) => {
    if (!(e.metaKey || e.ctrlKey) || e.altKey || e.key.toLowerCase() !== 'f' || searchBox.offsetParent === null) return;
    e.preventDefault();
    searchBox.focus(); searchBox.select();
  });

  // ---------- Werte eintippen (Rechtsklick oder ✎ auf einem Regler) ----------
  // Die Zahl wird im selben Format wie die Anzeige eingegeben (z. B. Prozent bei Master/Deckkraft)
  // Jeder Regler bekommt rechts daneben einen kleinen ✎-Knopf (auch bei neu gezeichneten Reglern)
  function addEditButtons(root) {
    for (const bar of root.querySelectorAll('.vbar:not(.has-edit)')) {
      bar.classList.add('has-edit');
      const btn = document.createElement('button');
      btn.className = 'vbar-edit';
      btn.type = 'button';
      btn.textContent = '✎';
      btn.title = 'Wert eintippen (oder Rechtsklick auf den Regler)';
      btn.addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); editSlider(bar); });
      bar.appendChild(btn);
    }
  }
  addEditButtons(document);
  new MutationObserver(() => addEditButtons(document)).observe(document.body, { childList: true, subtree: true });

  // Regler ziehen: Klick springt an die Stelle, danach bewegt die Maus den Wert relativ.
  // ⇧ gedrückt = Feinjustierung (10× langsamer), ⌥ = ohne Magnet. Gilt für alle Wert-Balken.
  let vdrag = null;
  document.addEventListener('pointerdown', (e) => {
    const r = e.target;
    if (!(r instanceof HTMLInputElement) || r.type !== 'range' || !(r.closest('.vbar') || 'fine' in r.dataset)) return;
    if (e.button !== 0 || e.pointerType === 'touch' || document.body.classList.contains('midi-learn')) return;
    e.preventDefault();
    r.focus({ preventScroll: true });
    const min = Number(r.min), max = Number(r.max), box = r.getBoundingClientRect();
    let v = Number(r.value);
    if (!e.shiftKey) v = min + Math.max(0, Math.min(1, (e.clientX - box.left) / box.width)) * (max - min);
    vdrag = { r, min, max, w: box.width, x: e.clientX, v, id: e.pointerId };
    r.setPointerCapture(e.pointerId);
    r.closest('.vbar')?.classList.add('dragging');
    setRange(r, v);
  }, true);
  document.addEventListener('pointermove', (e) => {
    if (!vdrag || e.pointerId !== vdrag.id) return;
    const d = vdrag, dx = e.clientX - d.x;
    d.x = e.clientX;
    d.v = Math.max(d.min, Math.min(d.max, d.v + (dx / d.w) * (d.max - d.min) * (e.shiftKey ? 0.1 : 1)));
    setRange(d.r, d.v);
  }, true);
  const endVdrag = (e) => {
    if (!vdrag || e.pointerId !== vdrag.id) return;
    vdrag.r.closest('.vbar')?.classList.remove('dragging');
    vdrag.r.dispatchEvent(new Event('change', { bubbles: true }));
    vdrag = null;
  };
  document.addEventListener('pointerup', endVdrag, true);
  document.addEventListener('pointercancel', endVdrag, true);
  function setRange(r, v) {
    const before = r.value;
    r.value = v;
    if (r.value !== before) r.dispatchEvent(new Event('input', { bubbles: true }));
  }

  // Magnet bei 25 / 50 / 75 % für alle Regler von 0 bis 1 (nur beim Ziehen, nicht beim Eintippen; ⌥ oder ⇧ = frei)
  document.addEventListener('input', (e) => {
    const r = e.target;
    if (!(r instanceof HTMLInputElement) || r.type !== 'range' || !r.closest('.vbar') || r.dataset.typed || mods.alt || mods.shift) return;
    if (Number(r.max) !== 1 || r.closest('.vbar')._map) return;
    const v = Number(r.value), s = Math.round(v * 4) / 4;
    if (s > 0 && s < 1 && Math.abs(v - s) <= 0.035 && v !== s) r.value = s;
  }, true);

  document.addEventListener('contextmenu', (e) => {
    const bar = e.target.closest('.vbar');
    if (!bar) return;
    e.preventDefault();
    editSlider(bar);
  });

  function editSlider(bar) {
    const range = bar.querySelector('input[type=range]'), out = bar.querySelector('output');
    if (!range || bar.classList.contains('editing')) return;
    const map = bar._map; // Regler mit Kurve: in echten Einheiten eintippen
    const percent = !map && out && /%$/.test(out.textContent.trim());
    const scale = percent ? 100 : 1;
    const min = map ? map.min : Number(range.min), max = map ? map.max : Number(range.max);
    const field = document.createElement('input');
    field.type = 'number';
    field.className = 'vbar-input';
    field.step = 'any';
    field.value = map ? map.to(range.value) : Math.round(Number(range.value) * scale * 1000) / 1000;
    field.title = `Wert zwischen ${min * scale} und ${max * scale}${percent ? ' %' : map ? ' ' + map.unit : ''} · Enter = übernehmen, Esc = abbrechen`;
    bar.classList.add('editing');
    bar.appendChild(field);
    field.focus(); field.select();
    let done = false;
    const close = (apply) => {
      if (done) return;
      done = true;
      if (apply && field.value !== '' && Number.isFinite(Number(field.value))) {
        const v = Math.max(min, Math.min(max, Number(field.value) / scale));
        range.value = map ? map.from(v) : v;
        range.dataset.typed = '1'; // eingetippt: nicht magnetisch einrasten
        range.dispatchEvent(new Event('input', { bubbles: true }));
        delete range.dataset.typed;
      }
      field.remove();
      bar.classList.remove('editing');
    };
    field.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') close(true);
      else if (e.key === 'Escape') close(false);
      e.stopPropagation();
    });
    field.addEventListener('blur', () => close(true));
  }

  // ---------- MIDI: Lernen, Steuern, Pads leuchten lassen ----------
  // Nachrichten-Schlüssel: "n:<kanal>:<note>" bzw. "c:<kanal>:<cc>" (Kanal 0–15)
  // Ziele: effect:<key>, preset:<id>, pool:<id>, cue:next|prev|stop, clock:start|tap|half|double, blackout, master, param:<key>
  const midi = { access: null, input: null, output: null, learn: false, waiting: null, leds: new Map(), virtual: new Map(), error: '' };

  // Farben der Launchpad-Palette (MK2): hell / dunkel je Art
  const LP = { off: 0, grey: 1, white: 3, red: 5, redDim: 7, orange: 9, orangeDim: 11, yellow: 13, yellowDim: 15, green: 21, greenDim: 23, blue: 45, blueDim: 47, purple: 53, purpleDim: 55 };
  const LP_CSS = { 0: '#1b1b1d', 1: '#5a5a5a', 3: '#ffffff', 5: '#ff3020', 7: '#5c140c', 9: '#ff8a1a', 11: '#5c300a', 13: '#ffe41a', 15: '#5c510a', 21: '#2bff3a', 23: '#0d5c14', 45: '#2f6bff', 47: '#0d225c', 53: '#c83aff', 55: '#46135c' };

  const KEY_NAMES = { Space: 'Leertaste', Enter: '↩', Backspace: '⌫', Delete: 'Entf', ArrowUp: '↑', ArrowDown: '↓', ArrowLeft: '←', ArrowRight: '→', PageUp: 'Bild ↑', PageDown: 'Bild ↓', Home: 'Pos1', End: 'Ende' };
  const isKeyMsg = (msg) => msg.startsWith('k:');
  const msgLabel = (key) => {
    if (isKeyMsg(key)) {
      const parts = key.slice(2).split('+'), k = parts.pop();
      return (parts.includes('Alt') ? '⌥' : '') + (parts.includes('Shift') ? '⇧' : '') + (KEY_NAMES[k] || k);
    }
    const [k, ch, n] = key.split(':');
    return (k === 'n' ? `Note ${n}` : `CC ${n}`) + (Number(ch) ? ` · K${Number(ch) + 1}` : '');
  };
  function targetLabel(t) {
    const [type, ref] = [t.slice(0, t.indexOf(':') < 0 ? t.length : t.indexOf(':')), t.slice(t.indexOf(':') + 1)];
    if (type === 'effect') return `Effekt: ${E.EFFECTS[ref] ? E.EFFECTS[ref].name : ref}`;
    if (type === 'preset') { const p = state.presets.find((x) => x.id === ref); return `Preset: ${p ? p.name : '(gelöscht)'}`; }
    if (type === 'pool') { const p = poolById(ref); return `Effekt-Pool: ${p ? p.name : '(gelöscht)'}`; }
    if (type === 'param') return `Regler: ${(E.PARAMS[ref] || {}).label || ref}`;
    if (type === 'plug') { const [pid, cid] = splitRef(ref), c = pluginClip(pid, cid); return `DMX-Clip: ${c ? c.name : '(gelöscht)'}`; }
    return ({ 'cue:next': 'Effekt-Pool: Weiter', 'cue:prev': 'Effekt-Pool: Zurück', 'cue:stop': 'Effekt-Pool: Stopp', 'clock:start': 'START', 'clock:tap': 'TAP',
      'clock:half': 'BPM ÷2', 'clock:double': 'BPM ×2', blackout: 'Blackout', master: 'Master', xfade: 'Überblenden',
    })[t] || t;
  }
  const mappingFor = (key) => state.midi.mappings.find((m) => m.msg === key);

  // --- Geräte ---
  async function initMidi() {
    if (!navigator.requestMIDIAccess) {
      midi.error = 'Dieser Browser kann kein MIDI (Safari). Bitte Firefox oder Chrome verwenden – das virtuelle Launchpad unten funktioniert trotzdem.';
      renderMidiDevices();
      return;
    }
    try {
      midi.access = await navigator.requestMIDIAccess({ sysex: false });
      midi.access.onstatechange = () => { pickPorts(); renderMidiDevices(); };
      pickPorts();
    } catch (e) {
      midi.error = 'MIDI-Zugriff wurde nicht erlaubt. (Firefox fragt beim ersten Mal nach einer Erlaubnis.)';
    }
    renderMidiDevices();
  }
  function pickPorts(inId, outId) {
    if (!midi.access) return;
    const ins = [...midi.access.inputs.values()], outs = [...midi.access.outputs.values()];
    const lp = (list) => list.find((p) => /launchpad/i.test(p.name));
    const inPort = (inId && ins.find((p) => p.id === inId)) || (midi.input && ins.find((p) => p.id === midi.input.id)) || lp(ins) || ins[0] || null;
    if (midi.input && midi.input !== inPort) midi.input.onmidimessage = null;
    midi.input = inPort;
    if (inPort) inPort.onmidimessage = (ev) => onMidiData(ev.data);
    const outPort = (outId && outs.find((p) => p.id === outId)) || (midi.output && outs.find((p) => p.id === midi.output.id))
      || (inPort && outs.find((p) => p.name === inPort.name)) || lp(outs) || null;
    if (outPort !== midi.output) midi.leds.clear(); // neues Gerät: alle LEDs neu senden
    midi.output = outPort;
  }
  function renderMidiDevices() {
    const fill = (sel, ports, cur, none) => {
      sel.innerHTML = `<option value="">${none}</option>` + ports.map((p) => `<option value="${esc(p.id)}">${esc(p.name)}</option>`).join('');
      sel.value = cur ? cur.id : '';
    };
    const ins = midi.access ? [...midi.access.inputs.values()] : [], outs = midi.access ? [...midi.access.outputs.values()] : [];
    fill($('#midiIn'), ins, midi.input, ins.length ? '– keiner –' : 'kein Gerät gefunden');
    fill($('#midiOut'), outs, midi.output, '– keiner –');
    $('#midiFeedback').checked = state.midi.feedback;
    $('#midiDevState').textContent = midi.input ? midi.input.name : 'nicht verbunden';
    $('#midiNote').textContent = midi.error || (midi.input ? '' : 'Launchpad per USB anschließen – es wird automatisch erkannt.');
  }
  $('#midiIn').onchange = (e) => { pickPorts(e.target.value, null); renderMidiDevices(); };
  $('#midiOut').onchange = (e) => { pickPorts(null, e.target.value); renderMidiDevices(); };
  $('#midiFeedback').onchange = (e) => { state.midi.feedback = e.target.checked; midi.leds.clear(); if (!e.target.checked) clearDeviceLeds(); sync(); };

  // --- Eingehende Nachrichten ---
  function onMidiData(data) {
    const status = data[0] & 0xf0, ch = data[0] & 0x0f;
    let key, value, press;
    if (status === 0x90 || status === 0x80) { key = `n:${ch}:${data[1]}`; press = status === 0x90 && data[2] > 0; value = press ? data[2] / 127 : 0; }
    else if (status === 0xb0) { key = `c:${ch}:${data[1]}`; value = data[2] / 127; press = data[2] > 0; }
    else return;
    handleMidi(key, value, press, status === 0xb0);
  }

  function handleMidi(key, value, press, isCC) {
    if (midi.learn) {
      if (midi.learn === 'midi' && press && midi.waiting) assignMapping(key);
      return;
    }
    const m = mappingFor(key);
    if (m) runMidiTarget(m.target, value, press, isCC);
  }

  let paramRenderTimer = null;
  function runMidiTarget(t, value, press, isCC) {
    const [type, ref] = [t.split(':')[0], t.slice(t.indexOf(':') + 1)];
    // stufenlose Ziele (Regler): CC setzt den Wert, Taste schaltet zwischen Minimum und Maximum
    if (t === 'master') {
      if (isCC) state.master = value; else if (press) state.master = state.master > 0.5 ? 0 : 1; else return;
      renderHeader(); sync(); return;
    }
    if (t === 'xfade') {
      // Drehregler: 0–60 s (Mitte = 10 s), Taste: zwischen aus und 2 s umschalten
      if (isCC) state.xfade = E.xfadeFromPos(value); else if (press) state.xfade = state.xfade > 0 ? 0 : 2; else return;
      renderXfade(); sync(); return;
    }
    if (type === 'param') {
      const pd = E.PARAMS[ref];
      if (!pd || !(ref in E.EFFECTS[state.effect].params || ref === 'speed')) return;
      const min = Number(pd.min), max = Number(pd.max);
      let v;
      if (isCC) v = min + value * (max - min);
      else if (press) v = Number(E.getParam(state, state.effect, ref)) > (min + max) / 2 ? min : max;
      else return;
      setLiveParam(ref, pd.int ? Math.round(v) : v);
      clearTimeout(paramRenderTimer);
      paramRenderTimer = setTimeout(() => { if (!editingIn('#tab-effect')) renderParams(); }, 80);
      return;
    }
    if (type === 'preset') {
      const p = state.presets.find((x) => x.id === ref);
      if (p && p.flash) { if (press) startFlash(p); else endFlash(p); return; }
    }
    if (type === 'plug') {
      // DMX-Clip: Pad/Taste gedrückt halten (oder an/aus)
      const [pid, cid] = splitRef(ref), clip = pluginClip(pid, cid);
      if (clip) pressDmxClip(pid, clip, 'midi:' + t, isCC ? value > 0 : press);
      return;
    }
    if (!press) return; // alle anderen Ziele reagieren auf Drücken
    if (type === 'effect' || type === 'preset' || type === 'pool') {
      const el = document.querySelector(`[data-midi="${CSS.escape(t)}"]`);
      if (el) el.click();
      return;
    }
    if (t === 'cue:next') cueStep(1);
    else if (t === 'cue:prev') cueStep(-1);
    else if (t === 'cue:stop') $('#cueStop').click();
    else if (t === 'clock:start') setDownbeat();
    else if (t === 'clock:tap') tap();
    else if (t === 'clock:half') setBpm(state.clock.bpm / 2);
    else if (t === 'clock:double') setBpm(state.clock.bpm * 2);
    else if (t === 'blackout') $('#blackout').click();

  }

  // Ein Pad/Regler bzw. eine Taste steuert genau ein Ziel. Ein Ziel kann ein MIDI-Pad UND eine Taste haben.
  function assignMapping(msg) {
    const kind = isKeyMsg(msg);
    state.midi.mappings = state.midi.mappings.filter((m) => m.msg !== msg && !(m.target === midi.waiting && isKeyMsg(m.msg) === kind));
    state.midi.mappings.push({ msg, target: midi.waiting });
    midi.waiting = null;
    sync(); renderMidiMap(); markMidiTargets();
  }

  // --- Tastatur: eigene Tastenkürzel (wie in Ableton: Taste lernen, dann löst sie das Ziel aus) ---
  // Nur Tasten ohne ⌘/Strg (die bleiben für Speichern, Rückgängig usw.). Esc und Tab sind nie belegbar.
  function keyCombo(e) {
    if (e.metaKey || e.ctrlKey || ['Shift', 'Alt', 'Meta', 'Control', 'CapsLock', 'Escape', 'Tab', 'Dead', 'Unidentified', 'Process', 'AltGraph', 'F1'].includes(e.key)) return null;
    let k;
    if (/^Digit\d$/.test(e.code) && (e.shiftKey || e.altKey)) k = e.code.slice(5);       // ⇧1 bleibt „1“, nicht „!“
    else if (/^Key[A-Z]$/.test(e.code) && e.altKey) k = e.key.length === 1 && /[a-z]/i.test(e.key) ? e.key.toUpperCase() : e.code.slice(3); // ⌥A nicht als „å“
    else k = e.key === ' ' ? 'Space' : e.key.length === 1 ? e.key.toUpperCase() : e.key;
    return 'k:' + (e.altKey ? 'Alt+' : '') + (e.shiftKey ? 'Shift+' : '') + k;
  }
  const heldKeys = new Map(); // gedrückte Taste (code) → Kürzel, damit beim Loslassen das richtige Ziel endet (Flash)
  const keyBlocked = () => !$('#dlgWrap').classList.contains('hidden') || !ctxMenu.classList.contains('hidden');
  window.addEventListener('keydown', (e) => {
    if (typing() || keyBlocked()) return;
    const msg = keyCombo(e);
    if (!msg) return;
    if (midi.learn === 'key') {
      if (!midi.waiting) return;
      e.preventDefault(); e.stopImmediatePropagation();
      if (!e.repeat) assignMapping(msg);
      return;
    }
    if (midi.learn) return;
    const m = mappingFor(msg);
    if (!m) return; // nicht belegt: die eingebauten Kürzel (T, F, Leertaste …) gelten weiter
    e.preventDefault(); e.stopImmediatePropagation();
    if (e.repeat) return;
    heldKeys.set(e.code, msg);
    runMidiTarget(m.target, 1, true, false);
  }, true);
  window.addEventListener('keyup', (e) => {
    const msg = heldKeys.get(e.code);
    if (!msg) return;
    heldKeys.delete(e.code);
    const m = mappingFor(msg);
    if (m) runMidiTarget(m.target, 0, false, false);
  }, true);
  window.addEventListener('blur', () => {
    for (const msg of heldKeys.values()) { const m = mappingFor(msg); if (m) runMidiTarget(m.target, 0, false, false); }
    heldKeys.clear();
  });

  // --- Lernen ---
  // mode: false = aus, 'midi' = MIDI-Pad/Regler zuordnen, 'key' = Taste der Tastatur zuordnen
  function setLearn(mode) {
    midi.learn = mode || false;
    midi.waiting = null;
    document.body.classList.toggle('midi-learn', !!midi.learn);
    document.body.classList.toggle('key-learn', midi.learn === 'key');
    $('#menubar [data-menu="midi"]').classList.toggle('learn', !!midi.learn); // Menü Steuerung unterstrichen, solange gelernt wird
    $('#midiLearnLink').textContent = midi.learn === 'midi' ? 'MIDI lernen beenden' : 'MIDI lernen';
    $('#keyLearnLink').textContent = midi.learn === 'key' ? 'Tasten lernen beenden' : 'Tasten lernen';
    $('#midiLearnLink').classList.toggle('on', midi.learn === 'midi');
    $('#keyLearnLink').classList.toggle('on', midi.learn === 'key');
    markMidiTargets();
  }
  $('#midiLearnLink').onclick = (e) => { e.stopPropagation(); setLearn(midi.learn === 'midi' ? false : 'midi'); };
  $('#keyLearnLink').onclick = (e) => { e.stopPropagation(); setLearn(midi.learn === 'key' ? false : 'key'); };
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && midi.learn) setLearn(false); });

  // Im Lern-Modus: Klick auf ein Element wählt es aus (statt es auszulösen), Rechtsklick löscht die Zuordnung
  const learnPick = (e) => {
    if (!midi.learn) return;
    const el = e.target.closest('[data-midi]');
    if (!el) return;
    e.preventDefault(); e.stopPropagation();
    if (e.type !== 'click') return;
    midi.waiting = midi.waiting === el.dataset.midi ? null : el.dataset.midi;
    markMidiTargets();
  };
  for (const type of ['pointerdown', 'mousedown', 'click', 'dblclick']) document.addEventListener(type, learnPick, true);
  document.addEventListener('contextmenu', (e) => {
    if (!midi.learn) return;
    const el = e.target.closest('[data-midi]');
    if (!el) return;
    e.preventDefault(); e.stopPropagation();
    // nur die Zuordnung der gerade gelernten Art löschen (MIDI bzw. Taste)
    state.midi.mappings = state.midi.mappings.filter((m) => m.target !== el.dataset.midi || isKeyMsg(m.msg) !== (midi.learn === 'key'));
    sync(); renderMidiMap(); markMidiTargets();
  }, true);

  // Belegte Elemente zeigen ihre Taste, das gerade gewählte pulsiert
  function markMidiTargets() {
    for (const el of document.querySelectorAll('[data-midi]')) {
      const m = state.midi.mappings.find((x) => x.target === el.dataset.midi && isKeyMsg(x.msg) === (midi.learn === 'key'));
      if (m) el.dataset.midiLabel = msgLabel(m.msg); else delete el.dataset.midiLabel;
      el.classList.toggle('midi-waiting', midi.learn && midi.waiting === el.dataset.midi);
    }
  }
  // neu gezeichnete Elemente (Clips, Regler …) bekommen ihre Beschriftung automatisch
  new MutationObserver(() => { if (midi.learn) markMidiTargets(); }).observe(document.body, { childList: true, subtree: true });

  // --- Belegung & gespeicherte Belegungen ---
  function renderMidiMap() {
    const box = $('#midiMapList');
    const list = state.midi.mappings.slice().sort((a, b) => targetLabel(a.target).localeCompare(targetLabel(b.target), 'de'));
    box.innerHTML = list.length ? '' : '<div class="empty">Noch nichts belegt. „MIDI lernen“ oder „Tasten lernen“, dann ein Element anklicken und ein Pad bzw. eine Taste drücken.</div>';
    for (const m of list) {
      const row = document.createElement('div');
      row.className = 'map-row';
      row.innerHTML = '<span class="map-target"></span><code></code><button class="btn x-del" title="Zuordnung löschen">×</button>';
      row.querySelector('.map-target').textContent = targetLabel(m.target);
      row.querySelector('code').textContent = msgLabel(m.msg);
      row.querySelector('button').onclick = () => { state.midi.mappings = state.midi.mappings.filter((x) => x !== m); sync(); renderMidiMap(); markMidiTargets(); };
      box.appendChild(row);
    }
    renderMidiProfiles();
  }

  function renderMidiProfiles() {
    const box = $('#midiProfiles');
    box.innerHTML = state.midi.profiles.length ? '' : '<div class="empty">Speichere deine Belegung, um sie später mit einem Klick wieder zu laden.</div>';
    for (const p of state.midi.profiles) {
      const row = document.createElement('div');
      row.className = 'map-row';
      row.innerHTML = `<span class="map-target"></span><small>${p.mappings.length} Tasten</small><button class="btn mini">Laden</button><button class="btn x-del" title="Löschen">×</button>`;
      row.querySelector('.map-target').textContent = p.name;
      const [load, del] = row.querySelectorAll('button');
      load.onclick = () => {
        if (state.midi.mappings.length && !confirm(`Belegung „${p.name}“ laden? Die aktuelle Belegung wird ersetzt.`)) return;
        state.midi.mappings = JSON.parse(JSON.stringify(p.mappings));
        midi.leds.clear(); sync(); renderMidiMap(); markMidiTargets();
      };
      del.onclick = () => askDanger(`Belegung „${p.name}“ löschen?`, '', 'Löschen', () => { state.midi.profiles = state.midi.profiles.filter((x) => x !== p); sync(); renderMidiProfiles(); });
      box.appendChild(row);
    }
  }
  $('#midiSaveProfile').onclick = (e) => {
    e.stopPropagation();
    const name = prompt('Name für diese Belegung:', `Launchpad ${state.midi.profiles.length + 1}`);
    if (!name) return;
    const existing = state.midi.profiles.find((p) => p.name === name);
    if (existing) existing.mappings = JSON.parse(JSON.stringify(state.midi.mappings));
    else state.midi.profiles.push({ id: E.newId(), name, mappings: JSON.parse(JSON.stringify(state.midi.mappings)) });
    sync(); renderMidiProfiles();
  };
  $('#midiExport').onclick = () => {
    const blob = new Blob([JSON.stringify({ lichtmatrixMidi: 1, mappings: state.midi.mappings }, null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob); a.download = 'twilight-midi.json'; a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  };
  $('#midiImport').onclick = () => $('#midiImportFile').click();
  $('#midiImportFile').addEventListener('change', async (e) => {
    const file = e.target.files[0]; e.target.value = '';
    if (!file) return;
    try {
      const data = JSON.parse(await file.text());
      const mappings = E.normalizeMappings(data.mappings);
      state.midi.profiles.push({ id: E.newId(), name: file.name.replace(/\.json$/i, ''), mappings });
      state.midi.mappings = JSON.parse(JSON.stringify(mappings));
      midi.leds.clear(); sync(); renderMidiMap(); markMidiTargets();
    } catch { alert('Die Datei konnte nicht gelesen werden.'); }
  });

  // --- Pads leuchten lassen ---
  // Je Ziel: Farbe (Palette) und Modus (0 = an, 1 = blinken, 2 = pulsieren)
  function ledFor(t, now) {
    const [type, ref] = [t.split(':')[0], t.slice(t.indexOf(':') + 1)];
    const beat = E.clockBeats(state.clock, now), inBeat = beat - Math.floor(beat);
    if (type === 'effect') {
      return [state.effect === ref && !state.live.presetId ? LP.blue : LP.blueDim, 0];
    }
    if (type === 'preset') {
      const p = state.presets.find((x) => x.id === ref);
      if (p && p.flash) return [flashNow && flashNow.presetId === ref ? LP.white : LP.grey, 0];
      return [state.live.presetId === ref ? LP.green : LP.greenDim, 0];
    }
    if (type === 'pool') return state.live.poolId === ref ? [LP.yellow, 2] : [poolById(ref) ? LP.yellowDim : LP.off, 0];
    if (t === 'cue:next' || t === 'cue:prev') return [state.live.poolId ? LP.white : LP.grey, 0];
    if (t === 'cue:stop') return [state.live.poolId ? LP.red : LP.redDim, 0];
    if (t === 'clock:start') return [inBeat < 0.25 && ((Math.floor(beat) % 4) + 4) % 4 === 0 ? LP.orange : LP.orangeDim, 0];
    if (t === 'clock:tap') return [inBeat < 0.25 ? LP.white : LP.grey, 0];
    if (t === 'clock:half' || t === 'clock:double') return [LP.purpleDim, 0];
    if (t === 'blackout') return state.blackout ? [LP.red, 1] : [LP.redDim, 0];
    if (t === 'master') return [state.master > 0.5 ? LP.white : LP.grey, 0];
    if (t === 'xfade') return [state.xfade > 0 ? LP.white : LP.grey, 0];
    if (type === 'param') return [ref in E.EFFECTS[state.effect].params ? LP.purple : LP.off, 0];
    if (type === 'plug') return [holds.has(ref) ? LP.white : LP.grey, 0];
    return [LP.off, 0];
  }

  function sendLed(key, color, mode) {
    if (!midi.output) return;
    const [k, , n] = key.split(':');
    // Launchpad: Kanal 1 = an, Kanal 2 = blinken, Kanal 3 = pulsieren; obere Reihe sind Controller (CC)
    try { midi.output.send([(k === 'n' ? 0x90 : 0xb0) | mode, Number(n), color]); } catch {}
  }
  function clearDeviceLeds() {
    for (const m of state.midi.mappings) if (!isKeyMsg(m.msg)) sendLed(m.msg, 0, 0);
  }

  let ledAcc = 0;
  function updateLeds(dt, now) {
    ledAcc += dt;
    if (ledAcc < 1 / 30) return;
    ledAcc = 0;
    const want = new Map();
    for (const m of state.midi.mappings) if (!isKeyMsg(m.msg)) want.set(m.msg, ledFor(m.target, now));
    // echtes Gerät: nur Änderungen senden
    if (state.midi.feedback && midi.output) {
      for (const [key, [c, mode]] of want) {
        const prev = midi.leds.get(key);
        if (!prev || prev[0] !== c || prev[1] !== mode) { sendLed(key, c, mode); midi.leds.set(key, [c, mode]); }
      }
      for (const key of [...midi.leds.keys()]) if (!want.has(key)) { sendLed(key, 0, 0); midi.leds.delete(key); }
    }
    drawVirtualPad(want);
  }

  // --- Virtuelles Launchpad MK2 (9 × 9: oben Controller 104–111, rechts Noten x9, Raster 11–88) ---
  const vlp = $('#vlp');
  const vlpKeys = [];
  for (let r = 0; r < 9; r++) {
    for (let c = 0; c < 9; c++) {
      let key = null, round = false;
      if (r === 0) { if (c < 8) { key = `c:0:${104 + c}`; round = true; } }
      else { const row = 9 - r; key = c < 8 ? `n:0:${row * 10 + c + 1}` : `n:0:${row * 10 + 9}`; round = c === 8; }
      const b = document.createElement('button');
      b.className = 'vlp-pad' + (round ? ' round' : '') + (key ? '' : ' empty');
      if (key) {
        b.dataset.key = key;
        b.title = msgLabel(key);
        b.addEventListener('pointerdown', (e) => { e.preventDefault(); handleMidi(key, 1, true, key[0] === 'c'); });
        b.addEventListener('pointerup', () => handleMidi(key, 0, false, key[0] === 'c'));
      }
      vlp.appendChild(b);
      vlpKeys.push(b);
    }
  }
  const vlpLast = new Map();
  function showVirtualPad(on) {
    layoutPrefs.vlp = on; saveLayout();
    $('#vlpFloat').classList.toggle('hidden', !on);
    $('#vlpOn').checked = on;
    vlpLast.clear();
  }
  $('#vlpOn').onchange = (e) => showVirtualPad(e.target.checked);
  $('#vlpClose').onclick = () => showVirtualPad(false);
  function drawVirtualPad(want) {
    if (!layoutPrefs.vlp) return; // nicht eingeblendet (ohne Layout-Abfrage – die kostet bei jedem Bild Zeit)
    for (const b of vlpKeys) {
      if (!b.dataset.key) continue;
      const [c, mode] = want.get(b.dataset.key) || [0, 0];
      const k = c + '/' + mode;
      if (vlpLast.get(b) === k) continue;
      vlpLast.set(b, k);
      b.style.background = LP_CSS[c] || LP_CSS[0];
      b.classList.toggle('lit', c !== 0);
      b.classList.toggle('blink', mode === 1);
      b.classList.toggle('pulse', mode === 2);
      const m = mappingFor(b.dataset.key);
      b.title = msgLabel(b.dataset.key) + (m ? ` → ${targetLabel(m.target)}` : ' (frei)');
    }
  }

  // ---------- Layout: Seitenleiste ziehen/einklappen, Clip-Leiste einklappen ----------
  const LAYOUT_KEY = 'lichtmatrix-layout';
  let layoutPrefs = { sideW: 320, sideCollapsed: false, bottomCollapsed: false, bottomH: 150 };
  try { Object.assign(layoutPrefs, JSON.parse(localStorage.getItem(LAYOUT_KEY)) || {}); } catch {}
  const saveLayout = () => { try { localStorage.setItem(LAYOUT_KEY, JSON.stringify(layoutPrefs)); } catch {} };
  const mainEl = document.querySelector('main');
  function applyLayout() {
    mainEl.style.setProperty('--side-w', layoutPrefs.sideW + 'px');
    document.body.classList.toggle('side-collapsed', layoutPrefs.sideCollapsed);
    mainEl.style.setProperty('--bottom-h', (layoutPrefs.bottomCollapsed ? 34 : layoutPrefs.bottomH || 150) + 'px');
    document.body.classList.toggle('bottom-collapsed', !!layoutPrefs.bottomCollapsed);
    $('#bottomCollapse i').className = 'chev ' + (layoutPrefs.bottomCollapsed ? 'up' : 'down');
  }
  const splitter = $('#splitter');
  splitter.addEventListener('pointerdown', (e) => {
    splitter.setPointerCapture(e.pointerId);
    splitter.classList.add('dragging'); document.body.classList.add('resizing');
    const move = (ev) => {
      const r = mainEl.getBoundingClientRect();
      layoutPrefs.sideW = Math.round(Math.max(260, Math.min(Math.min(720, r.width - 400), r.right - ev.clientX - 8)));
      applyLayout();
    };
    const up = () => {
      splitter.classList.remove('dragging'); document.body.classList.remove('resizing');
      splitter.removeEventListener('pointermove', move); splitter.removeEventListener('pointerup', up);
      saveLayout();
    };
    splitter.addEventListener('pointermove', move);
    splitter.addEventListener('pointerup', up);
  });
  splitter.addEventListener('dblclick', () => { layoutPrefs.sideW = 320; applyLayout(); saveLayout(); });
  $('#sideCollapse').onclick = () => { layoutPrefs.sideCollapsed = true; applyLayout(); saveLayout(); };
  $('#sideOpen').onclick = () => { layoutPrefs.sideCollapsed = false; applyLayout(); saveLayout(); };
  $('#bottomCollapse').onclick = () => { layoutPrefs.bottomCollapsed = !layoutPrefs.bottomCollapsed; applyLayout(); saveLayout(); };
  applyLayout();

  // ---------- Live / Einrichten ----------
  // Live (Standard): nur Clips, Effekt und Effekt-Pools, Streifen lassen sich nicht verschieben.
  // Einrichten (Menü oben): rechts Streifen, Ausgabe, MIDI und Projekt, dazu die Werkzeuge zum Bearbeiten der Streifen.
  const HINTS = {
    live: 'Vorschau · Leere Fläche ziehen = Ansicht verschieben · Pinch / ⌘ + Scrollen = Zoom · F = Einpassen · Streifen bearbeiten: Menü Streifen',
    setup: 'Streifen ziehen = verschieben (⌥ = frei) · ⇧ + Klick = mehrere auswählen · Doppelklick = Knick · Leere Fläche ziehen = Ansicht verschieben · Pinch / ⌘ + Scrollen = Zoom · F = Einpassen',
  };
  const SETUP_NAMES = { strips: 'Streifen', output: 'Ausgabe (Art-Net)', remote: 'Handy-Fernbedienung', midi: 'Steuerung (MIDI & Tasten)', project: 'Darstellung' };
  const mappingEl = $('.mapping'), setupEl = $('#setup');
  // Reiter oben im Einstellungen-Fenster
  const WIN_TABS = [['strips', 'Streifen'], ['output', 'Ausgabe'], ['remote', 'Fernbedienung'], ['midi', 'Steuerung'], ['project', 'Darstellung']];
  $('#winTabs').innerHTML = WIN_TABS.map(([k, t]) => `<button data-sec="${k}">${t}</button>`).join('');
  for (const b of $('#winTabs').children) b.onclick = () => openSetup(b.dataset.sec);
  let lastStripsWin = false;
  function renderSetup() {
    const sec = layoutPrefs.setupSec || 'strips';
    const open = setupOpen, strips = open && sec === 'strips';
    // Alle Einstellungen in einem eigenen Fenster. Bei „Streifen“ wandert die Zeichenfläche mit hinein (links), sonst bleibt sie dahinter als Vorschau.
    const body = $('#stripsBody');
    if (open && setupEl.parentElement !== body) body.append(setupEl);
    else if (!open && setupEl.parentElement !== mainEl) mainEl.append(setupEl);
    if (strips && mappingEl.parentElement !== body) body.prepend(mappingEl);
    else if (!strips && mappingEl.parentElement !== mainEl) mainEl.prepend(mappingEl);
    body.classList.toggle('solo', open && !strips);
    // Zeichenfläche wechselt die Größe (Fenster ↔ Hauptansicht): danach alles einpassen
    if (strips !== lastStripsWin) { lastStripsWin = strips; requestAnimationFrame(() => requestAnimationFrame(fitView)); }
    $('#stripsWin').classList.toggle('hidden', !open);
    if (open) $('#stripsWin').style.top = Math.round($('.titlebar').getBoundingClientRect().bottom) + 'px';
    for (const b of $('#winTabs').children) b.classList.toggle('on', b.dataset.sec === sec);
    document.body.classList.toggle('settings-win', open);
    document.body.classList.toggle('strips-win', strips);
    document.body.classList.remove('setup-mode');
    $('#setupTitle').textContent = SETUP_NAMES[sec] || 'Einrichten';
    for (const t of document.querySelectorAll('.setup-sec')) t.classList.toggle('hidden', t.dataset.sec !== sec);
    for (const b of document.querySelectorAll('#menubar button')) b.classList.toggle('on', open && SETUP_MENU[sec] === b.dataset.menu);
    $('.mapping .panel-title').textContent = strips ? 'Mapping' : 'Vorschau';
    $('.hint').textContent = strips ? HINTS.setup : HINTS.live;
    if (!strips) { hoverId = null; if (identifyId) setIdentify(null); }
  }
  function openSetup(sec) {
    setupOpen = true;
    if (sec) layoutPrefs.setupSec = sec;
    layoutPrefs.sideCollapsed = false;
    applyLayout(); renderSetup(); saveLayout();
  }
  function closeSetup() { setupOpen = false; renderSetup(); }
  $('#setupDone').onclick = closeSetup;
  $('#stripsDone').onclick = closeSetup;
  window.addEventListener('resize', () => { if (document.body.classList.contains('settings-win')) $('#stripsWin').style.top = Math.round($('.titlebar').getBoundingClientRect().bottom) + 'px'; });
  // Esc schließt das Einstellungen-Fenster (nicht, wenn gerade in ein Feld getippt oder ein Menü offen ist)
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || !document.body.classList.contains('settings-win')) return;
    if (e.target.closest && e.target.closest('input, textarea, select')) return;
    const open = (el) => el && !el.classList.contains('hidden');
    if (open(ctxMenu) || open(colorPop) || open(viewPop) || open($('#dlgWrap')) || midi.learn || e.defaultPrevented) return;
    closeSetup();
  }, true); // vor den anderen Esc-Schließern prüfen, sonst schließt ein Esc für ein Menü gleich das Fenster mit
  $('#conn').title = 'Art-Net-Ausgabe einrichten';
  $('#conn').addEventListener('click', () => openSetup('output'));
  renderSetup();

  // Inhalt der Fenster in eine Hülle packen: unten verteilt sie die Gruppen auf so viele Spalten, wie in die Breite
  // passen (senkrecht scrollen), an der Seite ist sie unsichtbar (display: contents)
  for (const id of ['tab-effect', 'tab-pools']) {
    const tab = $('#' + id), inner = document.createElement('div');
    inner.className = 'tab-inner';
    while (tab.firstChild) inner.appendChild(tab.firstChild);
    tab.appendChild(inner);
  }

  // ---------- Andock-Bereiche wie in Premiere: jedes Fenster liegt an der Seite oder unten ----------
  // Effekt-Pools sind vorerst ausgeblendet (die Daten bleiben im Projekt erhalten)
  const PANEL_NAMES = { clips: 'Clips', effect: 'Effekt' };
  const ZONES = { side: $('#dockSide'), bottom: $('#dockBottom') };
  function dockPrefs() {
    const d = layoutPrefs.dock && typeof layoutPrefs.dock === 'object' ? layoutPrefs.dock : {};
    const side = Array.isArray(d.side) ? d.side.filter((k) => PANEL_NAMES[k]) : ['effect'];
    const bottom = Array.isArray(d.bottom) ? d.bottom.filter((k) => PANEL_NAMES[k] && !side.includes(k)) : ['clips'];
    for (const k of Object.keys(PANEL_NAMES)) if (!side.includes(k) && !bottom.includes(k)) (k === 'clips' ? bottom : side).push(k);
    const active = d.active && typeof d.active === 'object' ? d.active : {};
    // unten können zusätzlich weitere Fenster daneben offen sein
    const extra = Array.isArray(d.extra) ? d.extra.filter((k) => bottom.includes(k) && k !== active.bottom) : [];
    layoutPrefs.dock = { side, bottom, active: { side: active.side || side[0] || null, bottom: active.bottom || bottom[0] || null }, extra };
    return layoutPrefs.dock;
  }
  const zoneOf = (k) => (dockPrefs().side.includes(k) ? 'side' : 'bottom');

  function renderDock() {
    const d = dockPrefs();
    for (const zone of ['side', 'bottom']) {
      const el = ZONES[zone], tabs = el.querySelector('.dock-tabs'), body = el.querySelector('.dock-body');
      const visible = d[zone].filter((k) => !panelPrefs.tabs.includes(k));
      if (zone === 'bottom') d.extra = d.extra.filter((k) => visible.includes(k) && k !== d.active.bottom);
      if (!visible.includes(d.active[zone])) d.active[zone] = d.extra.shift() || visible[0] || null;
      const shown = (k) => d.active[zone] === k || (zone === 'bottom' && d.extra.includes(k));
      tabs.innerHTML = '';
      for (const k of d[zone]) {
        const panel = $('#tab-' + k);
        body.appendChild(panel); // Fenster in den richtigen Bereich hängen (Inhalt und Zustand bleiben erhalten)
        panel.style.flex = ''; // Breite setzt layoutBeside (nur unten)
        const hidden = panelPrefs.tabs.includes(k);
        panel.classList.toggle('hidden', hidden || !shown(k));
        if (hidden) continue;
        const b = document.createElement('button');
        b.textContent = PANEL_NAMES[k];
        b.dataset.tab = k;
        b.title = zone === 'bottom'
          ? 'Klick: nur dieses Fenster · ⇧-Klick: daneben öffnen/schließen · Ziehen: verschieben · Rechtsklick: Optionen'
          : 'Ziehen: Reihenfolge ändern oder in den anderen Bereich verschieben · Rechtsklick: Optionen';
        b.classList.toggle('active', shown(k));
        b.onclick = (e) => { if (tabJustDragged) return; if (zone === 'bottom' && e.shiftKey) toggleBeside(k); else showPanel(k, true); };
        b.addEventListener('pointerdown', (e) => tabPointerDown(e, k));
        b.addEventListener('contextmenu', (e) => { e.preventDefault(); e.stopPropagation(); openTabMenu(e, k, zone); });
        tabs.appendChild(b);
      }
      el.classList.toggle('empty', !visible.length);
      el.classList.toggle('multi', zone === 'bottom' && d.extra.length > 0);
      if (zone === 'bottom') layoutBeside(body, visible.filter(shown));
    }
    document.body.classList.toggle('bottom-empty', ZONES.bottom.classList.contains('empty'));
    document.body.classList.toggle('side-empty', ZONES.side.classList.contains('empty'));
    saveLayout();
    applyCollapse();
  }

  // only = Klick auf den Tab: nur dieses Fenster zeigen. Sonst (z. B. Zahnrad) bleibt, was daneben offen ist.
  function showPanel(k, only) {
    const d = dockPrefs(), zone = d.side.includes(k) ? 'side' : 'bottom';
    if (panelPrefs.tabs.includes(k)) { panelPrefs.tabs = panelPrefs.tabs.filter((x) => x !== k); savePanels(); }
    if (zone === 'bottom') {
      if (only) d.extra = [];
      else if (d.extra.includes(k)) k = d.active.bottom; // ist schon daneben offen
      d.extra = d.extra.filter((x) => x !== k);
    }
    d.active[zone] = k;
    if (zone === 'side' && layoutPrefs.sideCollapsed) layoutPrefs.sideCollapsed = false;
    if (zone === 'bottom' && layoutPrefs.bottomCollapsed) layoutPrefs.bottomCollapsed = false;
    applyLayout();
    renderDock();
  }

  // ---------- Fenster ziehen und andocken (wie in Premiere) ----------
  // Tab ziehen: ein Schild hängt an der Maus, eine blaue Fläche zeigt, wo das Fenster landet.
  //  · Tab-Leiste: an dieser Stelle als Tab einreihen
  //  · unten, linke/rechte Hälfte eines Fensters: daneben andocken
  //  · Mitte eines Fensters: nimmt dessen Platz ein (das andere bleibt als Tab)
  let tabDrag = null, tabJustDragged = false;
  const dockPreview = document.createElement('div'); dockPreview.className = 'dock-preview hidden'; document.body.appendChild(dockPreview);
  const tabGhost = document.createElement('div'); tabGhost.className = 'tab-ghost hidden'; document.body.appendChild(tabGhost);
  function tabPointerDown(e, k) {
    if (e.button !== 0 || e.shiftKey) return;
    tabDrag = { k, x: e.clientX, y: e.clientY, started: false, target: null };
  }
  function dockTargetAt(x, y) {
    const d = dockPrefs();
    for (const zone of ['bottom', 'side']) {
      const el = ZONES[zone], r = el.getBoundingClientRect();
      if (!r.width || !r.height || x < r.left || x > r.right || y < r.top || y > r.bottom) continue;
      const body = el.querySelector('.dock-body'), br = body.getBoundingClientRect();
      const btns = [...el.querySelectorAll('.dock-tabs button')];
      if (!btns.length) return { zone, mode: 'empty', rect: r };
      if (y < br.top) {
        // Tab-Leiste: Lücke zwischen den Tabs
        let gap = btns.length;
        for (let i = 0; i < btns.length; i++) { const b = btns[i].getBoundingClientRect(); if (x < b.left + b.width / 2) { gap = i; break; } }
        const ref = btns[gap] ? btns[gap].getBoundingClientRect() : btns[btns.length - 1] ? btns[btns.length - 1].getBoundingClientRect() : null;
        const lx = ref ? (btns[gap] ? ref.left - 2 : ref.right + 1) : br.left + 6;
        const ty = ref ? ref.top : r.top + 4, th = ref ? ref.height : 22;
        return { zone, mode: 'tabbar', ref: btns[gap] ? btns[gap].dataset.tab : null, rect: { left: lx, top: ty, width: 3, height: th } };
      }
      const panels = [...body.children].filter((t) => t.classList.contains('tab') && !t.classList.contains('hidden'));
      const hit = panels.find((t) => { const q = t.getBoundingClientRect(); return x >= q.left && x <= q.right; }) || panels[0];
      if (!hit) return { zone, mode: 'empty', rect: br };
      const q = hit.getBoundingClientRect(), key = hit.id.slice(4);
      if (zone === 'bottom') {
        if (x < q.left + q.width * 0.3) return { zone, mode: 'before', ref: key, rect: { left: q.left, top: q.top, width: q.width / 2, height: q.height } };
        if (x > q.right - q.width * 0.3) return { zone, mode: 'after', ref: key, rect: { left: q.left + q.width / 2, top: q.top, width: q.width / 2, height: q.height } };
      }
      return { zone, mode: 'replace', ref: key, rect: q };
    }
    return null;
  }
  function applyDockDrop(k, t) {
    const d = dockPrefs(), zone = t.zone;
    if (t.ref === k) return;
    const wasActive = d.active[zone] === k;
    d.side = d.side.filter((x) => x !== k); d.bottom = d.bottom.filter((x) => x !== k); d.extra = d.extra.filter((x) => x !== k);
    for (const z of ['side', 'bottom']) if (d.active[z] === k && !(z === zone && wasActive)) d.active[z] = z === 'bottom' && d.extra.length ? d.extra.shift() : null;
    const list = d[zone], at = (ref, after) => { const i = ref ? list.indexOf(ref) : -1; list.splice(i < 0 ? list.length : i + (after ? 1 : 0), 0, k); };
    if (t.mode === 'tabbar') { at(t.ref, false); d.active[zone] = k; }
    else if (t.mode === 'empty') { at(null); d.active[zone] = k; }
    else if (t.mode === 'replace') {
      at(t.ref, true);
      if (zone === 'bottom' && d.extra.includes(t.ref)) d.extra = d.extra.map((x) => (x === t.ref ? k : x)); else d.active[zone] = k;
    } else {
      // daneben andocken
      at(t.ref, t.mode === 'after');
      if (!d.active.bottom) d.active.bottom = k; else d.extra.push(k);
    }
    if (zone === 'bottom') layoutPrefs.bottomCollapsed = false; else layoutPrefs.sideCollapsed = false;
    applyLayout(); renderDock(); saveLayout();
  }
  window.addEventListener('pointermove', (e) => {
    if (!tabDrag) return;
    if (!tabDrag.started) {
      if (Math.hypot(e.clientX - tabDrag.x, e.clientY - tabDrag.y) < 6) return;
      tabDrag.started = true;
      tabGhost.textContent = PANEL_NAMES[tabDrag.k];
      tabGhost.classList.remove('hidden');
      document.body.classList.add('dock-dragging');
    }
    tabGhost.style.transform = `translate(${e.clientX + 12}px, ${e.clientY + 10}px)`;
    const t = (tabDrag.target = dockTargetAt(e.clientX, e.clientY));
    dockPreview.classList.toggle('hidden', !t);
    if (t) {
      dockPreview.classList.toggle('line', t.mode === 'tabbar');
      Object.assign(dockPreview.style, { left: t.rect.left + 'px', top: t.rect.top + 'px', width: t.rect.width + 'px', height: t.rect.height + 'px' });
    }
  });
  window.addEventListener('pointerup', () => {
    if (!tabDrag) return;
    const drag = tabDrag;
    tabDrag = null;
    if (!drag.started) return;
    tabJustDragged = true; setTimeout(() => (tabJustDragged = false), 0); // kein Klick nach dem Ziehen
    tabGhost.classList.add('hidden'); dockPreview.classList.add('hidden');
    document.body.classList.remove('dock-dragging');
    if (drag.target) applyDockDrop(drag.k, drag.target); else applyLayout();
  });
  window.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || !tabDrag) return;
    tabDrag = null;
    tabGhost.classList.add('hidden'); dockPreview.classList.add('hidden');
    document.body.classList.remove('dock-dragging');
  });

  // Fenster nebeneinander: Breite als Anteil (layoutPrefs.dockW), dazwischen Trennlinien zum Ziehen
  function layoutBeside(body, keys) {
    for (const s of body.querySelectorAll('.vsplit')) s.remove();
    const W = (layoutPrefs.dockW = layoutPrefs.dockW && typeof layoutPrefs.dockW === 'object' ? layoutPrefs.dockW : {});
    keys.forEach((k, i) => {
      const panel = $('#tab-' + k);
      panel.style.flex = keys.length > 1 ? `${W[k] > 0 ? W[k] : 1} 1 0` : '';
      if (i === 0) return;
      const sp = document.createElement('div');
      sp.className = 'vsplit';
      sp.title = 'Ziehen: Breite einstellen · Doppelklick: gleichmäßig verteilen';
      body.insertBefore(sp, panel);
      const left = $('#tab-' + keys[i - 1]);
      sp.addEventListener('dblclick', () => { for (const x of keys) delete W[x]; layoutBeside(body, keys); saveLayout(); });
      sp.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        sp.setPointerCapture(e.pointerId);
        sp.classList.add('dragging'); document.body.classList.add('resizing');
        const a = left.getBoundingClientRect().width, b = panel.getBoundingClientRect().width;
        const wa = W[keys[i - 1]] > 0 ? W[keys[i - 1]] : 1, wb = W[k] > 0 ? W[k] : 1, x0 = e.clientX;
        const move = (ev) => {
          const la = Math.max(200, Math.min(a + b - 200, a + ev.clientX - x0));
          W[keys[i - 1]] = ((wa + wb) * la) / (a + b);
          W[k] = (wa + wb) - W[keys[i - 1]];
          left.style.flex = `${W[keys[i - 1]]} 1 0`;
          panel.style.flex = `${W[k]} 1 0`;
        };
        const up = () => {
          sp.classList.remove('dragging'); document.body.classList.remove('resizing');
          sp.removeEventListener('pointermove', move); sp.removeEventListener('pointerup', up);
          saveLayout();
        };
        sp.addEventListener('pointermove', move);
        sp.addEventListener('pointerup', up);
      });
    });
  }

  // unten ein weiteres Fenster daneben öffnen bzw. wieder schließen
  function toggleBeside(k) {
    const d = dockPrefs();
    if (d.active.bottom === k) { if (!d.extra.length) return; d.active.bottom = d.extra.shift(); }
    else if (d.extra.includes(k)) d.extra = d.extra.filter((x) => x !== k);
    else d.extra.push(k);
    layoutPrefs.bottomCollapsed = false;
    applyLayout();
    renderDock();
  }

  function movePanel(k, zone, refKey, after) {
    const d = dockPrefs();
    d.extra = d.extra.filter((x) => x !== k);
    d.side = d.side.filter((x) => x !== k);
    d.bottom = d.bottom.filter((x) => x !== k);
    const i = refKey ? d[zone].indexOf(refKey) : -1;
    if (i >= 0) d[zone].splice(i + (after ? 1 : 0), 0, k); else d[zone].push(k);
    d.active[zone] = k;
    if (zone === 'bottom') layoutPrefs.bottomCollapsed = false; else layoutPrefs.sideCollapsed = false;
    applyLayout();
    renderDock();
  }

  // Tab in den anderen Bereich (oder an eine andere Stelle) ziehen
  let dragKey = null;
  const clearDropMarks = () => { for (const b of document.querySelectorAll('.dock-tabs button')) b.classList.remove('drop-before', 'drop-after'); };
  // Lücke zwischen den Tabs, in die der Tab fallen würde (0 = ganz vorne, n = ganz hinten).
  // null = Tab bliebe an seiner Stelle
  function dropGap(el, e) {
    const tabs = [...el.querySelectorAll('.dock-tabs button')];
    const t = e.target.closest('.dock-tabs button');
    let gap = tabs.length;
    if (t) { const r = t.getBoundingClientRect(); gap = tabs.indexOf(t) + (e.clientX > r.left + r.width / 2 ? 1 : 0); }
    const own = tabs.findIndex((b) => b.dataset.tab === dragKey);
    if (own >= 0 && (gap === own || gap === own + 1)) return { tabs, gap: null };
    return { tabs, gap };
  }
  for (const zone of ['side', 'bottom']) {
    const el = ZONES[zone];
    el.addEventListener('dragover', (e) => {
      if (!e.dataTransfer.types.includes('text/x-panel')) return;
      e.preventDefault();
      el.classList.add('drop-target');
      // eine einzige Einfüge-Linie in der Lücke, in die der Tab fällt
      clearDropMarks();
      const { tabs, gap } = dropGap(el, e);
      if (gap === null || !tabs.length) return;
      if (gap < tabs.length) tabs[gap].classList.add('drop-before'); else tabs[tabs.length - 1].classList.add('drop-after');
    });
    el.addEventListener('dragleave', (e) => {
      if (el.contains(e.relatedTarget)) return;
      el.classList.remove('drop-target');
      clearDropMarks();
    });
    el.addEventListener('drop', (e) => {
      const k = e.dataTransfer.getData('text/x-panel');
      el.classList.remove('drop-target');
      clearDropMarks();
      if (!k) return;
      e.preventDefault();
      dragKey = k;
      const { tabs, gap } = dropGap(el, e);
      if (gap === null) return; // bleibt, wo er ist
      movePanel(k, zone, gap < tabs.length ? tabs[gap].dataset.tab : null, false);
    });
  }

  // ---------- Gruppen als eigenes Fenster ----------
  // Rechtsklick auf die Überschrift einer Gruppe → „Als eigenes Fenster lösen“. Das Fenster heißt "g-<gruppe>"
  // und verhält sich wie jedes andere (verschieben, sortieren, nebeneinander). Ein Platzhalter merkt sich die alte Stelle.
  function groupInfo(g) {
    for (const p of PANELS) { const x = p.groups.find(([k]) => k === g); if (x) return { tab: p.tab, tabLabel: p.label, label: x[1] }; }
    return null;
  }
  const detachedList = () => (layoutPrefs.detached = Array.isArray(layoutPrefs.detached) ? layoutPrefs.detached.filter((g) => groupInfo(g)) : []);
  function ensureDetachedPanel(g) {
    const k = 'g-' + g;
    PANEL_NAMES[k] = groupInfo(g).label;
    let panel = $('#tab-' + k);
    if (!panel) {
      panel = document.createElement('div');
      panel.className = 'tab hidden detached';
      panel.id = 'tab-' + k;
      ZONES.side.querySelector('.dock-body').appendChild(panel);
    }
    placeGroup(g);
  }
  function placeGroup(g) {
    const panel = $('#tab-g-' + g);
    if (!panel) return;
    const sel = `.group[data-collapse="${g}"]`;
    const fresh = [...document.querySelectorAll(sel)].find((x) => !panel.contains(x));
    if (!fresh) {
      // Fixtures-Gruppen gibt es nur, wenn ein Streifen ausgewählt ist
      if (groupInfo(g).tab === 'fixtures' && !selected()) panel.innerHTML = '<p class="note">Streifen anklicken, um ihn zu bearbeiten.</p>';
      return;
    }
    if (!fresh.closest('#fixtureProps') && !document.querySelector(`.group-home[data-home="${g}"]`)) {
      const ph = document.createElement('div');
      ph.className = 'group-home'; ph.dataset.home = g; ph.hidden = true;
      fresh.before(ph);
    }
    panel.innerHTML = '';
    panel.appendChild(fresh);
  }
  function placeDetached() { for (const g of detachedList()) placeGroup(g); }
  function detachGroup(g) {
    const list = detachedList();
    if (list.includes(g)) return;
    list.push(g);
    ensureDetachedPanel(g);
    const k = 'g-' + g, d = dockPrefs(), info = groupInfo(g);
    const zone = d.bottom.includes(info.tab) ? 'bottom' : 'side';
    d.side = d.side.filter((x) => x !== k); d.bottom = d.bottom.filter((x) => x !== k);
    const i = d[zone].indexOf(info.tab);
    d[zone].splice(i >= 0 ? i + 1 : d[zone].length, 0, k);
    if (zone === 'bottom') { if (!d.extra.includes(k)) d.extra.push(k); renderDock(); } else showPanel(k, true);
    saveLayout();
  }
  function attachGroup(g) {
    layoutPrefs.detached = detachedList().filter((x) => x !== g);
    const k = 'g-' + g, panel = $('#tab-' + k), el = panel && panel.querySelector('.group');
    const ph = document.querySelector(`.group-home[data-home="${g}"]`);
    if (el && ph) ph.replaceWith(el); else if (el) el.remove();
    if (panel) panel.remove();
    delete PANEL_NAMES[k];
    const d = dockPrefs();
    d.side = d.side.filter((x) => x !== k); d.bottom = d.bottom.filter((x) => x !== k); d.extra = d.extra.filter((x) => x !== k);
    if (groupInfo(g).tab === 'fixtures') renderFixtureProps();
    showPanel(groupInfo(g).tab);
    saveLayout();
  }
  function initDetached() { for (const g of detachedList()) ensureDetachedPanel(g); }
  function openGroupMenu(e, g) {
    const info = groupInfo(g), isOut = detachedList().includes(g);
    ctxMenu.innerHTML = `<div class="ctx-title">${esc(info.label)}</div>`;
    const b = document.createElement('button');
    b.className = 'ctx-item';
    b.innerHTML = '<i></i><span></span>';
    b.querySelector('span').textContent = isOut ? `Zurück in „${info.tabLabel}“` : 'Als eigenes Fenster lösen';
    b.onclick = (ev) => { ev.stopPropagation(); closeCtx(); if (isOut) attachGroup(g); else detachGroup(g); };
    ctxMenu.appendChild(b);
    ctxMenu.classList.remove('hidden');
    ctxMenu.style.left = Math.min(e.clientX, innerWidth - ctxMenu.offsetWidth - 8) + 'px';
    ctxMenu.style.top = Math.min(e.clientY, innerHeight - ctxMenu.offsetHeight - 8) + 'px';
  }

  function openTabMenu(e, k, zone) {
    const other = zone === 'side' ? 'bottom' : 'side';
    hideCtxSub();
    ctxMenu.innerHTML = `<div class="ctx-title">${PANEL_NAMES[k]}</div>`;
    const add = (label, fn) => {
      const b = document.createElement('button');
      b.className = 'ctx-item';
      b.innerHTML = '<i></i><span></span>';
      b.querySelector('span').textContent = label;
      b.onclick = (ev) => { ev.stopPropagation(); closeCtx(); fn(); };
      ctxMenu.appendChild(b);
    };
    add(other === 'bottom' ? 'Nach unten verschieben' : 'An die Seite verschieben', () => movePanel(k, other));
    if (k.startsWith('g-')) { const g = k.slice(2), info = groupInfo(g); if (info) add(`Zurück in „${info.tabLabel}“`, () => attachGroup(g)); }
    if (zone === 'bottom') {
      const d = dockPrefs(), open = d.active.bottom === k || d.extra.includes(k);
      if (!open) add('Daneben anzeigen', () => toggleBeside(k));
      else if (d.extra.length) add('Daneben schließen', () => toggleBeside(k));
    }
    ctxMenu.classList.remove('hidden');
    ctxMenu.style.left = Math.min(e.clientX, innerWidth - ctxMenu.offsetWidth - 8) + 'px';
    ctxMenu.style.top = Math.min(e.clientY, innerHeight - ctxMenu.offsetHeight - 8) + 'px';
  }

  // Unterer Bereich: Höhe ziehen
  const hsplitter = $('#hsplitter');
  hsplitter.addEventListener('pointerdown', (e) => {
    hsplitter.setPointerCapture(e.pointerId);
    hsplitter.classList.add('dragging'); document.body.classList.add('resizing-v');
    let raf = 0, lastY = 0;
    const move = (ev) => {
      lastY = ev.clientY;
      if (raf) return;
      raf = requestAnimationFrame(() => {
        raf = 0;
        const r = mainEl.getBoundingClientRect();
        layoutPrefs.bottomH = Math.round(Math.max(90, Math.min(r.height - 220, r.bottom - lastY - 4)));
        layoutPrefs.bottomCollapsed = false;
        applyLayout();
      });
    };
    const up = () => {
      hsplitter.classList.remove('dragging'); document.body.classList.remove('resizing-v');
      hsplitter.removeEventListener('pointermove', move); hsplitter.removeEventListener('pointerup', up);
      saveLayout();
    };
    hsplitter.addEventListener('pointermove', move);
    hsplitter.addEventListener('pointerup', up);
  });
  hsplitter.addEventListener('dblclick', () => { layoutPrefs.bottomH = 150; applyLayout(); saveLayout(); });

  // Schrift
  const FONTS = {
    helvetica: ['"Helvetica Neue", Helvetica, Arial, sans-serif', '"Helvetica Neue", Helvetica, Arial, sans-serif'],
    avenir: ['"Avenir Next", Avenir, "Helvetica Neue", sans-serif', '"Avenir Next", Avenir, "Helvetica Neue", sans-serif'],
    din: ['"Helvetica Neue", Helvetica, Arial, sans-serif', '"DIN Alternate", "DIN Condensed", "Bahnschrift", "Helvetica Neue", sans-serif'],
    sf: ['-apple-system, BlinkMacSystemFont, "SF Pro Text", "Helvetica Neue", sans-serif', '-apple-system, BlinkMacSystemFont, "SF Pro Text", "Helvetica Neue", sans-serif'],
  };
  function applyFont() {
    const f = FONTS[layoutPrefs.font] ? layoutPrefs.font : 'helvetica';
    document.documentElement.style.setProperty('--font', FONTS[f][0]);
    document.documentElement.style.setProperty('--font-head', FONTS[f][1]);
    $('#fontSel').value = f;
  }
  $('#fontSel').onchange = (e) => { layoutPrefs.font = e.target.value; applyFont(); saveLayout(); };
  applyFont();

  // Farben: Grundton (Primärfarbe) und Auswahlfarbe (Sekundärfarbe) – pro Gerät gemerkt
  const TONES = [['warm', 'Dunkel warm'], ['grau', 'Grau']];
  const ACCENTS = ['#e3a873', '#d98a8a', '#8fbfa8', '#8fb0d9', '#c6b4e0', '#e0cf7a'];
  var accentRGB = [227, 168, 115]; // var: wird auch beim allerersten Zeichnen gebraucht
  function accentA(a) { return `rgba(${accentRGB[0]},${accentRGB[1]},${accentRGB[2]},${a})`; }
  function applyTheme() {
    const tone = TONES.some(([k]) => k === layoutPrefs.tone) ? layoutPrefs.tone : 'warm';
    const acc = /^#[0-9a-f]{6}$/i.test(layoutPrefs.accent || '') ? layoutPrefs.accent : ACCENTS[0];
    document.documentElement.dataset.tone = tone;
    document.documentElement.style.setProperty('--accent', acc);
    accentRGB = [1, 3, 5].map((i) => parseInt(acc.slice(i, i + 2), 16));
    // dunkle Schrift auf hellen Auswahlfarben, helle auf dunklen
    const lum = (0.299 * accentRGB[0] + 0.587 * accentRGB[1] + 0.114 * accentRGB[2]) / 255;
    document.documentElement.style.setProperty('--on-accent', lum > 0.55 ? '#1a140f' : '#ffffff');
    for (const b of $('#toneSeg').children) b.classList.toggle('active', b.dataset.tone === tone);
    for (const b of $('#accentPick').querySelectorAll('button[data-c]')) b.classList.toggle('on', b.dataset.c.toLowerCase() === acc.toLowerCase());
    const own = $('#accentOwn'); own.classList.toggle('on', !ACCENTS.includes(acc.toLowerCase())); own.style.background = ACCENTS.includes(acc.toLowerCase()) ? '' : acc;
  }
  $('#toneSeg').innerHTML = TONES.map(([k, t]) => `<button data-tone="${k}">${t}</button>`).join('');
  for (const b of $('#toneSeg').children) b.onclick = () => { layoutPrefs.tone = b.dataset.tone; applyTheme(); saveLayout(); };
  $('#accentPick').innerHTML = ACCENTS.map((c) => `<button data-c="${c}" style="background:${c}" title="${c.toUpperCase()}"></button>`).join('')
    + '<button id="accentOwn" class="own" title="Eigene Farbe">＋</button>';
  for (const b of $('#accentPick').querySelectorAll('button[data-c]')) b.onclick = () => { layoutPrefs.accent = b.dataset.c; applyTheme(); saveLayout(); };
  $('#accentOwn').onclick = () => openColorPicker($('#accentOwn'), layoutPrefs.accent || ACCENTS[0], (hex) => { layoutPrefs.accent = hex.toLowerCase(); applyTheme(); saveLayout(); });
  applyTheme();



  // ---------- Start ----------
  function renderAll() {
    $('#quant').value = state.quant;
    renderXfade();
    renderHeader(); renderDeck(); renderParams(); renderPoolsTab(); renderProject();
    if (typeof renderMidiMap === 'function') { renderMidiMap(); renderMidiDevices(); } renderFixtureList(); renderFixtureProps(); renderOutput(); renderStatus();
    renderViewPop();
  }

  let last = performance.now(), clipAcc = 0, bgAcc = 1, powerAcc = 0, powerSmooth = null;
  // Watt-Anzeige oben (geglättet, damit die Zahl nicht zappelt)
  function renderPower(colors) {
    if (!state.fixtures.length) { setText('power', ''); return; }
    const list = E.powerOf(state, map, colors);
    const total = list.reduce((a, x) => a + x.watts, 0);
    powerSmooth = powerSmooth === null ? total : powerSmooth + (total - powerSmooth) * 0.5;
    const est = list.some((x) => x.estimated);
    setText('power', `${est ? '≈ ' : ''}${Math.round(powerSmooth)} W`); // nur bei Änderung ins Fenster schreiben
    const tip = 'Ungefähre Leistung gerade:\n' + list.map((x) => `${x.name}: ${Math.round(x.watts)} W${x.estimated ? ' (geschätzt)' : ''}`).join('\n')
      + (est ? '\n\nGenauer wird es, wenn du bei jedem Streifen unter Fixtures → Allgemein die Leistung einträgst.' : '');
    if ($('#power').title !== tip) $('#power').title = tip;
  }
  // höchstens ca. 60 Bilder pro Sekunde – die LEDs bekommen ohnehin nur 40. Auf 120-Hz-Displays
  // (MacBook Pro) halbiert das die Arbeit, ohne dass die Vorschau ruckeliger wirkt.
  const MIN_FRAME_MS = 1000 / 75; // Luft lassen, damit bei 60 Hz nie ein Bild ausfällt
  function frame(t) {
    if (t - last < MIN_FRAME_MS) { requestAnimationFrame(frame); return; }
    const dt = Math.min(0.1, (t - last) / 1000);
    last = t;
    const now = Date.now();
    const colors = renderer.stepFlash(state, map, dt, identifyId, now, flashNow);
    bgAcc += dt;
    if (bgAcc >= 1 / 30) { renderBackground(colors); bgAcc = 0; }
    lastColors = colors;
    powerAcc += dt;
    if (powerAcc >= 0.25) { renderPower(colors); powerAcc = 0; }
    draw(colors);
    drawBeats(now);
    updateCueStatus(now);
    updateLeds(dt, now);
    clipAcc += dt;
    if (clipAcc >= 1 / 25) { drawClips(clipAcc, now); clipAcc = 0; }
    requestAnimationFrame(frame);
  }

  renderAll();
  initDetached();
  applyPanels();
  renderMidiMap();
  showVirtualPad(!!layoutPrefs.vlp);
  initMidi();
  undoRebase();
  connect();
  requestAnimationFrame(frame);
})();
