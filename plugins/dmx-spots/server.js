// Twilight-Plug-in „DMX-Spots“ – Ausgabe
// USB (Enttec Open DMX): Ein eigener kleiner Hintergrundprozess (usb-worker.js) erzeugt das DMX-Signal.
// Stürzt er ab oder hängt das Interface, laufen die LED-Streifen ungestört weiter – der Prozess wird neu gestartet.
// Art-Net: Die Spots werden als eigenes Universum mit den Streifen zusammen verschickt.
'use strict';

const path = require('path');
const { fork } = require('child_process');
const E = require('../../public/engine.js');

module.exports = function (api) {
  const def = E.pluginList().find((d) => d.id === api.id);
  const buf = new Uint8Array(512), used = new Uint8Array(512); // used: Kanäle, die ein Spot belegt
  let worker = null, restartTimer = null, wantRunning = false;
  let workerState = { level: 'idle', text: '' }, ports = [], lastSentKey = '', lastSentAt = 0;
  let settings = {}, itemCount = 0;

  // Mac: Aus dem Internet geladen, sperrt macOS den USB-Baustein – die Sperre nur für diesen Ordner entfernen
  if (process.platform === 'darwin') {
    try { require('child_process').execFileSync('xattr', ['-dr', 'com.apple.quarantine', api.dir], { stdio: 'ignore', timeout: 5000 }); } catch {}
  }
  // Ist der USB-Baustein (serialport) vorhanden?
  let hasSerial = true;
  try { require.resolve('serialport', { paths: [api.dir] }); } catch { hasSerial = false; }

  function updateStatus() {
    const n = itemCount;
    const spots = `${n} ${n === 1 ? 'Spot' : 'Spots'}`;
    let st;
    if (settings.output === 'off') st = { level: 'idle', text: `Ausgabe aus · ${spots}` };
    else if (settings.output === 'artnet') st = { level: 'ok', text: `Art-Net Universum ${settings.universe} · ${spots}` };
    else if (!hasSerial) st = { level: 'error', text: 'USB-Baustein fehlt (Ordner node_modules im Plug-in).' };
    else st = { ...workerState, text: workerState.text + (workerState.level === 'ok' ? ` · ${spots}` : '') };
    api.setStatus({ ...st, ports });
  }

  function startWorker() {
    if (worker || !hasSerial) return;
    clearTimeout(restartTimer); restartTimer = null;
    workerState = { level: 'wait', text: 'USB-Interface wird gesucht …' };
    try {
      worker = fork(path.join(__dirname, 'usb-worker.js'), [], { stdio: ['ignore', 'inherit', 'inherit', 'ipc'] });
    } catch (err) {
      workerState = { level: 'error', text: `USB-Teil startet nicht: ${err.message}` };
      worker = null; scheduleRestart(); return;
    }
    const w = worker;
    w.on('message', (m) => {
      if (!m || typeof m !== 'object') return;
      if (m.type === 'status') workerState = { level: m.level, text: m.text };
      if (m.type === 'ports') ports = Array.isArray(m.list) ? m.list : [];
      updateStatus();
    });
    w.on('error', () => {});
    w.on('exit', (code) => {
      if (worker !== w) return;
      worker = null;
      if (!wantRunning) return;
      workerState = { level: 'error', text: `USB-Teil wurde beendet (Code ${code}) – neuer Versuch …` };
      updateStatus();
      scheduleRestart();
    });
    w.send({ type: 'port', path: settings.port || '' });
    lastSentKey = '';
  }
  function scheduleRestart() {
    if (restartTimer) return;
    restartTimer = setTimeout(() => { restartTimer = null; if (wantRunning) startWorker(); }, 3000);
  }
  function stopWorker() {
    wantRunning = false;
    clearTimeout(restartTimer); restartTimer = null;
    if (!worker) return;
    const w = worker; worker = null;
    try { w.send({ type: 'stop' }); } catch {}
    setTimeout(() => { try { w.kill(); } catch {} }, 300);
    workerState = { level: 'idle', text: '' };
  }

  let lastPort = null;
  api.onFrame(({ items, settings: s }) => {
    settings = s; itemCount = items.length;
    buf.fill(0); used.fill(0);
    for (const it of items) {
      def.writeChannels(buf, it, it.rgb);
      const n = def.channels(it).length;
      for (let k = 0; k < n && it.address - 1 + k < 512; k++) used[it.address - 1 + k] = 1;
    }

    if (s.output === 'usb') {
      wantRunning = true;
      if (!worker && !restartTimer) startWorker();
      if (worker && lastPort !== (s.port || '')) { lastPort = s.port || ''; worker.send({ type: 'port', path: lastPort }); }
      // nur bei Änderung schicken (plus ca. jede Sekunde) – der USB-Teil wiederholt das letzte Bild von selbst
      const key = Buffer.from(buf).toString('base64'), now = Date.now();
      if (worker && (key !== lastSentKey || now - lastSentAt > 1000)) {
        try { worker.send({ type: 'frame', data: key }); lastSentKey = key; lastSentAt = now; } catch {}
      }
    } else if (worker || wantRunning) stopWorker();
    updateStatus();
  });

  // Plan B: Spots per Art-Net (z. B. über einen Art-Net-zu-DMX-Wandler)
  api.onUniverses((unis, { items, settings: s }) => {
    if (s.output !== 'artnet' || !items.length) return;
    const u = s.universe;
    const data = unis.get(u) || new Uint8Array(512);
    for (let i = 0; i < 512; i++) if (used[i]) data[i] = buf[i]; // nur die Kanäle der Spots – der Rest des Universums bleibt
    unis.set(u, data);
  });

  api.onMessage((data, reply) => {
    if (data && data.type === 'ports' && worker) worker.send({ type: 'list' });
    reply({ type: 'ok' });
  });

  // Beim Beenden: Spots ausschalten, dann den USB-Teil schließen
  api.onStop(() => {
    if (!worker) return;
    try { worker.send({ type: 'frame', data: Buffer.alloc(512).toString('base64') }); } catch {}
    const w = worker;
    setTimeout(() => { try { w.send({ type: 'stop' }); } catch {} }, 80);
    wantRunning = false;
  });

  updateStatus();
};
