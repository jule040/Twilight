// Twilight-Plug-in „DMX-Spots“ – USB-Teil (eigener Prozess)
// Erzeugt das DMX-Signal für ein Enttec Open DMX USB (FTDI-Chip, ohne eigenen Prozessor):
//   Break (Pause) → Startcode 0 → 512 Kanäle, mit 250 000 Baud, 8 Bit, 2 Stoppbits – ca. 30–40-mal pro Sekunde.
// Läuft getrennt von Twilight: hängt oder stürzt dieser Teil ab, laufen die LED-Streifen weiter.
'use strict';

const { SerialPort } = require('serialport');

const NO_BREAK = process.env.TWILIGHT_DMX_TEST === '1'; // nur zum Testen ohne echtes Interface
const FRAME_MS = 30;              // Ziel: ca. 33 Bilder/s – mit Luft zwischen den Bildern (ein Bild dauert ca. 23 ms)
const WIRE_MS = 24;               // so lange ist ein volles Bild (513 Byte × 11 Bit bei 250 kBaud) auf der Leitung
const data = Buffer.alloc(513);   // [0] = Startcode, [1..512] = Kanäle
let port = null, wanted = '', opening = false, stopped = false, frames = 0, retryTimer = null;

const send = (m) => { try { if (process.connected) process.send(m); } catch {} };
const status = (level, text) => send({ type: 'status', level, text });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const call = (fn) => new Promise((res, rej) => fn((err) => (err ? rej(err) : res())));

// FTDI = Hersteller-ID 0403 (das Enttec Open DMX USB hat diesen Chip)
const isFtdi = (p) => String(p.vendorId || '').toLowerCase() === '0403' || /ftdi|enttec|usbserial/i.test(`${p.manufacturer} ${p.path}`);
// Mac: /dev/cu.* statt /dev/tty.* öffnen (tty wartet auf ein Modem-Signal)
const usable = (p) => (process.platform === 'darwin' ? p.replace('/dev/tty.', '/dev/cu.') : p);

async function listPorts() {
  let list = [];
  try { list = await SerialPort.list(); } catch {}
  const ports = list.map((p) => ({ path: usable(p.path), name: [p.manufacturer, p.serialNumber].filter(Boolean).join(' '), ftdi: isFtdi(p) }));
  const seen = new Set();
  const uniq = ports.filter((p) => !seen.has(p.path) && seen.add(p.path));
  send({ type: 'ports', list: uniq });
  return uniq;
}

async function open() {
  if (opening || stopped || port) return;
  opening = true;
  try {
    const ports = await listPorts();
    const pick = wanted || (ports.find((p) => p.ftdi) || {}).path;
    if (!pick) { status('wait', 'Kein USB-DMX-Interface gefunden – eingesteckt?'); return retry(); }
    const p = new SerialPort({ path: pick, baudRate: 250000, dataBits: 8, stopBits: 2, parity: 'none', autoOpen: false });
    await call((cb) => p.open(cb));
    port = p;
    p.on('close', () => { if (port === p) { port = null; status('wait', 'USB-Interface getrennt – warte …'); retry(); } });
    p.on('error', () => {});
    status('ok', `Verbunden: ${pick.replace(/^\/dev\//, '')}`);
    loop(p);
  } catch (err) {
    status('error', `USB-Interface lässt sich nicht öffnen: ${err.message}`);
    retry();
  } finally { opening = false; }
}
function retry() {
  if (stopped || retryTimer) return;
  retryTimer = setTimeout(() => { retryTimer = null; open(); }, 2000);
}

async function loop(p) {
  let next = Date.now(), fpsAt = Date.now();
  while (port === p && !stopped) {
    try {
      if (!NO_BREAK) {
        await call((cb) => p.set({ brk: true, rts: false }, cb));  // Break: Leitung auf "0" (mind. 88 µs – hier ca. 1 ms)
        await sleep(1);
        await call((cb) => p.set({ brk: false, rts: false }, cb)); // Mark after Break
        // Mark after Break (Pause nach dem Break) bewusst lang halten (ca. 1 ms, erlaubt sind bis 1 s).
        // Ist sie zu kurz, lesen manche Geräte das erste Byte falsch – dann verrutschen gerade die ersten
        // Kanäle (Adresse 1, z. B. Dimmer und Strobe-Tempo) und das Gerät macht scheinbar Zufälliges.
        await sleep(1);
      }
      const t0 = Date.now();
      await call((cb) => p.write(Buffer.from(data), cb)); // Kopie: neue Werte während des Sendens zerreißen kein Bild
      await call((cb) => p.drain(cb));                           // warten, bis alles beim Treiber raus ist
      // Der Treiber meldet „fertig“ oft, bevor das letzte Byte wirklich gesendet ist (Mac/FTDI).
      // Die nächste Pause (Break) darf erst danach kommen – sonst wird das Bild abgeschnitten und Geräte flackern.
      const left = WIRE_MS + 2 - (Date.now() - t0);
      if (left > 0) await sleep(left);
    } catch (err) {
      if (port === p) { port = null; try { p.close(() => {}); } catch {} status('error', `USB-Fehler: ${err.message} – neuer Versuch …`); retry(); }
      return;
    }
    frames++;
    const now = Date.now();
    if (now - fpsAt >= 3000) { status('ok', `Verbunden: ${p.path.replace(/^\/dev\//, '')} · ${Math.round((frames * 1000) / (now - fpsAt))} Bilder/s`); frames = 0; fpsAt = now; }
    next = Math.max(next + FRAME_MS, now);
    await sleep(Math.max(0, next - Date.now()));
  }
}

process.on('message', (m) => {
  if (!m || typeof m !== 'object') return;
  if (m.type === 'frame' && typeof m.data === 'string') {
    const b = Buffer.from(m.data, 'base64');
    b.copy(data, 1, 0, Math.min(512, b.length));
  } else if (m.type === 'port') {
    const w = String(m.path || '');
    if (w === wanted && (port || opening)) return;
    wanted = w;
    if (port) { const p = port; port = null; p.close(() => {}); }
    open();
  } else if (m.type === 'list') listPorts();
  else if (m.type === 'stop') quit();
});

function quit() {
  stopped = true;
  clearTimeout(retryTimer);
  const p = port; port = null;
  if (p) p.close(() => process.exit(0)); else process.exit(0);
  setTimeout(() => process.exit(0), 500);
}
// Twilight beendet: auch diesen Teil beenden
process.on('disconnect', quit);
setInterval(() => { if (!port) listPorts(); }, 5000);
