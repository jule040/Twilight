#!/usr/bin/env node
// Twilight – Server
// Liefert die Oberfläche aus (http://localhost:3000), speichert das Projekt in projekt.json
// und sendet die Effekte per Art-Net an den Pixel-Decoder. Keine zusätzlichen Pakete nötig.
'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const dgram = require('dgram');
const os = require('os');
const Engine = require('./public/engine.js');

const PORT = Number(process.env.PORT) || 3000;
// lauscht im ganzen Netz – Geräte außer diesem Computer kommen aber nur rein, wenn die Handy-Fernbedienung an ist
const HOST = process.env.HOST || '0.0.0.0';
const PUBLIC_DIR = path.join(__dirname, 'public');
const PROJECT_FILE = path.join(__dirname, 'projekt.json');
const BACKUP_DIR = path.join(__dirname, 'sicherungen');
const PROJECTS_DIR = path.join(__dirname, 'projekte'); // benannte Projekte (Speichern / Öffnen)
const PROJECT_EXT = '.twilight.json';
const CONFIG_FILE = path.join(__dirname, 'einstellungen.json'); // Einstellungen dieses Computers (nicht Teil eines Projekts)

const VERSION = '1.88-beta';

// Mac: solange Twilight läuft, nicht von selbst einschlafen (sonst bleiben mitten in der Show die LEDs stehen).
// caffeinate gehört zu macOS und beendet sich automatisch, sobald Twilight beendet wird.
if (process.platform === 'darwin') {
  try {
    const keepAwake = require('child_process').spawn('caffeinate', ['-i', '-w', String(process.pid)], { stdio: 'ignore' });
    keepAwake.on('error', () => {});
    keepAwake.unref();
  } catch {}
} // muss zur Oberfläche passen (index.html) – sonst meldet der Browser "neu starten"

// ---------- Plug-ins ----------
// Jeder Unterordner von plugins/ ist ein Plug-in (z. B. plugins/dmx-spots). Fehlt der Ordner, läuft Twilight wie immer.
//   shared.js – Beschreibung (Geräte, Felder, Einstellungen); wird auch im Browser geladen
//   server.js – Ausgabe (bekommt jedes Bild die Farben seiner Geräte)
// Ein Fehler in einem Plug-in hält Twilight nicht an: das Plug-in wird nur als "Fehler" angezeigt.
const PLUGIN_DIR = path.join(__dirname, 'plugins');
const plugins = [];
function pluginCall(p, what, fn) {
  try { return fn(); }
  catch (err) {
    p.status = { ...(p.status || {}), level: 'error', text: `Fehler (${what}): ${err.message}` };
    if (p.lastErr !== err.message) { p.lastErr = err.message; console.error(`  Plug-in ${p.id}: ${err.stack || err.message}`); }
  }
}
function loadPlugins() {
  let dirs = [];
  try { dirs = fs.readdirSync(PLUGIN_DIR, { withFileTypes: true }).filter((d) => d.isDirectory() && /^[a-z0-9-]{1,40}$/.test(d.name)).map((d) => d.name).sort(); } catch { return; }
  for (const id of dirs) {
    const dir = path.join(PLUGIN_DIR, id);
    const p = { id, dir, name: id, status: null, frame: [], universes: [], message: [], stop: [], hasShared: fs.existsSync(path.join(dir, 'shared.js')) };
    plugins.push(p);
    try {
      if (p.hasShared) { require(path.join(dir, 'shared.js')); const def = Engine.pluginList().find((d) => d.id === id); if (def) p.name = def.name || id; }
      if (fs.existsSync(path.join(dir, 'server.js'))) {
        const api = {
          id, dir, version: VERSION,
          log: (...a) => console.log(`  [${p.name}]`, ...a),
          onFrame: (fn) => p.frame.push(fn),        // fn({ items, settings }) – jedes Bild
          onUniverses: (fn) => p.universes.push(fn), // fn(unis, { items, settings }) – Art-Net-Universen ergänzen
          onMessage: (fn) => p.message.push(fn),    // fn(data, reply) – Nachricht aus der Oberfläche
          onStop: (fn) => p.stop.push(fn),          // beim Beenden
          setStatus: (st) => { p.status = st && typeof st === 'object' ? st : null; },
        };
        require(path.join(dir, 'server.js'))(api);
      }
      console.log(`  Plug-in geladen: ${p.name}`);
    } catch (err) {
      p.status = { level: 'error', text: `Konnte nicht geladen werden: ${err.message}` };
      console.error(`  Plug-in ${id} konnte nicht geladen werden:`, err.message);
    }
  }
}
// Geräte eines Plug-ins mit ihren Ausgabefarben (0–255)
// Laufende Plug-in-Clips (z. B. DMX-Clips: Strobo, Nebel). Nur im Speicher, nie im Projekt.
// Solange ein Clip läuft, meldet ihn die Seite alle 0,3 s erneut. Geht die Verbindung zu (Fenster zu),
// ist er sofort aus. Bleibt beim Handy die Meldung aus (WLAN weg), ist er nach 2 s aus.
// Am Computer großzügiger (20 s): Ein Browserfenster im Hintergrund meldet sich oft nur noch einmal pro Sekunde –
// das darf ein gedrücktes MIDI-Pad nicht unterbrechen.
const HOLD_TIMEOUT = { remote: 2000, full: 20000 };
const pluginHolds = new Map(); // "pluginId:clipId" -> { until, since, client }
function setPluginHold(id, clipId, on, client) {
  const d = state.plugins && state.plugins[id];
  if (!d || !Array.isArray(d.clips) || !d.clips.some((c) => c.id === clipId)) return;
  const k = id + ':' + clipId, now = Date.now(), cur = pluginHolds.get(k);
  if (on) pluginHolds.set(k, { until: now + (HOLD_TIMEOUT[client && client.role] || 2000), since: cur ? cur.since : now, client });
  else pluginHolds.delete(k);
}
function dropClientHolds(client) { for (const [k, h] of pluginHolds) if (h.client === client) pluginHolds.delete(k); }
// laufende Clips eines Plug-ins: { clipId: seit (ms) }
function activeHolds(id) {
  const out = {}, now = Date.now();
  for (const [k, h] of pluginHolds) {
    if (h.until < now) { pluginHolds.delete(k); continue; }
    if (k.startsWith(id + ':')) out[k.slice(id.length + 1)] = h.since;
  }
  return out;
}
function pluginFrameData(p, cols) {
  const data = state.plugins && state.plugins[p.id];
  // „Senden“ aus: alle Plug-in-Geräte dunkel und kein Strobo/Nebel – sonst bliebe das letzte DMX-Bild stehen
  const on = state.output.enabled;
  const rgb = new Map(on ? (cols[p.id] || []).map((c) => [c.id, c.rgb]) : []);
  return {
    items: ((data && data.items) || []).map((it) => ({ ...it, rgb: rgb.get(it.id) || [0, 0, 0], identify: identifyId === Engine.itemKey(p.id, it.id) })),
    settings: (data && data.settings) || {},
    clips: (data && data.clips) || [],
    holds: on ? activeHolds(p.id) : {}, // laufende Clips { clipId: seit }
    bpm: state.clock.bpm,
    level: on ? Engine.outLevel(state) : 0, // Master × Limiter, 0 bei Blackout
    identifying: !!identifyId,
  };
}
let pluginCols = {};
function pluginFrame(colors) {
  if (!plugins.length) return;
  pluginCols = Engine.itemColors(state, map, colors);
  for (const p of plugins) for (const fn of p.frame) pluginCall(p, 'Ausgabe', () => fn(pluginFrameData(p, pluginCols)));
}
loadPlugins();

// ---------- Handy-Fernbedienung ----------
// edit = Handy darf Effekte anpassen (Regler, Farben, Überblenden) – Streifen, Ausgabe, Projekte usw. nie
let config = { remote: { enabled: false, pin: '', edit: true } };
try { const c = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8')); if (c && c.remote) config.remote = { enabled: !!c.remote.enabled, pin: String(c.remote.pin || ''), edit: c.remote.edit !== false }; } catch {}
const saveConfig = () => { try { fs.writeFileSync(CONFIG_FILE, JSON.stringify(config, null, 2)); } catch (err) { console.error('Einstellungen:', err.message); } };
const isLocal = (addr) => /^(127\.|::1$|::ffff:127\.)/.test(String(addr || ''));
const remoteReady = () => config.remote.enabled && /^\d{4,8}$/.test(config.remote.pin);
// Was das Handy darf: Looks wählen, Pools steuern, Flash, Helligkeit, Blackout, Tempo
let remoteTaps = [];
function handleRemote(client, msg) {
  if (msg.type === 'flash') {
    const p = state.presets.find((x) => x.id === msg.id);
    if (msg.on && p && p.flash) flash = { id: Engine.newId(), presetId: p.id, effect: p.effect, params: p.params || {}, stack: p.stack || [], mode: p.flashMode };
    else if (!msg.on && flash && flash.presetId === msg.id) flash = null;
    else return;
    flashOwner = flash ? client : null;
    return broadcast({ type: 'flash', flash });
  }
  if (msg.type !== 'remote') return;
  const now = Date.now();
  const pool = (id) => state.pools.find((x) => x.id === id);
  if (!Engine.POOLS && ['pool', 'next', 'prev'].includes(msg.cmd)) return; // Effekt-Pools vorerst aus
  switch (msg.cmd) {
    case 'preset': {
      const p = state.presets.find((x) => x.id === msg.id);
      if (!p || p.flash) return;
      Engine.applyPreset(state, p, null, now, now);
      state.live.poolId = null; state.live.nextAt = null;
      break;
    }
    case 'pool': { const pl = pool(msg.id); if (!pl || !Engine.cuePool(state, pl, 0, now, Engine.quantTime(state.clock, state.quant, now))) return; break; }
    case 'next': case 'prev': {
      const pl = pool(state.live.poolId);
      if (!pl || !Engine.cuePool(state, pl, msg.cmd === 'next' ? 1 : -1, now, Engine.quantTime(state.clock, state.quant, now))) return;
      break;
    }
    case 'stop': state.live = { ...state.live, poolId: null, nextAt: null, seq: (state.live.seq || 0) + 1 }; break;
    case 'master': state.master = Math.max(0, Math.min(1, Number(msg.value) || 0)); break;
    case 'blackout': state.blackout = !!msg.on; break;
    case 'tap': {
      if (remoteTaps.length && now - remoteTaps[remoteTaps.length - 1] > 2000) remoteTaps = [];
      remoteTaps.push(now); if (remoteTaps.length > 8) remoteTaps.shift();
      if (remoteTaps.length < 2) return;
      const avg = (remoteTaps[remoteTaps.length - 1] - remoteTaps[0]) / (remoteTaps.length - 1);
      Engine.setBpm(state.clock, Math.round(Math.max(20, Math.min(300, 60000 / avg))), now); // BPM ganzzahlig
      break;
    }
    case 'bpm': { const v = Number(msg.value); if (!Number.isFinite(v) || v <= 0) return; Engine.setBpm(state.clock, Math.round(Math.max(20, Math.min(300, v))), now); break; }
    case 'bpmScale': { const f = msg.factor === 2 ? 2 : msg.factor === 0.5 ? 0.5 : 0; if (!f) return; Engine.setBpm(state.clock, Math.round(Math.max(20, Math.min(300, state.clock.bpm * f))), now); break; }
    case 'pluginHold': setPluginHold(String(msg.id), String(msg.clip), !!msg.on, client); return; // DMX-Clip: kein neuer Zustand nötig
    case 'start': state.clock.anchor = now; state.clock.downbeat = (state.clock.downbeat || 0) + 1; break;
    // ab hier: Effekt anpassen (nur wenn am Computer erlaubt)
    case 'xfade': if (!config.remote.edit) return; state.xfade = Math.max(0, Math.min(Engine.XFADE_MAX, Math.round((Number(msg.value) || 0) * 10) / 10)); break;
    case 'param': {
      if (!config.remote.edit) return;
      const v = remoteParam(state.effect, msg.key, msg.value);
      if (v === undefined) return;
      (state.effectParams[state.effect] = state.effectParams[state.effect] || {})[msg.key] = v;
      break;
    }
    default: return;
  }
  broadcast({ type: 'state', state }); // an alle, auch ans Handy selbst
  scheduleSave();
}
// Wert vom Handy prüfen: nur Regler, die der laufende Effekt wirklich hat, und nur gültige Werte
function remoteParam(effect, key, value) {
  const def = Engine.EFFECTS[effect];
  if (!def || typeof key !== 'string') return undefined;
  if (key === 'sync') return Engine.canSync(effect) ? !!value : undefined;
  if (key === 'mult') return Engine.canSync(effect) && Engine.MULTS.includes(Number(value)) ? Number(value) : undefined;
  if (!Object.prototype.hasOwnProperty.call(def.params, key)) return undefined;
  const pd = Engine.PARAMS[key], hex = (c) => typeof c === 'string' && /^#[0-9a-f]{6}$/i.test(c);
  if (pd.type === 'color') return hex(value) ? value.toLowerCase() : undefined;
  if (pd.type === 'colors') return Array.isArray(value) && value.length >= pd.min && value.length <= pd.max && value.every(hex) ? value.map((c) => c.toLowerCase()) : undefined;
  if (pd.type === 'choice') return pd.options.some(([o]) => o === value) ? value : undefined;
  const n = Number(value);
  if (!Number.isFinite(n)) return undefined;
  const c = Math.max(pd.min, Math.min(pd.max, n));
  return pd.int ? Math.round(c) : c;
}
const BACKUP_KEEP = 40;
const ARTNET_PORT = 6454;

// ---------- Projekt ----------
function loadProject() {
  try { return Engine.normalizeState(JSON.parse(fs.readFileSync(PROJECT_FILE, 'utf8'))); }
  catch { return Engine.defaultState(); }
}

let state = loadProject();
let map = Engine.buildMap(state);
let identifyId = null;
let saveTimer = null;
let flash = null, flashOwner = null; // gerade gedrücktes Flash-Preset (wird nicht gespeichert)

function scheduleSave() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    const tmp = PROJECT_FILE + '.tmp';
    fs.writeFile(tmp, JSON.stringify(state, null, 2), (err) => {
      if (err) return console.error('Speichern fehlgeschlagen:', err.message);
      fs.rename(tmp, PROJECT_FILE, () => {});
    });
  }, 500);
}

// ---------- Benannte Projekte ----------
const safeName = (n) => String(n || '').replace(/[\/\\:*?"<>|\x00-\x1f]/g, '').replace(/\s+/g, ' ').trim().slice(0, 60);
const projectFile = (name) => path.join(PROJECTS_DIR, name + PROJECT_EXT);
function listProjects() {
  try {
    return fs.readdirSync(PROJECTS_DIR).filter((n) => n.endsWith(PROJECT_EXT))
      .map((n) => ({ name: n.slice(0, -PROJECT_EXT.length), mtime: fs.statSync(path.join(PROJECTS_DIR, n)).mtimeMs }))
      .sort((a, b) => b.mtime - a.mtime);
  } catch { return []; }
}
function applyNewState(next) {
  state = next;
  map = Engine.buildMap(state);
  flash = null; flashOwner = null; identifyId = null;
  broadcast({ type: 'flash', flash: null });
  broadcast({ type: 'identify', id: null });
  broadcast({ type: 'state', state });
  scheduleSave();
}

// ---------- Sicherungen ----------
// Beim Start und danach alle 10 Minuten (nur wenn sich etwas geändert hat) eine Kopie in den Ordner "sicherungen"
let lastBackup = '';
const stamp = (d = new Date()) => {
  const z = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${z(d.getMonth() + 1)}-${z(d.getDate())}_${z(d.getHours())}-${z(d.getMinutes())}-${z(d.getSeconds())}`;
};
function listBackups() {
  try {
    return fs.readdirSync(BACKUP_DIR).filter((n) => /^projekt-[\w-]+\.json$/.test(n)).sort().reverse()
      .map((name) => ({ name, size: fs.statSync(path.join(BACKUP_DIR, name)).size }));
  } catch { return []; }
}
function backupNow(force) {
  const json = JSON.stringify(state, null, 2);
  if (!force && json === lastBackup) return null;
  try {
    fs.mkdirSync(BACKUP_DIR, { recursive: true });
    const name = `projekt-${stamp()}.json`;
    fs.writeFileSync(path.join(BACKUP_DIR, name), json);
    lastBackup = json;
    for (const old of listBackups().slice(BACKUP_KEEP)) fs.unlinkSync(path.join(BACKUP_DIR, old.name));
    return name;
  } catch (err) { console.error('Sicherung fehlgeschlagen:', err.message); return null; }
}
if (fs.existsSync(PROJECT_FILE)) backupNow();
setInterval(() => { if (backupNow()) broadcast({ type: 'backups', list: listBackups() }); }, 10 * 60 * 1000);

// ---------- Art-Net ----------
// Port 6454 wird auch zum Empfangen gebraucht (Antworten der Decoder auf die Suche)
const udp = dgram.createSocket({ type: 'udp4', reuseAddr: true });
let canDiscover = true;
udp.on('error', (err) => {
  if (!udp.bound) {
    // Port belegt (z. B. läuft QLC+): senden geht trotzdem, nur die Suche nicht
    canDiscover = false;
    console.error(`Port ${ARTNET_PORT} ist belegt – Senden funktioniert, die Decoder-Suche nicht.`);
    udp.bind(() => { udp.bound = true; udp.setBroadcast(true); });
  } else console.error('Art-Net:', err.message);
});
udp.bind(ARTNET_PORT, () => { udp.bound = true; udp.setBroadcast(true); });

// Decoder suchen: ArtPoll an alle, ArtPollReply einsammeln
let discovery = null;
udp.on('message', (buf, rinfo) => {
  if (!discovery || buf.length < 207 || buf.toString('ascii', 0, 8) !== 'Art-Net\0' || buf.readUInt16LE(8) !== 0x2100) return;
  const str = (a, b) => buf.toString('latin1', a, b).replace(/\0.*$/s, '').trim();
  const ip = [buf[10], buf[11], buf[12], buf[13]].join('.');
  const mac = [...buf.subarray(201, 207)].map((x) => x.toString(16).padStart(2, '0')).join(':');
  const net = buf[18] & 0x7f, sub = buf[19] & 0x0f, ports = Math.min(4, buf.readUInt16BE(172));
  const universes = [];
  for (let i = 0; i < ports; i++) if (buf[174 + i] & 0x80) universes.push((net << 8) | (sub << 4) | (buf[190 + i] & 0x0f));
  // Antworten von diesem Mac selbst (z. B. QLC+ läuft im Hintergrund) sind kein Decoder
  const own = new Set(['127.0.0.1', ...interfaces().map((i) => i.address)]);
  if (own.has(rinfo.address) || own.has(ip)) { discovery.ownReply = true; return; }
  const key = ip + '/' + mac;
  const old = discovery.nodes.get(key);
  discovery.nodes.set(key, { ip: ip === '0.0.0.0' ? rinfo.address : ip, mac, short: str(26, 44), long: str(44, 108),
    universes: [...new Set([...(old ? old.universes : []), ...universes])].sort((a, b) => a - b) });
});
function broadcastAddresses() {
  const list = new Set(['255.255.255.255']);
  for (const a of interfaces()) {
    const ip = a.address.split('.').map(Number), mask = a.netmask.split('.').map(Number);
    list.add(ip.map((n, i) => (n & mask[i]) | (~mask[i] & 255)).join('.'));
  }
  return [...list];
}
function discover(client) {
  if (!canDiscover) return send(client, { type: 'artnetNodes', ok: false, nodes: [] });
  if (!discovery) {
    discovery = { nodes: new Map(), clients: new Set() };
    const poll = Buffer.alloc(14);
    poll.write('Art-Net\0', 0, 'ascii');
    poll.writeUInt16LE(0x2000, 8);
    poll.writeUInt16BE(14, 10);
    poll[12] = 0; poll[13] = 0;
    const shoot = () => { for (const addr of broadcastAddresses()) udp.send(poll, ARTNET_PORT, addr, () => {}); };
    shoot(); setTimeout(shoot, 500);
    setTimeout(() => {
      const nodes = [...discovery.nodes.values()];
      for (const c of discovery.clients) send(c, { type: 'artnetNodes', ok: true, nodes, ownReply: !!discovery.ownReply });
      discovery = null;
    }, 2000);
  }
  discovery.clients.add(client);
}

const stats = { packets: 0, lastError: null, lastErrorAt: 0, universes: 0, frames: 0 };
let sequence = 0;
// zuletzt gesendetes Bild (je Universum) – zum Erkennen, ob sich etwas geändert hat
const KEEPALIVE_MS = 900;
let lastFrame = new Map(), lastSentAt = 0;
function sameFrame(unis) {
  if (unis.size !== lastFrame.size) return false;
  for (const [u, data] of unis) {
    const prev = lastFrame.get(u);
    if (!prev || Buffer.compare(Buffer.from(data.buffer, data.byteOffset, 512), prev) !== 0) return false;
  }
  return true;
}
function rememberFrame(unis) {
  lastFrame = new Map([...unis].map(([u, data]) => [u, Buffer.from(Buffer.from(data.buffer, data.byteOffset, 512))]));
}

function artDmx(universe, data, seq) {
  const buf = Buffer.alloc(18 + 512);
  buf.write('Art-Net\0', 0, 'ascii');
  buf.writeUInt16LE(0x5000, 8);   // OpCode ArtDmx
  buf.writeUInt16BE(14, 10);      // Protokollversion
  buf[12] = seq;
  buf[13] = 0;
  buf[14] = universe & 0xff;        // SubUni
  buf[15] = (universe >> 8) & 0x7f; // Net
  buf.writeUInt16BE(512, 16);
  Buffer.from(data.buffer, data.byteOffset, 512).copy(buf, 18);
  return buf;
}

// ArtSync: "jetzt alle Universen gleichzeitig ausgeben"
const ARTSYNC = Buffer.alloc(14);
ARTSYNC.write('Art-Net\0', 0, 'ascii');
ARTSYNC.writeUInt16LE(0x5200, 8);
ARTSYNC.writeUInt16BE(14, 10);

const isIPv4 = (ip) => /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.test(ip) && ip.split('.').every((n) => +n <= 255);

function sendFrame(colors) {
  const ip = state.output.ip;
  if (!isIPv4(ip)) { stats.lastError = `Ungültige IP-Adresse: "${ip}"`; stats.lastErrorAt = Date.now(); return; }
  const unis = Engine.toUniverses(state, map, colors);
  for (const p of plugins) for (const fn of p.universes) pluginCall(p, 'Art-Net', () => fn(unis, pluginFrameData(p, pluginCols)));
  // Steht das Bild still (Blackout, Master 0, ruhige Farbe), nicht 40-mal pro Sekunde dasselbe schicken,
  // sondern nur noch ca. jede Sekunde zur Bestätigung (wie es Art-Net vorsieht). Weniger Datenverkehr =
  // weniger Gelegenheiten für Störungen auf der Datenleitung und im WLAN.
  const now = Date.now();
  stats.frames++; stats.universes = unis.size;
  if (sameFrame(unis) && now - lastSentAt < KEEPALIVE_MS) return;
  rememberFrame(unis); lastSentAt = now;
  sequence = (sequence % 255) + 1;
  // "An alle" (255.255.255.255) schickt macOS oft nur übers WLAN raus. Deshalb zusätzlich an die
  // Broadcast-Adresse jedes Netzwerkanschlusses senden – so kommt es auch über das LAN-Kabel beim Decoder an.
  const targets = ip === '255.255.255.255' ? broadcastAddresses() : [ip];
  const out = (pkt) => {
    for (const addr of targets) {
      udp.send(pkt, ARTNET_PORT, addr, (err) => {
        if (err) { stats.lastError = err.message; stats.lastErrorAt = Date.now(); netEvent(`Senden an ${addr} fehlgeschlagen: ${err.code || err.message}`, 'send:' + addr); }
        else stats.packets++;
      });
    }
  };
  const pkts = [...unis].map(([u, data]) => artDmx(u, data, sequence));
  if (state.output.artsync) pkts.push(ARTSYNC);
  if (!state.output.spread) { pkts.forEach(out); return; }
  // Pakete verteilen: kleine Pausen zwischen den Universen, damit einfache Decoder nicht überlaufen
  const gap = Math.max(1, Math.min(4, Math.floor(1000 / state.output.fps / (pkts.length + 1))));
  pkts.forEach((pkt, i) => (i ? setTimeout(() => out(pkt), i * gap) : out(pkt)));
}

// ---------- Render-Schleife ----------
const renderer = new Engine.Renderer();
let lastTick = process.hrtime.bigint();

// Ruckler messen: kam ein Bild deutlich zu spät, wird das gemerkt (Anzeige in den Einstellungen)
const hiccups = [];
let nextTickAt = 0;
function tick() {
  const hr = process.hrtime.bigint();
  const gapMs = Number(hr - lastTick) / 1e6;
  const dt = Math.min(0.2, gapMs / 1000);
  lastTick = hr;
  const interval = 1000 / state.output.fps;
  // schon ab knapp dem doppelten Abstand melden (bei 40 fps: über 45 ms) – das sieht man an den LEDs bereits
  if (gapMs > interval * 1.8 && gapMs > interval + 12) { hiccups.push({ at: Date.now(), gap: Math.round(gapMs) }); if (hiccups.length > 200) hiccups.shift(); }
  const now = Date.now();
  // Pool läuft automatisch durch: der Server schaltet weiter (funktioniert auch, wenn der Browser im Hintergrund ist)
  if (Engine.autoAdvance(state, now)) {
    // nur den Live-Teil schicken – so werden Änderungen, die gerade im Browser passieren, nicht überschrieben
    broadcast({ type: 'live', patch: Engine.livePatch(state) });
    scheduleSave();
  }
  const colors = renderer.stepFlash(state, map, dt, identifyId, now, flash);
  pluginFrame(colors);
  if (state.output.enabled && (state.fixtures.length || map.items.length)) sendFrame(colors);
  // genauer Takt: feste Zeitpunkte statt "immer X ms warten" – so summieren sich Verzögerungen nicht auf
  const ms = Number(process.hrtime.bigint()) / 1e6;
  nextTickAt = nextTickAt && nextTickAt + interval > ms - interval * 2 ? nextTickAt + interval : ms + interval;
  setTimeout(tick, Math.max(0, nextTickAt - ms));
}

// ---------- WebSocket (minimal, ohne Zusatzpakete) ----------
const clients = new Set();

function wsFrame(text) {
  const payload = Buffer.from(text);
  let header;
  if (payload.length < 126) header = Buffer.from([0x81, payload.length]);
  else if (payload.length < 65536) { header = Buffer.alloc(4); header[0] = 0x81; header[1] = 126; header.writeUInt16BE(payload.length, 2); }
  else { header = Buffer.alloc(10); header[0] = 0x81; header[1] = 127; header.writeBigUInt64BE(BigInt(payload.length), 2); }
  return Buffer.concat([header, payload]);
}

function send(client, msg) {
  if (!client.destroyed) client.write(wsFrame(JSON.stringify(msg)));
}

function broadcast(msg, except) {
  for (const c of clients) if (c !== except) send(c, msg);
}

function handleMessage(client, text) {
  let msg;
  try { msg = JSON.parse(text); } catch { return; }
  if (client.role === 'remote') return handleRemote(client, msg); // das Handy darf nur Fernbedienungs-Befehle
  if (msg.type === 'remote' || (msg.type === 'flash' && msg.id)) return handleRemote(client, msg);
  // Wie ein Programm: Twilight-Fenster meldet sich an / wird geschlossen / „Beenden“ im Menü
  if (client.role === 'full' && msg.type === 'hello') { client.isApp = true; clearTimeout(quitTimer); return; }
  if (client.role === 'full' && msg.type === 'bye') { client.isApp = false; return scheduleQuit(); }
  if (client.role === 'full' && msg.type === 'quit') { console.log('\n  Twilight wurde über das Menü beendet.\n'); return shutdown(); }
  if (msg.type === 'remoteConfig') {
    if (msg.set) {
      const pin = String(msg.set.pin ?? config.remote.pin).replace(/\D/g, '').slice(0, 8);
      config.remote = { enabled: (msg.set.enabled ?? config.remote.enabled) && pin.length >= 4, pin, edit: msg.set.edit ?? config.remote.edit };
      config.remote.enabled = !!config.remote.enabled; config.remote.edit = !!config.remote.edit;
      for (const c of clients) if (c.role === 'remote') send(c, { type: 'remoteConfig', enabled: true, edit: config.remote.edit });
      saveConfig();
      // Fernbedienung aus: verbundene Handys trennen
      if (!config.remote.enabled) for (const c of clients) if (c.role === 'remote') c.end();
    }
    // nur an Geräte am Computer selbst – der PIN geht nie ans Handy
    for (const c of clients) if (c.role === 'full') send(c, { type: 'remoteConfig', ...config.remote, port: PORT });
    return;
  }
  if (msg.type === 'state') {
    const incoming = Engine.normalizeState(msg.state);
    // Hat der Server inzwischen selbst weitergeschaltet, behält er seinen neueren Live-Stand
    if (state.live && incoming.live.seq < state.live.seq) {
      Engine.applyLivePatch(incoming, Engine.livePatch(state));
      send(client, { type: 'live', patch: Engine.livePatch(incoming) });
    }
    state = incoming;
    map = Engine.buildMap(state);
    if (identifyId && !state.fixtures.some((f) => f.id === String(identifyId).split('#')[0])) identifyId = null;
    broadcast({ type: 'state', state }, client);
    scheduleSave();
  } else if (msg.type === 'pluginHold') {
    setPluginHold(String(msg.id), String(msg.clip), !!msg.on, client);
  } else if (msg.type === 'plugin') {
    const p = plugins.find((x) => x.id === msg.id);
    if (!p) return;
    const reply = (data) => send(client, { type: 'plugin', id: p.id, data });
    for (const fn of p.message) pluginCall(p, 'Nachricht', () => fn(msg.data, reply));
  } else if (msg.type === 'identify') {
    identifyId = msg.id || null;
    broadcast({ type: 'identify', id: identifyId }, client);
  } else if (msg.type === 'flash') {
    const f = msg.flash;
    flash = f && Engine.EFFECTS[f.effect] ? { id: String(f.id || ''), presetId: f.presetId || null, effect: f.effect, params: f.params || {} } : null;
    flashOwner = flash ? client : null;
    broadcast({ type: 'flash', flash }, client);
  } else if (msg.type === 'discover') {
    discover(client);
  } else if (msg.type === 'backups') {
    send(client, { type: 'backups', list: listBackups() });
  } else if (msg.type === 'backupNow') {
    backupNow(true);
    send(client, { type: 'backups', list: listBackups() });
  } else if (msg.type === 'projects') {
    send(client, { type: 'projects', list: listProjects() });
  } else if (msg.type === 'saveProject') {
    // Speichern / Speichern unter: alles (inkl. Fensteranordnung "ui") in projekte/<Name>.twilight.json
    const name = safeName(msg.name);
    if (!name) return send(client, { type: 'projectError', text: 'Bitte einen Namen eingeben.' });
    state.project = { name, savedSig: typeof msg.sig === 'string' ? msg.sig : null };
    try {
      fs.mkdirSync(PROJECTS_DIR, { recursive: true });
      fs.writeFileSync(projectFile(name), JSON.stringify({ ...state, ui: msg.ui || null }, null, 2));
    } catch (err) { return send(client, { type: 'projectError', text: 'Speichern fehlgeschlagen: ' + err.message }); }
    broadcast({ type: 'state', state }, client);
    send(client, { type: 'projectSaved', name, list: listProjects() });
    scheduleSave();
  } else if (msg.type === 'openProject' || msg.type === 'openData') {
    let data;
    if (msg.type === 'openProject') {
      try { data = JSON.parse(fs.readFileSync(projectFile(safeName(msg.name)), 'utf8')); }
      catch { return send(client, { type: 'projectError', text: `Das Projekt „${msg.name}“ konnte nicht geöffnet werden.` }); }
    } else data = msg.data;
    if (!data || typeof data !== 'object') return send(client, { type: 'projectError', text: 'Die Datei ist kein Twilight-Projekt.' });
    backupNow(); // den Stand davor sichern
    const loaded = Engine.normalizeState(data);
    loaded.live = { poolId: null, presetId: null, history: [], nextAt: null, seq: (state.live.seq || 0) + 1 };
    loaded.transition = null;
    loaded.project = msg.type === 'openProject'
      ? { name: safeName(msg.name), savedSig: (data.project && data.project.savedSig) || null }
      : { name: safeName(msg.name || (data.project && data.project.name)) || 'Importiertes Projekt', savedSig: null };
    applyNewState(loaded);
    send(client, { type: 'projectOpened', name: loaded.project.name, ui: data.ui || null });
  } else if (msg.type === 'newProject') {
    // Neu: leeres Projekt, nur die Art-Net-Ausgabe bleibt (die gehört eher zum Aufbau als zum Projekt)
    backupNow();
    const fresh = Engine.normalizeState({ ...Engine.defaultState(), output: state.output });
    fresh.clock = state.clock;
    fresh.project = { name: 'Unbenannt', savedSig: null };
    fresh.live = { poolId: null, presetId: null, history: [], nextAt: null, seq: (state.live.seq || 0) + 1 };
    applyNewState(fresh);
    send(client, { type: 'projectOpened', name: fresh.project.name, ui: null });
  } else if (msg.type === 'deleteProject') {
    try { fs.unlinkSync(projectFile(safeName(msg.name))); } catch {}
    send(client, { type: 'projects', list: listProjects() });
  } else if (msg.type === 'restoreBackup') {
    const name = String(msg.name || '');
    if (!/^projekt-[\w-]+\.json$/.test(name)) return;
    let loaded;
    try { loaded = Engine.normalizeState(JSON.parse(fs.readFileSync(path.join(BACKUP_DIR, name), 'utf8'))); }
    catch { return send(client, { type: 'backupError', name }); }
    backupNow(); // den Stand davor auch sichern
    loaded.live = { ...state.live, presetId: null, poolId: null, seq: (state.live.seq || 0) + 1 };
    state = loaded;
    map = Engine.buildMap(state);
    broadcast({ type: 'state', state });
    broadcast({ type: 'backups', list: listBackups() });
    scheduleSave();
  }
}

function acceptWebSocket(req, socket) {
  // Nur Verbindungen von der eigenen Seite zulassen (keine fremden Webseiten)
  const origin = req.headers.origin;
  if (origin && new URL(origin).host !== req.headers.host) return socket.destroy();

  const accept = crypto.createHash('sha1')
    .update(req.headers['sec-websocket-key'] + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
  socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n'
    + `Sec-WebSocket-Accept: ${accept}\r\n\r\n`);
  socket.setNoDelay(true);
  // Geräte im WLAN (Handy) nur mit eingeschalteter Fernbedienung und richtigem PIN
  socket.role = isLocal(req.socket.remoteAddress) ? 'full' : 'remote';
  if (socket.role === 'remote') {
    const pin = new URL(req.url, 'http://x').searchParams.get('pin') || '';
    if (!remoteReady() || pin !== config.remote.pin) {
      socket.write(wsFrame(JSON.stringify({ type: 'auth', ok: false, reason: remoteReady() ? 'pin' : 'off' })));
      return setTimeout(() => socket.end(), 100);
    }
    socket.write(wsFrame(JSON.stringify({ type: 'auth', ok: true })));
  }
  clients.add(socket);

  let buf = Buffer.alloc(0);
  let fragments = [];
  socket.on('data', (chunk) => {
    buf = Buffer.concat([buf, chunk]);
    while (buf.length >= 2) {
      const fin = buf[0] & 0x80, op = buf[0] & 0x0f, masked = buf[1] & 0x80;
      let len = buf[1] & 0x7f, off = 2;
      if (len === 126) { if (buf.length < 4) return; len = buf.readUInt16BE(2); off = 4; }
      else if (len === 127) { if (buf.length < 10) return; len = Number(buf.readBigUInt64BE(2)); off = 10; }
      const maskLen = masked ? 4 : 0;
      if (buf.length < off + maskLen + len) return;
      const payload = Buffer.from(buf.subarray(off + maskLen, off + maskLen + len));
      if (masked) for (let i = 0; i < payload.length; i++) payload[i] ^= buf[off + (i & 3)];
      buf = buf.subarray(off + maskLen + len);

      if (op === 0x8) {
        // 1001 = „Seite geht weg“: Fenster/Tab geschlossen oder neu geladen
        if (socket.isApp && payload.length >= 2 && payload.readUInt16BE(0) === 1001) { socket.isApp = false; scheduleQuit(); }
        socket.end(Buffer.from([0x88, 0])); return;
      }
      if (op === 0x9) { socket.write(Buffer.concat([Buffer.from([0x8a, payload.length]), payload])); continue; }
      if (op === 0x1 || op === 0x2 || op === 0x0) {
        fragments.push(payload);
        if (fin) { handleMessage(socket, Buffer.concat(fragments).toString('utf8')); fragments = []; }
      }
    }
  });
  const drop = () => {
    clients.delete(socket);
    // Browser weg, während ein Flash gedrückt war: Flash beenden, damit nichts hängen bleibt
    if (flashOwner === socket) { flash = null; flashOwner = null; broadcast({ type: 'flash', flash: null }); }
    dropClientHolds(socket); // Fenster/Handy weg: seine DMX-Clips sofort aus
  };
  socket.on('close', drop);
  socket.on('error', drop);

  send(socket, { type: 'state', state });
  send(socket, { type: 'identify', id: identifyId });
  send(socket, { type: 'flash', flash });
  send(socket, { type: 'backups', list: listBackups() });
  send(socket, { type: 'remoteConfig', ...(socket.role === 'full' ? config.remote : { enabled: true, edit: config.remote.edit }), port: PORT, version: VERSION });
  send(socket, statusMessage());
}

// ---------- Status ----------
function interfaces() {
  const list = [];
  for (const [name, addrs] of Object.entries(os.networkInterfaces())) {
    for (const a of addrs || []) if (a.family === 'IPv4' && !a.internal) list.push({ name, address: a.address, netmask: a.netmask });
  }
  return list;
}

// ---------- Netzwerk-Protokoll ----------
// Merkt sich, wenn ein Netzwerkanschluss verschwindet/wiederkommt oder Pakete nicht rausgehen (Fehlersuche bei Aussetzern)
const netLog = [];
const netQuiet = new Map(); // gleiche Meldung nicht im Sekundentakt wiederholen
function netEvent(text, key) {
  const now = Date.now();
  if (key && now - (netQuiet.get(key) || 0) < 5000) { netQuiet.set(key, now); return; }
  if (key) netQuiet.set(key, now);
  netLog.push({ at: now, text });
  if (netLog.length > 50) netLog.shift();
  console.log(`  [${new Date(now).toLocaleTimeString('de-DE')}] ${text}`);
}
let lastIfaces = new Map(interfaces().map((i) => [i.name, i.address]));
setInterval(() => {
  const cur = new Map(interfaces().map((i) => [i.name, i.address]));
  for (const [name, addr] of lastIfaces) if (cur.get(name) !== addr) netEvent(`Netzwerk ${name} (${addr}) getrennt`);
  for (const [name, addr] of cur) if (lastIfaces.get(name) !== addr) netEvent(`Netzwerk ${name} (${addr}) wieder da`);
  lastIfaces = cur;
}, 1000); // einmal pro Sekunde reicht – das Abfragen der Netzwerkanschlüsse kostet jedes Mal etwas Zeit

let lastStatusAt = Date.now();
function statusMessage() {
  const now = Date.now(), secs = Math.max(0.001, (now - lastStatusAt) / 1000);
  const msg = {
    type: 'status',
    sending: state.output.enabled && state.fixtures.length > 0 && (stats.packets > 0 || now - lastSentAt < 2000),
    fps: Math.round(stats.frames / secs),
    universes: stats.universes,
    ip: state.output.ip,
    error: stats.lastError && now - stats.lastErrorAt < 3000 ? stats.lastError : null,
    interfaces: interfaces(),
    remoteClients: [...clients].filter((c) => c.role === 'remote').length,
    port: PORT,
    netLog: netLog.filter((e) => now - e.at < 30 * 60000).slice(-8),
    hiccups: hiccups.filter((h) => now - h.at < 60000).length,
    maxGap: Math.max(0, ...hiccups.filter((h) => now - h.at < 60000).map((h) => h.gap)),
    plugins: plugins.map((p) => ({ id: p.id, name: p.name, status: p.status })),
  };
  stats.packets = 0; stats.frames = 0; lastStatusAt = now;
  return msg;
}
setInterval(() => broadcast(statusMessage()), 1000);

// ---------- HTTP ----------
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon',
};

const server = http.createServer((req, res) => {
  let pathname;
  try { pathname = decodeURIComponent(new URL(req.url, 'http://localhost').pathname); } catch { pathname = '/'; }
  if (!isLocal(req.socket.remoteAddress)) {
    // Handy & Co.: nur die Fernbedienung, und nur wenn sie eingeschaltet ist
    if (!remoteReady()) {
      res.writeHead(403, { 'Content-Type': 'text/html; charset=utf-8' });
      return res.end('<meta name="viewport" content="width=device-width"><body style="font:16px -apple-system,sans-serif;background:#111;color:#ddd;padding:24px">'
        + '<h2>Twilight</h2><p>Die Handy-Fernbedienung ist ausgeschaltet.</p><p>Am Computer im Menü Ausgabe → „Handy-Fernbedienung“ einschalten und einen PIN festlegen.</p>');
    }
    if (pathname === '/' || pathname === '/remote') pathname = '/remote.html';
    if (!['/remote.html', '/remote.js', '/engine.js', '/remote-icon.png'].includes(pathname) && !/^\/plugins\/[a-z0-9-]{1,40}\/shared\.js$/.test(pathname)) { res.writeHead(403); return res.end(); }
  }
  // Twilight-Fenster wird geschlossen (sendBeacon aus dem Browser): gleich prüfen, ob noch eines offen ist, sonst beenden
  if (pathname === '/api/bye' && req.method === 'POST') {
    const origin = req.headers.origin;
    if (!origin || new URL(origin).host === req.headers.host) scheduleQuit();
    res.writeHead(204); return res.end();
  }
  if (pathname === '/') pathname = '/index.html';
  if (pathname === '/remote') pathname = '/remote.html';
  // Plug-ins: nur ihre shared.js wird an den Browser ausgeliefert
  const pm = /^\/plugins\/([a-z0-9-]{1,40})\/shared\.js$/.exec(pathname);
  if (pm) {
    const p = plugins.find((x) => x.id === pm[1] && x.hasShared);
    if (!p) { res.writeHead(404); return res.end(); }
    return fs.readFile(path.join(p.dir, 'shared.js'), (err, data) => {
      if (err) { res.writeHead(404); return res.end(); }
      res.writeHead(200, { 'Content-Type': MIME['.js'], 'Cache-Control': 'no-store' });
      res.end(data);
    });
  }
  if ((pathname === '/index.html' || pathname === '/remote.html') && plugins.some((p) => p.hasShared)) {
    const main = pathname === '/index.html' ? 'app.js' : 'remote.js';
    return fs.readFile(path.join(PUBLIC_DIR, pathname), 'utf8', (err, html) => {
      if (err) { res.writeHead(404); return res.end('Nicht gefunden'); }
      const tags = plugins.filter((p) => p.hasShared).map((p) => `<script src="plugins/${p.id}/shared.js"></script>`).join('\n  ');
      res.writeHead(200, { 'Content-Type': MIME['.html'], 'Cache-Control': 'no-store' });
      res.end(html.replace(`<script src="${main}"></script>`, `${tags}\n  <script src="${main}"></script>`));
    });
  }
  const file = path.join(PUBLIC_DIR, path.normalize(pathname));
  if (!file.startsWith(PUBLIC_DIR + path.sep)) { res.writeHead(403); return res.end(); }
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404); return res.end('Nicht gefunden'); }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
    res.end(data);
  });
});

server.on('upgrade', (req, socket) => {
  if (!/^\/ws(\?|$)/.test(req.url) || String(req.headers.upgrade).toLowerCase() !== 'websocket') return socket.destroy();
  acceptWebSocket(req, socket);
});

server.on('error', (err) => {
  if (err.code === 'EADDRINUSE') console.error(`\nPort ${PORT} ist schon belegt – läuft Twilight vielleicht schon in einem anderen Fenster?\n`);
  else console.error(err);
  process.exit(1);
});

server.listen(PORT, HOST, () => {
  console.log(`\n  Twilight v${VERSION} läuft!`);
  console.log(`  Öffne im Browser:  http://localhost:${PORT}`);
  console.log(`  Art-Net-Ziel:      ${state.output.ip}`);
  console.log('  Beenden: Twilight-Fenster im Browser schließen (oder Ctrl+C)\n');
  tick();
});

// Fenster geschlossen: kurz warten (ein Neuladen meldet sich sofort wieder an), dann beenden –
// außer es ist noch ein anderes Twilight-Fenster offen
let quitTimer = null;
function scheduleQuit() {
  clearTimeout(quitTimer);
  quitTimer = setTimeout(() => {
    if ([...clients].some((c) => c.isApp)) return;
    console.log('\n  Twilight-Fenster geschlossen – Twilight wird beendet. Dieses Fenster kannst du schließen.\n');
    shutdown();
  }, 4000);
}

// Beim Beenden alle LEDs ausschalten
let shuttingDown = false;
function shutdown() {
  if (shuttingDown) return;
  shuttingDown = true;
  const wasBlackout = state.blackout;
  state.blackout = true;
  pluginHolds.clear(); // Strobo und Nebel sofort aus
  const colors = renderer.step(state, map, 0, null, Date.now());
  pluginFrame(colors);
  if (state.output.enabled && (state.fixtures.length || map.items.length)) sendFrame(colors);
  for (const p of plugins) for (const fn of p.stop) pluginCall(p, 'Beenden', fn);
  clearTimeout(saveTimer);
  state.blackout = wasBlackout;
  backupNow();
  try { fs.writeFileSync(PROJECT_FILE, JSON.stringify(state, null, 2)); } catch {}
  setTimeout(() => process.exit(0), 150);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
