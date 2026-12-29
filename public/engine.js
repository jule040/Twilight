// Twilight – Effekt-Engine
// Wird sowohl im Browser (Vorschau) als auch im Server (Art-Net-Ausgabe) benutzt.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.Engine = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const ORDERS = ['RGB', 'RBG', 'GRB', 'GBR', 'BRG', 'BGR'];
  const MULTS = [0.25, 0.5, 1, 2, 4];
  const TAU = Math.PI * 2;

  // ---------- Hilfsfunktionen ----------
  const clamp = (v, a = 0, b = 1) => (v < a ? a : v > b ? b : v);
  const fract = (v) => v - Math.floor(v);
  const smooth = (v) => v * v * (3 - 2 * v);
  const hash = (n) => fract(Math.sin(n * 12.9898 + 4.1414) * 43758.5453);
  const hash2 = (x, y) => fract(Math.sin(x * 127.1 + y * 311.7) * 43758.5453);

  function noise(x, y) {
    const ix = Math.floor(x), iy = Math.floor(y);
    const fx = x - ix, fy = y - iy;
    const ux = smooth(fx), uy = smooth(fy);
    const a = hash2(ix, iy), b = hash2(ix + 1, iy), c = hash2(ix, iy + 1), d = hash2(ix + 1, iy + 1);
    return a + (b - a) * ux + (c - a) * uy + (a - b - c + d) * ux * uy;
  }

  function fbm(x, y) {
    let v = 0, amp = 0.5;
    for (let i = 0; i < 4; i++) { v += amp * noise(x, y); x *= 2; y *= 2; amp *= 0.5; }
    return v / 0.9375;
  }

  function hsv(h, s, v, o) {
    const i = Math.floor(h * 6), f = h * 6 - i;
    const p = v * (1 - s), q = v * (1 - f * s), t = v * (1 - (1 - f) * s);
    switch (((i % 6) + 6) % 6) {
      case 0: o[0] = v; o[1] = t; o[2] = p; break;
      case 1: o[0] = q; o[1] = v; o[2] = p; break;
      case 2: o[0] = p; o[1] = v; o[2] = t; break;
      case 3: o[0] = p; o[1] = q; o[2] = v; break;
      case 4: o[0] = t; o[1] = p; o[2] = v; break;
      default: o[0] = v; o[1] = p; o[2] = q;
    }
  }

  function hexToRgb(hex) {
    const m = /^#?([0-9a-f]{6})$/i.exec(String(hex || ''));
    if (!m) return [0, 0, 0];
    const n = parseInt(m[1], 16);
    return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
  }

  function mix(a, b, t, o) {
    o[0] = a[0] + (b[0] - a[0]) * t;
    o[1] = a[1] + (b[1] - a[1]) * t;
    o[2] = a[2] + (b[2] - a[2]) * t;
  }

  // ---------- Parameter ----------
  const PARAMS = {
    speed:      { label: 'Tempo', min: 0, max: 4, step: 0.01 },
    size:       { label: 'Größe', min: 0.1, max: 4, step: 0.01 },
    angle:      { label: 'Richtung', min: 0, max: 360, step: 1, unit: '°', snapTo: 45 },
    width:      { label: 'Breite', min: 0.02, max: 1, step: 0.01 },
    density:    { label: 'Dichte', min: 0.02, max: 1, step: 0.01 },
    saturation: { label: 'Sättigung', min: 0, max: 1, step: 0.01 },
    softness:   { label: 'Weichheit', min: 0, max: 1, step: 0.01 },
    pulse:      { label: 'Pulsieren', min: 0, max: 1, step: 0.01 },
    hueShift:   { label: 'Farbton', min: 0, max: 360, step: 1, unit: '°' },
    hueRange:   { label: 'Farbumfang', min: 0.05, max: 1, step: 0.01 },
    cx:         { label: 'Mitte X', min: 0, max: 1, step: 0.01 },
    cy:         { label: 'Mitte Y', min: 0, max: 1, step: 0.01 },
    count:      { label: 'Anzahl', min: 1, max: 8, step: 1, int: true },
    fade:       { label: 'Nachleuchten', min: 0, max: 1, step: 0.01 },
    style:      { label: 'Form', type: 'choice', options: [['linear', 'Linear'], ['radial', 'Kreis'], ['conic', 'Drehung']] },
    motion:     { label: 'Bewegung', type: 'choice', options: [['loop', 'Durchlauf'], ['bounce', 'Hin und her']] },
    flow:       { label: 'Laufrichtung', type: 'choice', options: [['fwd', 'Vor'], ['bwd', 'Zurück'], ['pingpong', 'Hin & her']] },
    ring:       { label: 'Laufrichtung', type: 'choice', options: [['out', 'Nach außen'], ['in', 'Nach innen']] },
    side:       { label: 'Laufrichtung', type: 'choice', options: [['up', 'Nach oben'], ['down', 'Nach unten'], ['left', 'Nach links'], ['right', 'Nach rechts']] },
    path:       { label: 'Bahn', type: 'choice', options: [['lissajous', 'Schleife'], ['circle', 'Kreis'], ['random', 'Zufall']] },
    palette:    { label: 'Farben', type: 'choice', options: [['fire', 'Feuer'], ['gas', 'Gasflamme'], ['toxic', 'Gift'], ['neon', 'Neon']] },
    colorMode:  { label: 'Farbmodus', type: 'choice', options: [['single', 'Einfarbig'], ['rainbow', 'Bunt'], ['palette', 'Eigene']] },
    strobeMode: { label: 'Blitzt', type: 'choice', options: [['all', 'Alles'], ['pixels', 'Pixel'], ['strips', 'Streifen']] },
    unit:       { label: 'Schritte', type: 'choice', options: [['strip', 'Streifen'], ['segment', 'Abschnitte']] },
    order:      { label: 'Reihenfolge', type: 'choice', options: [['fwd', 'Vorwärts'], ['bwd', 'Rückwärts'], ['pingpong', 'Hin und her'], ['random', 'Zufällig']] },
    plasmaMode: { label: 'Farben', type: 'choice', options: [['rainbow', 'Regenbogen'], ['palette', 'Palette']] },
    colors:     { label: 'Farben', type: 'colors', min: 2, max: 8 },
    stripMode:  { label: 'Streifen', type: 'choice', options: [['same', 'Gleich'], ['offset', 'Versetzt'], ['alternate', 'Gegenläufig']] },
    fillMode:   { label: 'Ablauf', type: 'choice', options: [['fillEmpty', 'Füllen & leeren'], ['fill', 'Nur füllen'], ['chase', 'Nachlaufen']] },
    origin:     { label: 'Start', type: 'choice', options: [['start', 'Vom Anfang'], ['end', 'Vom Ende'], ['center', 'Von der Mitte'], ['edges', 'Von außen']] },
    spacing:    { label: 'Abstand', min: 2, max: 16, step: 1, int: true },
    levelColors:{ label: 'Farben', type: 'choice', options: [['vu', 'Pegel'], ['single', 'Einfarbig'], ['rainbow', 'Bunt'], ['palette', 'Eigene Farben']] },
    color1:     { label: 'Farbe 1', type: 'color' },
    color2:     { label: 'Farbe 2', type: 'color' },
  };

  // Zahlen einheitlich anzeigen: Winkel und ganze Zahlen ohne Nachkommastellen, Werte von 0 bis 1 als Prozent,
  // alles andere mit zwei Stellen – immer mit deutschem Komma
  const comma = (x) => String(x).replace('.', ',');
  function fmtParam(pd, v) {
    v = Number(v);
    if (pd.fmt) return pd.fmt(v);
    if (pd.unit) return Math.round(v) + pd.unit;
    if (pd.int) return String(Math.round(v));
    if (pd.max <= 1 && pd.min >= 0) return Math.round(v * 100) + ' %';
    return comma(v.toFixed(2));
  }

  // ---------- Hilfen für Effekte ----------
  // Position entlang des Streifens (0 = Anfang, 1 = Ende) und Versatz je Streifen
  const along = (p) => (p.n > 1 ? p.i / (p.n - 1) : 0);
  function stripPos(p, P) {
    const u = along(p);
    return P.stripMode === 'alternate' && p.f % 2 ? 1 - u : u;
  }
  const stripPhase = (p, P) => (P.stripMode === 'offset' ? p.f * 0.17 : 0);
  // Abstand vom Startpunkt (0..1) je nach "Start"
  function fromOrigin(u, origin) {
    if (origin === 'end') return 1 - u;
    if (origin === 'center') return Math.abs(u - 0.5) * 2;
    if (origin === 'edges') return 1 - Math.abs(u - 0.5) * 2;
    return u;
  }

  const tri = (x) => 1 - Math.abs(2 * fract(x) - 1); // 0 → 1 → 0

  // Laufrichtung: along wächst in Laufrichtung, across quer dazu, h = 0..1 in Laufrichtung
  function sideCoords(p, side) {
    switch (side) {
      case 'down': return [p.ay, p.ax, p.ny];
      case 'left': return [-p.ax, p.ay, 1 - p.nx];
      case 'right': return [p.ax, p.ay, p.nx];
      default: return [-p.ay, p.ax, 1 - p.ny];
    }
  }

  // Koordinate je nach Form: linear (entlang Richtung), Kreis (Abstand zur Mitte), Drehung (Winkel)
  function shapeCoord(p, P) {
    if (P.style === 'radial') return Math.hypot(p.ax, p.ay);
    if (P.style === 'conic') return (Math.atan2(p.ay, p.ax) / TAU) * 2;
    return P.proj(p);
  }

  // Farbton mit Startwert und Umfang (Umfang < 1: pendelt im Bereich statt zu springen)
  const hueIn = (P, phase) => fract(P.hueShift / 360 + (P.hueRange >= 0.999 ? fract(phase) : tri(phase) * P.hueRange));

  // Farbe je nach Farbmodus: Einfarbig (color1), Bunt (Farbton hue) oder Eigene Farben (Farbe Nr. k der Palette)
  function modeColor(P, hue, k, o) {
    if (P.colorMode === 'rainbow') { hsv(fract(hue), 1, 1, o); return o; }
    if (P.colorMode === 'palette' && P.colors && P.colors.length) {
      const n = P.colors.length, c = P.colors[((Math.floor(k) % n) + n) % n];
      o[0] = c[0]; o[1] = c[1]; o[2] = c[2]; return o;
    }
    o[0] = P.color1[0]; o[1] = P.color1[1]; o[2] = P.color1[2]; return o;
  }
  // zufällige, aber feste Nummer (für "jedes Funkeln eine andere Farbe")
  const pick = (x) => Math.floor(hash(x) * 997);
  const SHOW_SINGLE = (g) => g('colorMode') === 'single';
  const SHOW_PAL = (g) => g('colorMode') === 'palette';

  // Eigene Farbpalette weich im Kreis durchlaufen (t = 0..1)
  function paletteAt(cols, t, o) {
    const n = cols.length, x = fract(t) * n, i = Math.floor(x) % n;
    mix(cols[i], cols[(i + 1) % n], smooth(x - Math.floor(x)), o);
  }

  const PALETTES = {
    fire:  (h, o) => { o[0] = clamp(h * 2.2); o[1] = clamp(h * 2.2 - 0.9) * 0.85; o[2] = clamp(h * 3 - 2.4) * 0.5; },
    gas:   (h, o) => { o[0] = clamp(h * 3 - 2.2) * 0.6; o[1] = clamp(h * 2.2 - 0.9) * 0.7; o[2] = clamp(h * 2.2); },
    toxic: (h, o) => { o[0] = clamp(h * 3 - 2.2) * 0.6; o[1] = clamp(h * 2.2); o[2] = clamp(h * 2.2 - 1.2) * 0.5; },
    neon:  (h, o) => { o[0] = clamp(h * 2.2); o[1] = clamp(h * 3 - 2.3) * 0.7; o[2] = clamp(h * 2.2 - 0.5) * 0.9; },
  };

  // ---------- Effekte ----------
  // p: Pixel mit Koordinaten  nx/ny (0..1 im Gesamtbereich), ax/ay (seitenverhältnis-treu, -1..1 auf der langen Achse),
  //    i/n (Position im Streifen), f (Streifen), gid (globaler Index)
  // T: Effekt-Zeit, P: Parameter, o: Ausgabe [r,g,b] 0..1
  // beat: wie weit T pro Beat läuft, wenn der Effekt an der BPM-Clock hängt (Multiplikator 1)
  // labels: eigene Beschriftung einzelner Parameter für diesen Effekt
  const EFFECTS = {
    solid: {
      name: 'Farbe', beat: 1, // ein Puls pro Beat
      params: { colorMode: 'single', color1: '#ff6a00', colors: ['#ff0040', '#0050ff', '#ffffff'], pulse: 0, speed: 1 },
      labels: { color1: 'Farbe' },
      show: { color1: SHOW_SINGLE, colors: SHOW_PAL },
      fn(p, T, P, o) {
        const v = 1 - P.pulse * (0.5 - 0.5 * Math.cos(TAU * T));
        const c = modeColor(P, T * 0.05, T, P.tmp); // eigene Farben: auf jeden Schlag die nächste
        o[0] = c[0] * v; o[1] = c[1] * v; o[2] = c[2] * v;
      },
    },
    rainbow: {
      name: 'Regenbogen', beat: 1, // ein Durchlauf pro Takt
      params: { style: 'linear', speed: 1, angle: 0, size: 1, hueShift: 0, hueRange: 1, saturation: 1 },
      labels: { size: 'Breite' },
      fn(p, T, P, o) { hsv(hueIn(P, shapeCoord(p, P) * 0.5 / P.size - T * 0.25), P.saturation, 1, o); },
    },
    gradient: {
      name: 'Farbverlauf', beat: Math.PI / 2,
      params: { style: 'linear', speed: 1, angle: 0, size: 1, color1: '#ff0055', color2: '#0044ff' },
      labels: { size: 'Breite' },
      fn(p, T, P, o) { mix(P.color1, P.color2, 0.5 + 0.5 * Math.sin(shapeCoord(p, P) * Math.PI / P.size - T * 2), o); },
    },
    bar: {
      name: 'Balken', beat: 1 / 0.3, // ein Durchlauf pro Beat
      params: { motion: 'loop', speed: 1, angle: 0, count: 1, width: 0.25, softness: 0.8, colorMode: 'single', color1: '#ffffff', colors: ['#ff0040', '#0050ff', '#ffffff'], color2: '#000000' },
      labels: { angle: 'Laufrichtung', color1: 'Farbe', color2: 'Hintergrund' },
      show: { color1: SHOW_SINGLE, colors: SHOW_PAL },
      fn(p, T, P, o) {
        // Weg = echte Ausdehnung der Streifen (P.lo … P.hi). „Durchlauf“ läuft wie auf einem Ring: was hinten rausläuft,
        // kommt im selben Moment vorne wieder rein – nie ein dunkler Moment. „Hin und her“ wendet genau an den Enden.
        const N = Math.max(1, Math.round(P.count)), pr = P.proj(p);
        const lo = P.lo ?? -1, hi = P.hi ?? 1, ring = hi - lo + P.width;
        let v = 0, kk = 0;
        for (let k = 0; k < N; k++) {
          const ph = T * 0.3 + k / N;
          let dd, lap = Math.floor(ph);
          if (P.motion === 'bounce') dd = pr - (lo + tri(ph) * (hi - lo));
          else { dd = pr - (lo + fract(ph) * ring); const m = Math.round(dd / ring); dd -= ring * m; lap -= m; } // m = -1: der vorne schon einlaufende Balken der nächsten Runde (eigene Farbe)
          const d = Math.abs(dd) / P.width;
          if (d >= 1) continue;
          const w = P.softness < 0.01 ? 1 : smooth(clamp((1 - d) / P.softness));
          if (w > v) { v = w; kk = k + lap * N; }
        }
        mix(P.color2, modeColor(P, kk * 0.17, kk, P.tmp), v, o); // eigene Farben: jeder Balken eine
      },
    },
    ripples: {
      name: 'Kreise', beat: Math.PI / 2, // ein Ring pro Beat
      params: { ring: 'out', speed: 1, cx: 0.5, cy: 0.5, size: 1, width: 0.4, colorMode: 'single', color1: '#00e1ff', colors: ['#ff0040', '#0050ff', '#ffffff'], color2: '#000000' },
      labels: { size: 'Abstand', width: 'Ringbreite', color1: 'Farbe', color2: 'Hintergrund' },
      show: { color1: SHOW_SINGLE, colors: SHOW_PAL },
      fn(p, T, P, o) {
        const r = Math.hypot(p.ax - (P.cx - 0.5) * P.kx, p.ay - (P.cy - 0.5) * P.ky);
        const ph = r * Math.PI * 3 / P.size - (P.ring === 'in' ? -1 : 1) * T * 4;
        const v = Math.pow(0.5 + 0.5 * Math.sin(ph), 1 + (1 - P.width) * 6);
        const ring = Math.floor((ph + Math.PI / 2) / TAU);
        mix(P.color2, modeColor(P, ring * 0.13, -ring, P.tmp), v, o); // jeder Ring eine Farbe
      },
    },
    plasma: {
      name: 'Plasma', beat: 0.5,
      params: { plasmaMode: 'rainbow', speed: 1, size: 1, colors: ['#ff0055', '#ffaa00', '#00e1ff'], hueShift: 0, hueRange: 1, saturation: 1 },
      show: {
        colors: (g) => g('plasmaMode') === 'palette',
        hueShift: (g) => g('plasmaMode') !== 'palette',
        hueRange: (g) => g('plasmaMode') !== 'palette',
        saturation: (g) => g('plasmaMode') !== 'palette',
      },
      fn(p, T, P, o) {
        const x = p.ax * 3 / P.size, y = p.ay * 3 / P.size;
        const v = Math.sin(x + T) + Math.sin((y + T) * 1.3) + Math.sin((x + y) * 0.8 + T * 0.7)
          + Math.sin(Math.hypot(x + Math.sin(T * 0.5) * 2, y + Math.cos(T * 0.3) * 2) * 1.2 - T * 1.5);
        if (P.plasmaMode === 'palette') paletteAt(P.colors, v * 0.125 + T * 0.05, o);
        else hsv(hueIn(P, v * 0.125 + T * 0.05), P.saturation, 1, o);
      },
    },
    fire: {
      name: 'Feuer', beat: 0.5,
      params: { side: 'up', palette: 'fire', speed: 1, size: 1, width: 0.6 },
      labels: { width: 'Flammenhöhe', size: 'Flammengröße' },
      fn(p, T, P, o) {
        const [along, across, h] = sideCoords(p, P.side); // h = 0 an der Glut, 1 an der Spitze
        const n = fbm(across * 2.5 / P.size, -along * 2.5 / P.size + T * 1.2);
        (PALETTES[P.palette] || PALETTES.fire)(clamp(n * 1.2 + 0.15 - h / (P.width * 1.5 + 0.2)), o);
      },
    },
    twinkle: {
      name: 'Funkeln', beat: 0.5,
      params: { speed: 1, density: 0.3, colorMode: 'single', color1: '#ffffff', colors: ['#ff0040', '#0050ff', '#ffffff'], color2: '#000000' },
      labels: { color1: 'Farbe', color2: 'Hintergrund' },
      show: { color1: SHOW_SINGLE, colors: SHOW_PAL },
      fn(p, T, P, o) {
        const seed = hash(p.gid * 1.618 + 0.3);
        const rate = 0.6 + hash(p.gid * 2.3 + 5.1) * 1.4;
        const ph = T * rate * 3 + seed * TAU;
        const thr = 1 - 2 * P.density;
        const v = Math.max(0, (Math.sin(ph) - thr) / (1 - thr + 1e-6));
        const id = p.gid * 0.71 + Math.floor(ph / TAU) * 3.1; // jedes Aufblitzen eine eigene Farbe
        mix(P.color2, modeColor(P, hash(id), pick(id), P.tmp), v * v, o);
      },
    },
    comet: {
      name: 'Komet', strip: true, beat: 2.5, // ein Durchlauf pro Beat
      params: { flow: 'fwd', speed: 1, count: 1, width: 0.3, colorMode: 'single', color1: '#ffaa00', colors: ['#ff0040', '#0050ff', '#ffffff'], color2: '#000000' },
      labels: { width: 'Schweiflänge', color1: 'Farbe', color2: 'Hintergrund' },
      show: { color1: SHOW_SINGLE, colors: SHOW_PAL },
      fn(p, T, P, o) {
        const u = p.n > 1 ? p.i / (p.n - 1) : 0, N = Math.max(1, Math.round(P.count));
        let v = 0, kk = 0;
        for (let k = 0; k < N; k++) {
          const ph = T * 0.4 + k / N;
          let d;
          if (P.flow === 'pingpong') d = (tri(ph) - u) * (fract(ph) < 0.5 ? 1 : -1);
          else if (P.flow === 'bwd') d = fract(u - (1 - fract(ph)));
          else d = fract(fract(ph) - u);
          if (d >= 0 && d < P.width) { const w = Math.pow(1 - d / P.width, 2); if (w > v) { v = w; kk = k + Math.floor(ph) * N; } }
        }
        mix(P.color2, modeColor(P, p.f * 0.21 + T * 0.05, kk, P.tmp), v, o); // eigene Farben: jeder Komet eine
      },
    },
    spot: {
      name: 'Lichtpunkt', beat: 0.5,
      params: { path: 'lissajous', speed: 1, count: 1, size: 1, colorMode: 'single', color1: '#ffffff', colors: ['#ff0040', '#0050ff', '#ffffff'], color2: '#000000' },
      labels: { color1: 'Farbe', color2: 'Hintergrund' },
      show: { color1: SHOW_SINGLE, colors: SHOW_PAL },
      fn(p, T, P, o) {
        const N = Math.max(1, Math.round(P.count)), c = P.tmp;
        let sum = 0, r = 0, g = 0, b = 0;
        for (let k = 0; k < N; k++) {
          let x, y;
          if (P.path === 'circle') { const a = T * 1.2 + (k * TAU) / N; x = 0.3 * P.kx * Math.cos(a); y = 0.3 * P.ky * Math.sin(a); }
          else if (P.path === 'random') { x = (noise(T * 0.6 + k * 17.3, 3.1) - 0.5) * 1.6 * P.kx * 0.5; y = (noise(T * 0.6 + k * 9.1, 7.7) - 0.5) * 1.6 * P.ky * 0.5; }
          else { x = 0.75 * Math.sin(T * 1.1 + k * 2.4); y = 0.45 * Math.sin(T * 1.7 + 1 + k * 1.3); }
          const v = smooth(clamp(1 - Math.hypot(p.ax - x, p.ay - y) / (P.size * 0.35)));
          if (v <= 0) continue;
          modeColor(P, k / N + T * 0.03, k, c); // eigene Farben: jeder Punkt eine
          sum += v; r += c[0] * v; g += c[1] * v; b += c[2] * v;
        }
        if (sum <= 0) { o[0] = P.color2[0]; o[1] = P.color2[1]; o[2] = P.color2[2]; return; }
        c[0] = r / sum; c[1] = g / sum; c[2] = b / sum;
        mix(P.color2, c, Math.min(1, sum), o);
      },
    },
    rain: {
      name: 'Regen', beat: 0.5,
      params: { side: 'down', speed: 1, size: 1, width: 0.3, colorMode: 'single', color1: '#00ff66', colors: ['#ff0040', '#0050ff', '#ffffff'], color2: '#000000' },
      labels: { width: 'Tropfenlänge', size: 'Spaltenbreite', color1: 'Farbe', color2: 'Hintergrund' },
      show: { color1: SHOW_SINGLE, colors: SHOW_PAL },
      fn(p, T, P, o) {
        const [, across, h] = sideCoords(p, P.side);
        const c = Math.floor((across + 2) / (0.06 * P.size));
        const sp = 0.5 + hash(c) * 1.0;
        const head = fract(T * 0.35 * sp + hash(c * 3.7 + 1.1)) * 1.6 - 0.3;
        const tail = head - h;
        const col = modeColor(P, hash(c * 1.9 + 0.4), pick(c * 1.9 + 0.4), P.tmp); // jede Spalte eine Farbe
        if (tail >= 0 && tail < P.width) {
          mix(P.color2, col, 1 - tail / P.width, o);
          if (tail < 0.03) { o[0] += (1 - o[0]) * 0.6; o[1] += (1 - o[1]) * 0.6; o[2] += (1 - o[2]) * 0.6; }
        } else { o[0] = P.color2[0]; o[1] = P.color2[1]; o[2] = P.color2[2]; }
      },
    },
    chase: {
      name: 'Lauflicht', strip: true, beat: 0.5, // ein Schritt pro Beat
      units: true, // braucht die Nummer des Streifens bzw. Abschnitts (siehe Renderer)
      labels: { count: 'Gleichzeitig', color1: 'Farbe', color2: 'Hintergrund' },
      params: { unit: 'strip', order: 'fwd', speed: 1, count: 1, fade: 0.3, colorMode: 'single', color1: '#ffffff', colors: ['#ff0040', '#0050ff', '#ffffff'], color2: '#000000' },
      show: { color1: SHOW_SINGLE, colors: SHOW_PAL },
      fn(p, T, P, o) {
        const N = P.unitCount, u = P.unitOf ? P.unitOf(p) : -1;
        if (u < 0 || N < 1) { o[0] = P.color2[0]; o[1] = P.color2[1]; o[2] = P.color2[2]; return; }
        const t = T * 2, s = Math.floor(t), frac = t - s;
        const pos = (st) => {
          if (P.order === 'bwd') return N - 1 - (((st % N) + N) % N);
          if (P.order === 'pingpong') {
            if (N < 2) return 0;
            const m = ((st % (2 * N - 2)) + (2 * N - 2)) % (2 * N - 2);
            return m < N ? m : 2 * N - 2 - m;
          }
          if (P.order === 'random') {
            const a = Math.floor(hash(st * 1.37 + 0.11) * N), b = Math.floor(hash((st - 1) * 1.37 + 0.11) * N);
            return a === b && N > 1 ? (a + 1) % N : a;
          }
          return ((st % N) + N) % N;
        };
        // Wie viele Schritte her war dieser Streifen dran? Die aktuellen leuchten voll, ältere klingen aus.
        const cnt = Math.max(1, Math.round(P.count)), tail = P.fade * 4;
        let v = 0;
        for (let j = 0; j < cnt + Math.ceil(tail) + 1; j++) {
          if (pos(s - j) !== u) continue;
          v = j < cnt ? 1 : tail > 0 ? Math.max(0, 1 - (j - cnt + frac) / tail) : 0;
          break;
        }
        mix(P.color2, modeColor(P, u / Math.max(1, N), u, P.tmp), v, o); // eigene Farben: jeder Streifen/Abschnitt eine
      },
    },

    // ---------- Effekte speziell für Streifen ----------
    scanner: {
      name: 'Scanner', strip: true, beat: 1, // ein Weg pro Beat
      params: { speed: 1, width: 0.12, fade: 0.4, stripMode: 'same', colorMode: 'single', color1: '#ff2020', colors: ['#ff0040', '#0050ff', '#ffffff'], color2: '#000000' },
      labels: { width: 'Punktgröße', fade: 'Schweif', color1: 'Farbe', color2: 'Hintergrund' },
      show: { color1: SHOW_SINGLE, colors: SHOW_PAL },
      fn(p, T, P, o) {
        const u = stripPos(p, P), ph = T * 0.5 + stripPhase(p, P);
        const x = (1 - Math.cos(Math.PI * tri(ph))) / 2; // bremst an den Enden wie ein Scheinwerfer
        const dir = fract(ph) < 0.5 ? 1 : -1;
        const w = Math.max(0.01, P.width * 0.5), tail = P.fade * 0.8;
        const d = (x - u) * dir; // > 0: hinter dem Punkt
        let v = Math.abs(d) <= w ? 1 - Math.pow(Math.abs(d) / w, 3) : 0;
        if (d > w && tail > 0) v = Math.max(v, Math.pow(Math.max(0, 1 - (d - w) / tail), 2) * 0.7);
        mix(P.color2, modeColor(P, p.f * 0.21 + T * 0.05, Math.floor(ph * 2), P.tmp), v, o); // eigene Farben: jeder Durchgang eine
      },
    },
    fill: {
      name: 'Füllen', strip: true, beat: 0.5, // einmal voll und leer in 2 Beats
      params: { fillMode: 'fillEmpty', origin: 'start', speed: 1, softness: 0.1, stripMode: 'same', colorMode: 'single', color1: '#00a0ff', colors: ['#ff0040', '#0050ff', '#ffffff'], color2: '#000000' },
      labels: { softness: 'Kante', color1: 'Farbe', color2: 'Hintergrund' },
      show: { color1: SHOW_SINGLE, colors: SHOW_PAL },
      fn(p, T, P, o) {
        const u = fromOrigin(stripPos(p, P), P.origin), ph = fract(T + stripPhase(p, P));
        const e = Math.max(0.001, P.softness * 0.3);
        const edge = (lv) => clamp((lv - u) / e + 0.5); // 1 = unterhalb des Pegels
        let v;
        if (P.fillMode === 'fill') v = edge(ph * (1 + e));
        else if (P.fillMode === 'chase') v = ph < 0.5 ? edge(ph * 2 * (1 + e)) : 1 - edge((ph - 0.5) * 2 * (1 + e));
        else v = edge(tri(ph) * (1 + e));
        mix(P.color2, modeColor(P, u * 0.5 + T * 0.1 + p.f * 0.13, Math.floor(T + stripPhase(p, P)), P.tmp), v, o); // eigene Farben: jede Füllung eine
      },
    },
    theater: {
      name: 'Theater', strip: true, beat: 1, // vier Schritte pro Beat
      params: { flow: 'fwd', speed: 1, spacing: 3, width: 0.34, colorMode: 'single', color1: '#ffcc66', colors: ['#ff0040', '#0050ff', '#ffffff'], color2: '#000000' },
      labels: { width: 'Länge', color1: 'Farbe', color2: 'Hintergrund' },
      show: { color1: SHOW_SINGLE, colors: SHOW_PAL },
      fn(p, T, P, o) {
        const n = Math.max(2, Math.round(P.spacing)), len = Math.max(1, Math.min(n - 1, Math.round(n * P.width)));
        let st = Math.floor(T * 4);
        if (P.flow === 'bwd') st = -st;
        else if (P.flow === 'pingpong') { const m = ((st % (4 * n)) + 4 * n) % (4 * n); st = m < 2 * n ? m : 4 * n - m; }
        const k = (((p.i - st) % n) + n) % n;
        const v = k < len ? 1 : 0;
        const grp = Math.floor((p.i - st) / n); // eigene Farben: jede leuchtende Gruppe eine
        mix(P.color2, modeColor(P, grp * 0.09 + p.f * 0.2, grp, P.tmp), v, o);
      },
    },
    wave: {
      name: 'Welle', strip: true, beat: 0.5,
      params: { flow: 'fwd', speed: 1, count: 2, softness: 0.5, stripMode: 'offset', colorMode: 'single', color1: '#a040ff', colors: ['#ff0040', '#0050ff', '#ffffff'], color2: '#001030' },
      labels: { count: 'Wellen', softness: 'Weichheit', color1: 'Farbe', color2: 'Hintergrund' },
      show: { color1: SHOW_SINGLE, colors: SHOW_PAL },
      fn(p, T, P, o) {
        const u = stripPos(p, P), N = Math.max(1, Math.round(P.count));
        const t = P.flow === 'bwd' ? -T : T, off = stripPhase(p, P);
        let s = P.flow === 'pingpong'
          ? Math.sin(TAU * u * N * 0.5) * Math.sin(TAU * (t + off)) // stehende Welle
          : Math.sin(TAU * (u * N - t + off));
        s = s * 0.5 + 0.5;
        // weich = Sinus, hart = schmale helle Kämme
        const v = Math.pow(s, 1 + (1 - P.softness) * 6);
        // eigene Farben: jeder Wellenberg eine
        const crest = P.flow === 'pingpong' ? Math.floor(u * N + 0.5) : Math.floor(u * N - t + off + 0.75);
        mix(P.color2, modeColor(P, u * 0.3 + T * 0.05 + p.f * 0.1, crest, P.tmp), v, o);
      },
    },
    level: {
      name: 'Pegel', strip: true, beat: 1, // neuer Ausschlag pro Beat
      params: { origin: 'start', speed: 1, fade: 0.5, levelColors: 'vu', color1: '#00ff80', colors: ['#ff0040', '#0050ff', '#ffffff'], color2: '#000000' },
      labels: { fade: 'Abfallen', color1: 'Farbe', color2: 'Hintergrund' },
      show: { color1: (g) => g('levelColors') === 'single', colors: (g) => g('levelColors') === 'palette' },
      fn(p, T, P, o) {
        const u = fromOrigin(along(p), P.origin);
        const s = Math.floor(T), fr = T - s;
        const peak = 0.25 + 0.75 * hash(p.f * 7.13 + s * 1.37 + 0.5);
        // springt im Takt hoch und sinkt bis zum nächsten Schlag ab (Abfallen: wie weit)
        const lv = peak * (1 - (0.15 + P.fade * 0.75) * Math.pow(fr, 0.8));
        // Spitzenwert bleibt kurz stehen und fällt dann langsam nach
        const hold = peak * (1 - Math.max(0, fr - 0.4) * 0.5);
        let v = u <= lv ? 1 : 0;
        const dot = Math.abs(u - hold) < 0.025 ? 1 : 0;
        if (P.levelColors === 'vu') {
          const c = u < 0.6 ? [0, 1, 0.25] : u < 0.85 ? [1, 0.85, 0] : [1, 0.1, 0];
          mix(P.color2, c, Math.max(v, dot), o);
        } else if (P.levelColors === 'rainbow') { hsv(fract(p.f * 0.21 + u * 0.3), 1, 1, P.tmp); mix(P.color2, P.tmp, Math.max(v, dot), o); }
        else if (P.levelColors === 'palette') { // eigene Farben: von unten nach oben verlaufend
          const n = P.colors.length, x = clamp(u) * (n - 1), i = Math.min(n - 2, Math.floor(x));
          mix(P.colors[i], P.colors[i + 1], x - i, P.tmp); mix(P.color2, P.tmp, Math.max(v, dot), o);
        }
        else mix(P.color2, P.color1, Math.max(v, dot), o);
      },
    },

    strobe: {
      name: 'Stroboskop', beat: 0.25, // ein Blitz pro Beat
      params: { strobeMode: 'all', speed: 1, width: 0.3, density: 0.3, colorMode: 'single', color1: '#ffffff', colors: ['#ff0040', '#0050ff', '#ffffff'] },
      labels: { width: 'Blitzdauer', density: 'Anteil', color1: 'Farbe' },
      show: { density: (g) => g('strobeMode') !== 'all', color1: SHOW_SINGLE, colors: SHOW_PAL },
      fn(p, T, P, o) {
        const flash = Math.floor(T * 4);
        let on = fract(T * 4) < P.width * 0.5 ? 1 : 0;
        if (on && P.strobeMode === 'pixels') on = hash(p.gid * 0.37 + flash * 1.73) < P.density ? 1 : 0;
        else if (on && P.strobeMode === 'strips') on = hash(p.f * 2.11 + flash * 0.91 + 0.5) < P.density ? 1 : 0;
        const c = modeColor(P, flash * 0.13, flash, P.tmp); // eigene Farben: jeder Blitz der Reihe nach
        o[0] = c[0] * on; o[1] = c[1] * on; o[2] = c[2] * on;
      },
    },
  };

  // Effekte mit Tempo können an die BPM-Clock gekoppelt werden (Parameter "sync" und "mult")
  const canSync = (effect) => !!(EFFECTS[effect] && 'speed' in EFFECTS[effect].params);

  function getParam(state, effect, key) {
    const stored = state.effectParams && state.effectParams[effect];
    if (stored && stored[key] !== undefined) return stored[key];
    if (key === 'sync') return false;
    if (key === 'mult') return 1;
    if (key === 'excluded') return null; // Liste "streifenId:abschnittId", die dieser Effekt nicht anspricht
    const def = EFFECTS[effect];
    return def ? def.params[key] : undefined;
  }

  // Wird ein Parameter gerade gebraucht? (z. B. "Anteil" beim Strobo nur, wenn nicht "Alles" blitzt)
  function paramVisible(state, effect, key) {
    const def = EFFECTS[effect];
    return !(def.show && def.show[key]) || def.show[key]((k) => getParam(state, effect, k));
  }

  function resolveParams(state, effect) {
    const def = EFFECTS[effect];
    const P = { speed: 1, size: 1, angle: 0, width: 0.3, density: 0.3, saturation: 1, color1: [1, 1, 1], color2: [0, 0, 0] };
    for (const key of Object.keys(def.params)) {
      const v = getParam(state, effect, key);
      const type = PARAMS[key].type;
      P[key] = type === 'color' ? hexToRgb(v)
        : type === 'colors' ? (Array.isArray(v) && v.length ? v : def.params[key]).map(hexToRgb)
        : type === 'choice' ? String(v) : Number(v);
    }
    if (!(P.size > 0)) P.size = 0.1;
    P.sync = canSync(effect) && !!getParam(state, effect, 'sync');
    P.mult = Number(getParam(state, effect, 'mult')) || 1;
    const ex = getParam(state, effect, 'excluded');
    P.excluded = Array.isArray(ex) && ex.length ? new Set(ex) : null;
    const a = P.angle * Math.PI / 180, ca = Math.cos(a), sa = Math.sin(a);
    P.proj = (p) => p.ax * ca + p.ay * sa;
    return P;
  }

  // ---------- BPM-Clock ----------
  // Die Clock ist über eine feste Startzeit (anchor) definiert, damit Browser und Server im selben Takt sind.
  function clockBeats(clock, now) {
    return ((now - clock.anchor) / 60000) * clock.bpm;
  }

  function setBpm(clock, bpm, now) {
    bpm = clamp(Number(bpm) || 120, 20, 300);
    const beats = clockBeats(clock, now);
    clock.anchor = now - (beats / bpm) * 60000; // Phase bleibt erhalten
    clock.bpm = bpm;
  }

  // ---------- Fixtures / Mapping ----------
  // Länge der LEDs (ohne Kabelstücke)
  function fixtureLength(f) {
    return f.pixels * f.pitch;
  }

  // Pixel auf die Abschnitte verteilen (proportional zur Länge, jeder Abschnitt mind. 1 Pixel)
  function distributeCounts(points, total) {
    const segs = points.length - 1, lens = [];
    let L = 0;
    for (let k = 0; k < segs; k++) {
      const l = Math.hypot(points[k + 1][0] - points[k][0], points[k + 1][1] - points[k][1]);
      lens.push(l); L += l;
    }
    const rest = total - segs;
    const raw = lens.map((l) => (L > 0 ? (l / L) * rest : rest / segs));
    const counts = raw.map((r) => 1 + Math.floor(r));
    let left = total - counts.reduce((a, b) => a + b, 0);
    const order = raw.map((r, k) => [r - Math.floor(r), k]).sort((a, b) => b[0] - a[0]);
    for (let j = 0; left > 0; j = (j + 1) % segs, left--) counts[order[j][1]]++;
    return counts;
  }

  // Jeder Abschnitt hat eine feste Pixelzahl – wie beim echten, geknickten Streifen
  function stripPixels(f) {
    const out = [];
    f.counts.forEach((c, k) => {
      const a = f.points[k], b = f.points[k + 1], sg = f.segs[k];
      for (let j = 0; j < c; j++) {
        const t = (j + 0.5) / c;
        out.push({ x: a[0] + (b[0] - a[0]) * t, y: a[1] + (b[1] - a[1]) * t, seg: k, key: f.id + ':' + sg.id, off: sg.off });
      }
    });
    return out;
  }

  // ---------- Form des Streifens ----------
  // Ein Streifen besteht aus einem Startpunkt und Abschnitten { n: Pixel, a: Richtung in Grad }.
  // Jeder Abschnitt ist n × Pixelabstand lang: Der Streifen kann sich biegen, aber nicht dehnen – wie in echt.
  // points, counts und pixels werden daraus berechnet.
  const normAngle = (a) => Math.round((((a % 360) + 360) % 360) * 10) / 10;

  function layout(f) {
    let x = f.start[0], y = f.start[1];
    const pts = [[x, y]];
    for (const s of f.segs) {
      const L = s.cable ? s.len : s.n * f.pitch, a = (s.a * Math.PI) / 180;
      x += Math.cos(a) * L; y += Math.sin(a) * L;
      pts.push([x, y]);
    }
    f.points = pts;
    f.counts = f.segs.map((s) => s.n);
    f.pixels = f.counts.reduce((a, b) => a + b, 0);
    return f;
  }

  // Knick genau zwischen Pixel n und n+1 einfügen (n = 1 … pixels-1)
  function kinkAfterPixel(f, n) {
    let before = 0;
    for (let k = 0; k < f.segs.length; k++) {
      const s = f.segs[k];
      if (n > before && n < before + s.n) {
        f.segs.splice(k, 1, { ...s, n: n - before }, { n: before + s.n - n, a: s.a, id: newId(), name: '', off: s.off });
        layout(f);
        return k + 1;
      }
      if (n === before + s.n) return -1; // dort ist schon ein Knick
      before += s.n;
    }
    return -1;
  }

  // Knick an Position t (0..1) auf Abschnitt k einfügen – an der nächsten Pixelgrenze
  function kinkAtSegment(f, k, t) {
    const before = f.segs.slice(0, k).reduce((a, s) => a + s.n, 0);
    const c = f.segs[k].n;
    if (c < 2) return -1;
    return kinkAfterPixel(f, before + Math.min(c - 1, Math.max(1, Math.round(t * c))));
  }

  // Knick Nr. idx (zwischen Abschnitt idx-1 und idx) auf "nach Pixel n" (ab Streifenanfang) verschieben
  // Ende von Abschnitt k auf "nach Pixel n" (ab Streifenanfang) setzen; der nächste Pixel-Abschnitt gleicht aus
  function moveKink(f, k, n) {
    let j = k + 1;
    while (j < f.segs.length && f.segs[j].cable) j++;
    if (k < 0 || f.segs[k].cable || j >= f.segs.length) return false;
    const before = f.segs.slice(0, k).reduce((a, s) => a + s.n, 0);
    const end = before + f.segs[k].n + f.segs[j].n;
    n = Math.round(n);
    if (!(n > before && n < end)) return false;
    f.segs[k].n = n - before;
    f.segs[j].n = end - n;
    layout(f);
    return true;
  }

  // Kabel nach Pixel n einfügen (setzt dort bei Bedarf einen Knick)
  function insertCable(f, n) {
    let before = 0, idx = -1;
    for (let k = 0; k < f.segs.length; k++) {
      if (before === n && !f.segs[k].cable && k > 0) { idx = k; break; }
      before += f.segs[k].n;
    }
    if (idx < 0) {
      idx = kinkAfterPixel(f, n);
      if (idx < 0) return -1;
    }
    if (f.segs[idx - 1].cable) return -1; // dort ist schon ein Kabel
    f.segs.splice(idx, 0, normalizeSeg({ cable: true, len: 50 }, 0, f.segs[idx - 1].a));
    layout(f);
    return idx;
  }

  function removeCable(f, k) {
    if (!f.segs[k] || !f.segs[k].cable) return;
    f.segs.splice(k, 1);
    layout(f);
  }

  function removeKink(f, idx) {
    if (idx <= 0 || idx >= f.segs.length) return;
    // Punkt am Kabel: Kabel entfernen statt Abschnitte zusammenzulegen
    if (f.segs[idx].cable) return removeCable(f, idx);
    if (f.segs[idx - 1].cable) return removeCable(f, idx - 1);
    f.segs.splice(idx - 1, 2, { ...f.segs[idx - 1], n: f.segs[idx - 1].n + f.segs[idx].n });
    layout(f);
  }

  function straighten(f) {
    f.segs = [{ ...f.segs.find((sg) => !sg.cable), n: f.pixels }];
    layout(f);
  }

  // Gesamtzahl ändern: Pixel kommen am Ende dazu bzw. fallen am Ende weg
  function setTotalPixels(f, total) {
    total = Math.max(f.segs.filter((sg) => !sg.cable).length, Math.min(2000, Math.round(total)));
    let diff = total - f.pixels;
    const last = [...f.segs].reverse().find((sg) => !sg.cable);
    if (diff >= 0) last.n += diff;
    for (let k = f.segs.length - 1; diff < 0 && k >= 0; k--) {
      if (f.segs[k].cable) continue;
      const take = Math.min(f.segs[k].n - 1, -diff);
      f.segs[k].n -= take; diff += take;
    }
    layout(f);
  }

  function setSegmentPixels(f, k, c) {
    f.segs[k].n = Math.max(1, Math.min(2000, Math.round(c)));
    layout(f);
  }

  function setPitch(f, pitch) {
    f.pitch = Math.max(0.1, Math.min(100, Number(pitch) || f.pitch));
    layout(f);
  }

  // Ganzen Streifen um seinen Anfang drehen
  function rotateFixture(f, deg) {
    for (const s of f.segs) s.a = normAngle(s.a + deg);
    layout(f);
  }

  // Anfang und Ende tauschen (Datenrichtung umdrehen), Form bleibt gleich
  function reverseFixture(f) {
    const end = f.points[f.points.length - 1];
    f.start = [end[0], end[1]];
    f.segs = f.segs.slice().reverse().map((s) => ({ ...s, a: normAngle(s.a + 180) }));
    layout(f);
  }

  const segLength = (f, k) => (f.segs[k].cable ? f.segs[k].len : f.segs[k].n * f.pitch);

  // Effektbereich: die Fläche (Standard) oder der Bereich, den die Streifen einnehmen
  function effectSpace(state, pixels) {
    let minX, minY, maxX, maxY;
    if (state.stage.space === 'fixtures' && pixels.length) {
      minX = Infinity; minY = Infinity; maxX = -Infinity; maxY = -Infinity;
      for (const p of pixels) {
        if (p.x < minX) minX = p.x; if (p.x > maxX) maxX = p.x;
        if (p.y < minY) minY = p.y; if (p.y > maxY) maxY = p.y;
      }
    } else {
      minX = 0; minY = 0; maxX = state.stage.w; maxY = state.stage.h;
    }
    const w = maxX - minX, h = maxY - minY;
    return { minX, minY, w, h, cx: (minX + maxX) / 2, cy: (minY + maxY) / 2, half: Math.max(w, h, 1e-6) / 2 };
  }

  function placeInSpace(sp, p) {
    p.nx = sp.w > 1e-6 ? (p.x - sp.minX) / sp.w : 0.5;
    p.ny = sp.h > 1e-6 ? (p.y - sp.minY) / sp.h : 0.5;
    p.ax = (p.x - sp.cx) / sp.half;
    p.ay = (p.y - sp.cy) / sp.half;
    return p;
  }

  function buildMap(state) {
    const pixels = [], starts = [];
    state.fixtures.forEach((f, fi) => {
      starts.push(pixels.length);
      const pts = stripPixels(f);
      pts.forEach((pt, i) => pixels.push({ x: pt.x, y: pt.y, f: fi, i, n: pts.length, gid: pixels.length, seg: pt.seg, key: pt.key, off: pt.off }));
    });
    // Geräte aus Plug-ins (z. B. DMX-Spots): je ein einzelner Punkt hinter allen Streifen-Pixeln.
    // Sie laufen durch dieselben Effekte wie die Pixel (wie ein eigener, 1 Pixel langer Streifen).
    const items = [];
    let fi = state.fixtures.length;
    for (const { plugin, item } of pluginItems(state)) {
      const key = itemKey(plugin.id, item.id);
      items.push({ plugin: plugin.id, id: item.id, gid: pixels.length, key });
      pixels.push({ x: item.x, y: item.y, f: fi++, i: 0, n: 1, gid: pixels.length, key, item: true });
    }
    const space = effectSpace(state, pixels);
    for (const p of pixels) placeInSpace(space, p);
    return { pixels, starts, space, items };
  }

  // ---------- LED-Vorschau ----------
  // Aufbauten: wo die Streifen im Vorschau-Fenster liegen. place[id] = { x, y, a } (Mitte in cm, Drehung in Grad
  // gegenüber dem Mapping). Fehlt ein Eintrag, liegt der Streifen wie im Mapping. Der Effekt läuft immer wie im Mapping.
  function normalizePreview(p) {
    p = p && typeof p === 'object' ? p : {};
    const seen = new Set();
    let layouts = (Array.isArray(p.layouts) ? p.layouts : []).filter((l) => l && typeof l === 'object').slice(0, 30).map((l, i) => {
      const id = typeof l.id === 'string' && l.id && !seen.has(l.id) ? l.id : newId();
      seen.add(id);
      const place = {};
      if (l.place && typeof l.place === 'object') {
        for (const [k, v] of Object.entries(l.place)) {
          if (!v || typeof v !== 'object' || k.length > 80) continue;
          place[k] = { x: num(v.x, 0), y: num(v.y, 0), a: ((num(v.a, 0) % 360) + 360) % 360 };
        }
      }
      return { id, name: String(l.name || `Aufbau ${i + 1}`).slice(0, 40), place };
    });
    if (!layouts.length) layouts = [{ id: newId(), name: 'Aufbau 1', place: {} }];
    return {
      layouts,
      active: layouts.some((l) => l.id === p.active) ? p.active : layouts[0].id,
      diffuse: !!p.diffuse,
      glow: clamp(num(p.glow, 0.6)),
      size: clamp(num(p.size, 1), 0.4, 3),
    };
  }

  // ---------- Plug-ins ----------
  // Ein Plug-in meldet sich mit registerPlugin({ id, name, item, fields, settings, normalize }) an.
  // Seine Daten liegen im Projekt unter state.plugins[id] = { items: [...], settings: {...} }.
  // Ist ein Plug-in nicht installiert, bleiben seine Daten unverändert im Projekt erhalten – es passiert nur nichts damit.
  const PLUGINS = {};
  const itemKey = (pluginId, itemId) => 'p:' + pluginId + ':' + itemId;
  function registerPlugin(def) {
    if (!def || typeof def.id !== 'string' || !/^[a-z0-9-]{1,40}$/.test(def.id)) throw new Error('Plug-in braucht eine id (a–z, 0–9, -)');
    PLUGINS[def.id] = { fields: [], settings: [], ...def };
    return PLUGINS[def.id];
  }
  function pluginList() { return Object.values(PLUGINS); }
  // alle Geräte aller installierten Plug-ins, in fester Reihenfolge
  function pluginItems(state) {
    const out = [];
    for (const plugin of pluginList()) {
      if (!plugin.item) continue;
      const data = state.plugins && state.plugins[plugin.id];
      for (const item of (data && data.items) || []) out.push({ plugin, item });
    }
    return out;
  }
  function pluginData(state, id) {
    if (!state.plugins) state.plugins = {};
    if (!state.plugins[id]) state.plugins[id] = normalizePluginData(PLUGINS[id], {});
    return state.plugins[id];
  }
  // Wert eines Felds aus der Beschreibung (fields/settings) prüfen
  function fieldValue(fd, v) {
    if (fd.type === 'number') {
      const lo = fd.min ?? -1e9, hi = fd.max ?? 1e9;
      let x = Number(v); if (!Number.isFinite(x)) x = fd.default ?? lo;
      if (fd.step === undefined || fd.step >= 1) x = Math.round(x);
      return Math.min(hi, Math.max(lo, x));
    }
    if (fd.type === 'select') {
      const opts = fd.options || [];
      if (opts.some(([o]) => o === v) || fd.free) return typeof v === 'string' ? v.slice(0, 200) : fd.default;
      return fd.default ?? (opts[0] ? opts[0][0] : '');
    }
    if (fd.type === 'check') return v === undefined ? !!fd.default : !!v;
    return typeof v === 'string' ? v.slice(0, 200) : (fd.default ?? '');
  }
  function normalizePluginData(plugin, d) {
    d = d && typeof d === 'object' ? d : {};
    const settings = {};
    for (const fd of plugin.settings || []) settings[fd.key] = fieldValue(fd, d.settings ? d.settings[fd.key] : undefined);
    const seen = new Set();
    const items = (Array.isArray(d.items) ? d.items : []).filter((it) => it && typeof it === 'object').slice(0, 512).map((it, i) => {
      let id = typeof it.id === 'string' && it.id && !seen.has(it.id) ? it.id : newId();
      seen.add(id);
      const out = { id, name: String(it.name || `${(plugin.item && plugin.item.label) || 'Gerät'} ${i + 1}`).slice(0, 60), x: num(it.x, 0), y: num(it.y, 0) };
      for (const fd of plugin.fields || []) out[fd.key] = fieldValue(fd, it[fd.key]);
      return out;
    });
    let res = { ...d, settings, items };
    if (typeof plugin.normalize === 'function') { try { res = plugin.normalize(res) || res; } catch {} }
    return res;
  }
  function normalizePlugins(p) {
    const out = {};
    if (!p || typeof p !== 'object' || Array.isArray(p)) return out;
    for (const [id, d] of Object.entries(p)) {
      if (!/^[a-z0-9-]{1,40}$/.test(id) || !d || typeof d !== 'object') continue;
      out[id] = PLUGINS[id] ? normalizePluginData(PLUGINS[id], d) : JSON.parse(JSON.stringify(d)); // fremdes Plug-in: unverändert behalten
    }
    for (const plugin of pluginList()) if (!out[plugin.id]) out[plugin.id] = normalizePluginData(plugin, {});
    return out;
  }
  // Ausgabefarben der Plug-in-Geräte (0–255, mit Master, Limiter und Gamma – wie bei den LED-Streifen)
  function itemColors(state, map, colors) {
    const master = outLevel(state);
    const gamma = state.output.gamma ? 2.2 : 1;
    const out = {};
    for (const it of map.items || []) {
      const k = it.gid * 3;
      const rgb = [0, 1, 2].map((j) => (k + j < colors.length ? Math.round(255 * Math.pow(clamp(colors[k + j]) * master, gamma)) : 0));
      (out[it.plugin] || (out[it.plugin] = [])).push({ id: it.id, rgb });
    }
    return out;
  }

  // DMX-Adresse eines Pixels: [Universum, Kanal-Index 0..511]
  // Wie bei Pixel-Decodern üblich: max. 170 Pixel pro Universum, Pixel werden nie über zwei Universen geteilt.
  function pixelAddress(f, i) {
    const addr0 = f.address - 1;
    const firstCap = Math.max(0, Math.floor((512 - addr0) / 3));
    if (i < firstCap) return [f.universe, addr0 + i * 3];
    const j = i - firstCap;
    return [f.universe + 1 + Math.floor(j / 170), (j % 170) * 3];
  }

  // Welche Universen belegt ein Streifen? [{ universe, from, to (Kanäle 1..512), first, count (Pixel) }]
  function fixtureUniverses(f) {
    const list = [];
    for (let i = 0; i < f.pixels; i++) {
      const [u, ch] = pixelAddress(f, i);
      let e = list[list.length - 1];
      if (!e || e.universe !== u) { e = { universe: u, from: ch + 1, to: ch + 3, first: i, count: 0 }; list.push(e); }
      e.to = ch + 3; e.count++;
    }
    return list;
  }

  // Übersicht aller Universen inkl. Überschneidungen
  function universeUsage(state) {
    const unis = new Map();
    state.fixtures.forEach((f) => {
      for (const e of fixtureUniverses(f)) {
        if (!unis.has(e.universe)) unis.set(e.universe, []);
        unis.get(e.universe).push({ fixture: f, from: e.from, to: e.to, count: e.count });
      }
    });
    const result = [...unis.entries()].sort((a, b) => a[0] - b[0]).map(([universe, parts]) => {
      parts.sort((a, b) => a.from - b.from);
      const overlaps = [];
      for (let i = 1; i < parts.length; i++) {
        for (let j = 0; j < i; j++) if (parts[i].from <= parts[j].to) overlaps.push([parts[j].fixture, parts[i].fixture]);
      }
      return { universe, parts, used: parts.reduce((s, p) => s + p.to - p.from + 1, 0), overlaps };
    });
    return result;
  }

  // ---------- Renderer ----------
  // ---------- Ebene 2: Mischmodi ----------
  const BLEND_MODES = [['normal', 'Normal'], ['add', 'Addieren'], ['lighten', 'Aufhellen'], ['multiply', 'Maske']];
  // a = Ebene 1 (wird überschrieben), b = Ebene 2. Normal: Schwarz in Ebene 2 ist durchsichtig.
  function blendInto(a, b, mode, opacity) {
    const op = clamp(Number(opacity));
    for (let k = 0; k + 2 < a.length; k += 3) {
      const r0 = a[k], g0 = a[k + 1], b0 = a[k + 2], r1 = b[k], g1 = b[k + 1], b1 = b[k + 2];
      let r, g, bl;
      if (mode === 'add') { r = Math.min(1, r0 + r1); g = Math.min(1, g0 + g1); bl = Math.min(1, b0 + b1); }
      else if (mode === 'lighten') { r = Math.max(r0, r1); g = Math.max(g0, g1); bl = Math.max(b0, b1); }
      // Maske: die obere Ebene sagt nur, WO es hell ist (ihre Helligkeit) – die Farbe kommt von unten
      else if (mode === 'multiply') { const m = Math.max(r1, g1, b1); r = r0 * m; g = g0 * m; bl = b0 * m; }
      else { const al = Math.max(r1, g1, b1); r = r0 * (1 - al) + r1; g = g0 * (1 - al) + g1; bl = b0 * (1 - al) + b1; }
      a[k] = r0 + (r - r0) * op; a[k + 1] = g0 + (g - g0) * op; a[k + 2] = b0 + (bl - b0) * op;
    }
  }

  // Stapel: weitere Effekte über einem Effekt, jeder mit Mischmodus, Deckkraft und An/Aus
  function normalizeStack(list) {
    return (Array.isArray(list) ? list : []).filter((L) => L && EFFECTS[L.effect]).slice(0, 8).map((L) => ({
      id: typeof L.id === 'string' && L.id ? L.id : newId(),
      effect: L.effect,
      params: L.params && typeof L.params === 'object' ? L.params : {},
      mode: BLEND_MODES.some(([m]) => m === L.mode) ? L.mode : 'normal',
      opacity: clamp(num(L.opacity, 1)),
      on: L.on !== false,
    }));
  }
  // Stapel pro Effekt (wie effectParams). Ältere Projekte hatten stattdessen Ebenen bzw. eine "overlay"-Ebene.
  function normalizeStacks(s) {
    const out = {};
    if (s.stacks && typeof s.stacks === 'object') for (const [k, v] of Object.entries(s.stacks)) if (EFFECTS[k]) out[k] = normalizeStack(v);
    const old = Array.isArray(s.layers) ? s.layers : s.overlay && s.overlay.effect ? [s.overlay] : [];
    const eff = EFFECTS[s.effect] ? s.effect : null;
    if (eff && old.length && !(out[eff] && out[eff].length)) {
      out[eff] = normalizeStack(old.map((L) => ({ effect: L.effect, params: (L.effectParams || {})[L.effect], mode: L.mode, opacity: L.opacity, on: L.on })));
    }
    return out;
  }

  // Helligkeit, die wirklich rausgeht: Master × Limiter (Blackout = 0)
  function outLevel(state) {
    if (state.blackout) return 0;
    const lim = state.output && state.output.limit != null ? clamp(Number(state.output.limit)) : 1;
    return clamp(Number(state.master)) * lim;
  }

  // ---------- Leistung ----------
  // Ungefähre Leistung pro Streifen in Watt aus den Ausgabewerten (inkl. Master, Blackout, Gamma).
  // Ohne eingetragene Leistung wird mit WATT_PER_PIXEL geschätzt.
  const WATT_PER_PIXEL = 0.3;
  function powerOf(state, map, colors) {
    const master = outLevel(state);
    const gamma = state.output.gamma ? 2.2 : 1;
    return state.fixtures.map((f, fi) => {
      const start = map.starts[fi], n = f.pixels;
      let sum = 0;
      for (let i = 0; i < n; i++) {
        const k = (start + i) * 3;
        if (k + 2 >= colors.length) break;
        sum += Math.pow(colors[k] * master, gamma) + Math.pow(colors[k + 1] * master, gamma) + Math.pow(colors[k + 2] * master, gamma);
      }
      const full = f.watts || n * WATT_PER_PIXEL;
      return { id: f.id, name: f.name, watts: n ? (full * sum) / (n * 3) : 0, estimated: !f.watts };
    });
  }

  class Renderer {
    constructor() { this.time = 0; this.wall = 0; this.colors = new Float32Array(0); this.tmp = [0, 0, 0]; }

    // Mit Wechsel/Überblendung: state.transition = { id, from: { effect, params }, at (ms), fade (ms) }
    // Vor "at" läuft noch der alte Effekt, danach wird über "fade" ms zum aktuellen Effekt übergeblendet.
    step(state, map, dt, identifyId, now) { return this.stepBase(state, map, dt, identifyId, now); }

    // Ein "Look": der Effekt plus sein Stapel weiterer Effekte (state.stacks[effect]), von unten nach oben gemischt.
    renderLook(state, map, dt, identifyId, now) {
      const c = this.render(state, map, dt, identifyId, now);
      const stack = !identifyId && state.stacks && state.stacks[state.effect];
      const rs = this.subRs || (this.subRs = new Map());
      this.drawn = [];
      if (!Array.isArray(stack) || !stack.length) { rs.clear(); return c; }
      const used = new Set();
      for (const L of stack) {
        if (!L || !EFFECTS[L.effect]) continue;
        // jeder Effekt im Stapel hat seinen eigenen Renderer (eigene Zeit), auch wenn er gerade aus ist
        let r = rs.get(L.id);
        if (!r || r.effectKey !== L.effect) { r = new Renderer(); r.effectKey = L.effect; r.downbeat = this.downbeat; rs.set(L.id, r); }
        used.add(L.id);
        const ls = { ...state, effect: L.effect, effectParams: { [L.effect]: L.params || {} }, transition: null, stacks: null };
        const top = r.render(ls, map, dt, null, now);
        if (L.on === false || !(L.opacity > 0)) continue;
        blendInto(c, top, L.mode, L.opacity);
        this.drawn.push([r, L.mode, L.opacity]);
      }
      for (const id of rs.keys()) if (!used.has(id)) rs.delete(id);
      return c;
    }


    stepBase(state, map, dt, identifyId, now) {
      const tr = state.transition;
      if (!tr || identifyId || now >= tr.at + tr.fade || !EFFECTS[tr.from && tr.from.effect]) {
        this.fromActive = false; // keine Überblendung (mehr) – der nächste Wechsel startet vom jetzt sichtbaren Effekt
        return this.renderLook(state, map, dt, identifyId, now);
      }
      if (this.trId !== tr.id) {
        // neuer Wechsel: der alte Effekt läuft in einem eigenen Renderer mit seiner bisherigen Zeit weiter (kein Neustart)
        this.trId = tr.id;
        const key = JSON.stringify(tr.from);
        const prev = this.from;
        // mitten in einer Überblendung, und es blendet weiter vom selben alten Effekt aus? Dann dessen Zeit behalten
        const same = !!prev && this.fromActive && key === this.fromKey;
        this.from = new Renderer();
        this.from.time = same ? prev.time : this.time;
        this.from.wall = same ? prev.wall : this.wall;
        this.from.subRs = same ? prev.subRs : this.subRs; // auch die Effekte im Stapel laufen weiter
        if (!same) this.subRs = null;
        this.from.downbeat = this.downbeat;
        this.fromKey = key;
      }
      this.fromActive = true;
      const fromState = { ...state, effect: tr.from.effect, effectParams: { [tr.from.effect]: tr.from.params || {} }, stacks: { [tr.from.effect]: tr.from.stack || [] }, transition: null };
      const a = this.from.renderLook(fromState, map, dt, null, now);
      if (now < tr.at) {
        // noch nicht dran: neuen Effekt erst ab dem Wechsel starten
        const n = a.length;
        if (this.colors.length !== n) this.colors = new Float32Array(n);
        this.colors.set(a);
        this.fn = this.from.fn; this.P = this.from.P; this.drawn = this.from.drawn; this.wall += dt;
        this.time = 0;
        return this.colors;
      }
      const fromColors = this.fromBuf && this.fromBuf.length === a.length ? this.fromBuf : (this.fromBuf = new Float32Array(a.length));
      fromColors.set(a);
      const b = this.renderLook(state, map, dt, identifyId, now);
      const t = tr.fade > 0 ? clamp((now - tr.at) / tr.fade) : 1;
      for (let k = 0; k < b.length; k++) b[k] = fromColors[k] + (b[k] - fromColors[k]) * t;
      return b;
    }

    // Flash: solange ein Flash-Preset gedrückt ist, überschreibt es alles andere.
    // flash = { id, effect, params } – jede neue id startet den Flash von vorn. Darunter läuft der normale Effekt weiter.
    stepFlash(state, map, dt, identifyId, now, flash) {
      const c = this.step(state, map, dt, identifyId, now);
      if (!flash || identifyId || !EFFECTS[flash.effect]) { this.flashR = null; return c; }
      if (!this.flashR || this.flashId !== flash.id) {
        this.flashR = new Renderer(); this.flashId = flash.id;
        this.flashR.downbeat = state.clock ? state.clock.downbeat : undefined;
      }
      const fs = { ...state, effect: flash.effect, effectParams: { [flash.effect]: flash.params || {} }, stacks: { [flash.effect]: flash.stack || [] }, transition: null };
      const f = this.flashR.renderLook(fs, map, dt, null, now);
      this.flashOver = flash.mode === 'over';
      if (!this.flashOver) return f;
      blendInto(c, f, 'normal', 1); // "legt sich drüber": Schwarz im Flash ist durchsichtig
      return c;
    }

    render(state, map, dt, identifyId, now) {
      const effect = EFFECTS[state.effect] ? state.effect : 'solid';
      const def = EFFECTS[effect];
      const P = resolveParams(state, effect);
      // "1" gesetzt: auch Effekte mit eigenem Tempo starten von vorn
      if (state.clock && state.clock.downbeat !== this.downbeat) {
        if (this.downbeat !== undefined) this.time = 0;
        this.downbeat = state.clock.downbeat;
      }
      if (P.sync && state.clock) this.time = clockBeats(state.clock, now) * (def.beat || 1) * P.mult;
      else this.time += dt * P.speed;
      this.wall += dt;
      const n = map.pixels.length;
      if (this.colors.length !== n * 3) this.colors = new Float32Array(n * 3);
      // identifyId: "streifenId" = Identifizieren, "streifenId#pixel" = Pixel suchen
      const idParts = identifyId ? String(identifyId).split('#') : [];
      // Plug-in-Gerät identifizieren ("p:plugin:id"): wie ein 1-Pixel-Streifen
      const idItem = identifyId && String(identifyId).startsWith('p:') ? map.pixels.find((p) => p.key === identifyId) : null;
      const idf = idItem ? idItem.f : identifyId ? state.fixtures.findIndex((f) => f.id === idParts[0]) : -1;
      const findPx = idParts[1] ? Number(idParts[1]) : 0;
      if (def.units) {
        const ids = new Map();
        const keyOf = P.unit === 'segment' ? (p) => (p.key !== undefined ? p.key : p.f) : (p) => p.f;
        for (const p of map.pixels) {
          if (p.off || (P.excluded && P.excluded.has(p.key))) continue;
          const key = keyOf(p);
          if (!ids.has(key)) ids.set(key, ids.size);
        }
        P.unitCount = ids.size;
        P.unitOf = (p) => { const i = ids.get(keyOf(p)); return i === undefined ? -1 : i; };
      }
      // Seitenverhältnis des Effektbereichs (für Mittelpunkte, Kreisbahnen …)
      const sp = map.space;
      P.kx = sp ? sp.w / sp.half : 2;
      P.ky = sp ? sp.h / sp.half : 2;
      // tatsächliche Ausdehnung der Pixel in Laufrichtung (für Balken: läuft genau von Kante zu Kante, ohne Leerlauf)
      let lo = Infinity, hi = -Infinity;
      for (const p of map.pixels) {
        if (p.off || (P.excluded && P.excluded.has(p.key))) continue;
        const v = P.proj(p); if (v < lo) lo = v; if (v > hi) hi = v;
      }
      if (!(hi >= lo)) { lo = -1; hi = 1; }
      P.lo = lo; P.hi = hi;
      P.tmp = [0, 0, 0];
      this.fn = def.fn; this.P = P;
      const c = this.colors, o = this.tmp, fn = def.fn, T = this.time;
      const blink = fract(this.wall * 1.5) < 0.5 ? 1 : 0;
      for (let k = 0; k < n; k++) {
        const p = map.pixels[k];
        // dauerhaft deaktivierte Abschnitte und für diesen Effekt abgewählte Abschnitte bleiben aus
        if ((p.off && idf < 0) || (P.excluded && idf < 0 && P.excluded.has(p.key))) {
          c[k * 3] = c[k * 3 + 1] = c[k * 3 + 2] = 0;
          continue;
        }
        if (idf >= 0) {
          // Identifizieren: Anfang grün, Ende rot, Rest blinkt weiß, alle anderen Streifen aus
          if (p.f !== idf) { o[0] = o[1] = o[2] = 0; }
          else if (findPx) {
            // Pixel suchen: gesuchtes Pixel weiß, jedes 10. schwach rot, Anfang schwach grün
            if (p.i === findPx - 1) { o[0] = o[1] = o[2] = 1; }
            else if ((p.i + 1) % 10 === 0) { o[0] = 0.35; o[1] = 0; o[2] = 0; }
            else if (p.i === 0) { o[0] = 0; o[1] = 0.35; o[2] = 0; }
            else { o[0] = o[1] = o[2] = 0; }
          }
          else if (p.item) { o[0] = o[1] = o[2] = blink; }
          else if (p.i === 0) { o[0] = 0; o[1] = 1; o[2] = 0; }
          else if (p.i === p.n - 1) { o[0] = 1; o[1] = 0; o[2] = 0; }
          else { o[0] = o[1] = o[2] = 0.35 * blink; }
        } else {
          o[0] = o[1] = o[2] = 0;
          fn(p, T, P, o);
        }
        c[k * 3] = clamp(o[0]); c[k * 3 + 1] = clamp(o[1]); c[k * 3 + 2] = clamp(o[2]);
      }
      return c;
    }

    // Effektfarbe an einem beliebigen Punkt (für die Hintergrund-Vorschau), nach step() aufrufen
    sample(p, o) {
      if (this.flashR && !this.flashOver) return this.flashR.sample(p, o); // Flash gedrückt: Vorschau zeigt den Flash
      o[0] = o[1] = o[2] = 0;
      if (this.fn) this.fn(p, this.time, this.P, o);
      const t = this.ovTmp || (this.ovTmp = [0, 0, 0]);
      if (this.drawn && this.drawn.length) {
        for (let j = 0; j < 3; j++) o[j] = clamp(o[j]);
        for (const [r, mode, op] of this.drawn) {
          if (!r.fn) continue;
          t[0] = t[1] = t[2] = 0;
          r.fn(p, r.time, r.P, t);
          for (let j = 0; j < 3; j++) t[j] = clamp(t[j]);
          blendInto(o, t, mode, op);
        }
      }
      if (this.flashR && this.flashOver) {
        const f = this.flashTmp || (this.flashTmp = [0, 0, 0]);
        this.flashR.sample(p, f);
        for (let j = 0; j < 3; j++) { o[j] = clamp(o[j]); f[j] = clamp(f[j]); }
        blendInto(o, f, 'normal', 1);
      }
    }
  }

  // Farben -> DMX-Universen (Map: Universum -> Uint8Array(512))
  function toUniverses(state, map, colors) {
    const unis = new Map();
    const master = outLevel(state);
    const gamma = state.output.gamma ? 2.2 : 1;
    const get = (u) => { let b = unis.get(u); if (!b) { b = new Uint8Array(512); unis.set(u, b); } return b; };
    state.fixtures.forEach((f, fi) => {
      const start = map.starts[fi];
      const idx = [...f.order].map((ch) => 'RGB'.indexOf(ch));
      for (let i = 0; i < f.pixels; i++) {
        const [u, ch] = pixelAddress(f, i);
        const buf = get(u), k = (start + i) * 3;
        for (let j = 0; j < 3; j++) {
          buf[ch + j] = Math.round(255 * Math.pow(colors[k + idx[j]] * master, gamma));
        }
      }
    });
    return unis;
  }

  // ---------- Pools (Cue-Listen aus Tags) ----------
  // Alle Presets, die einen der Tags des Pools tragen – in der gespeicherten Reihenfolge, neue hinten dran
  function poolPresets(state, pool) {
    // Flash-Presets laufen nie in Pools – sie sind nur zum Drücken da
    const match = state.presets.filter((p) => !p.flash && p.tags.some((t) => pool.tags.includes(t)));
    const pos = new Map(pool.order.map((id, i) => [id, i]));
    return match.slice().sort((a, b) => (pos.has(a.id) ? pos.get(a.id) : 1e9) - (pos.has(b.id) ? pos.get(b.id) : 1e9));
  }

  // Zeitpunkt (ms) des nächsten Wechsels laut Einstellung "Wechsel auf …", gezählt ab START
  function quantTime(clock, quant, now) {
    if (quant === 'now' || !clock) return now;
    const beats = clockBeats(clock, now);
    const unit = quant === 'beat' ? 1 : quant === 'bar' ? 4 : 4 * Number(quant);
    let target = Math.ceil(beats / unit - 1e-6) * unit;
    if (target - beats < 0.02) target = beats; // genau auf der Grenze: sofort
    return clock.anchor + (target / clock.bpm) * 60000;
  }

  // Zeitpunkt (ms) des automatischen Weiterschaltens: nächste Phrasengrenze (pool.auto Takte, gezählt ab START)
  function nextAutoAt(state, pool, startMs) {
    if (!pool || !pool.auto || !state.clock) return null;
    const unit = pool.auto * 4;
    const b = clockBeats(state.clock, startMs);
    const target = (Math.floor(b / unit + 1e-3) + 1) * unit;
    return state.clock.anchor + (target / state.clock.bpm) * 60000;
  }

  // Effekt-Pools sind vorerst ausgeblendet: kein Pool läuft, die Pools selbst bleiben im Projekt gespeichert
  const POOLS = false;
  // Überblendzeit: bis 60 s. Die Regler haben eine Kurve – die linke Hälfte deckt 0–10 s ab (fein), die rechte 10–60 s
  const XFADE_MAX = 60;
  const XFADE_CURVE = Math.log(XFADE_MAX / 10) / Math.log(2);
  const xfadeFromPos = (pos) => { const v = XFADE_MAX * Math.pow(clamp(Number(pos) || 0), XFADE_CURVE); return v < 10 ? Math.round(v * 10) / 10 : Math.round(v); };
  const xfadeToPos = (sec) => Math.pow(clamp((Number(sec) || 0) / XFADE_MAX), 1 / XFADE_CURVE);

  // Überblendung vom gerade Sichtbaren zum nächsten Effekt (fadeSec Sekunden ab "at"), oder null = harter Schnitt
  function fadeTransition(state, now, at, fadeSec) {
    const tr = state.transition;
    // was gerade sichtbar ist, wird zum Ausgangspunkt der Überblendung
    // (mitten in einer Überblendung: der Teil, der gerade überwiegt)
    const mid = tr && tr.fade > 0 && now < tr.at + tr.fade && (now - tr.at) / tr.fade < 0.5;
    const from = tr && (now < tr.at || mid) ? tr.from : { effect: state.effect, params: JSON.parse(JSON.stringify(state.effectParams[state.effect] || {})), stack: JSON.parse(JSON.stringify((state.stacks || {})[state.effect] || [])) };
    const fade = Math.round((fadeSec || 0) * 1000);
    return at > now + 5 || fade > 0 ? { id: newId(), from, at, fade } : null;
  }

  // Preset abspielen (mit Überblendung). at = Zeitpunkt des Wechsels in ms
  function applyPreset(state, preset, pool, now, at) {
    // Überblenden: die Zeit des Pools, aber mindestens die allgemeine Überblendzeit (state.xfade, "Soft Switch")
    state.transition = fadeTransition(state, now, at, Math.max(pool ? pool.fade : 0, state.xfade || 0));
    state.effect = preset.effect;
    state.effectParams[preset.effect] = JSON.parse(JSON.stringify(preset.params || {}));
    state.stacks = state.stacks || {};
    state.stacks[preset.effect] = JSON.parse(JSON.stringify(preset.stack || []));
    // seq zählt jeden Wechsel – so erkennen Browser und Server, wer den neueren Stand hat
    const prevPresetId = state.live ? state.live.presetId : null;
    state.live = { poolId: pool ? pool.id : null, presetId: preset.id, prevPresetId, history: [], nextAt: pool ? nextAutoAt(state, pool, at) : null, startAt: at, seq: (state.live && state.live.seq || 0) + 1 };
  }

  // Pool abspielen: dir 0 = starten, 1 = weiter, -1 = zurück. Gibt das neue Preset zurück (oder null, wenn leer)
  function cuePool(state, pool, dir, now, at) {
    const list = poolPresets(state, pool);
    if (!list.length) return null;
    const live = state.live.poolId === pool.id;
    const cur = live ? list.findIndex((p) => p.id === state.live.presetId) : -1;
    const hist = live && Array.isArray(state.live.history) ? state.live.history.slice(-30) : [];
    const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];
    let next;
    if (!live || dir === 0) {
      hist.length = 0;
      next = pool.mode === 'random' ? pick(list) : list[0];
    } else if (pool.mode === 'random') {
      if (dir < 0) next = list.find((p) => p.id === hist.pop()) || list[Math.max(0, cur)];
      else {
        const others = list.filter((_, i) => i !== cur);
        next = others.length ? pick(others) : list[0];
        if (cur >= 0) hist.push(list[cur].id);
      }
    } else {
      next = list[cur < 0 ? 0 : (cur + dir + list.length) % list.length];
    }
    applyPreset(state, next, pool, now, at);
    state.live.history = hist;
    return next;
  }

  // Automatisch weiterschalten, wenn die Zeit gekommen ist. true = Zustand wurde geändert
  function autoAdvance(state, now) {
    const live = state.live;
    if (!live || !live.poolId || !live.nextAt || now < live.nextAt) return false;
    const pool = state.pools.find((p) => p.id === live.poolId);
    if (!pool || !pool.auto) { live.nextAt = null; return true; }
    return !!cuePool(state, pool, 1, now, live.nextAt);
  }

  function livePatch(state) {
    return { effect: state.effect, params: state.effectParams[state.effect] || {}, stack: (state.stacks || {})[state.effect] || [], live: state.live, transition: state.transition };
  }
  function applyLivePatch(state, patch) {
    if (!patch || !EFFECTS[patch.effect]) return;
    state.effect = patch.effect;
    state.effectParams[patch.effect] = patch.params || {};
    state.live = patch.live;
    state.transition = patch.transition;
    state.stacks = state.stacks || {};
    state.stacks[patch.effect] = Array.isArray(patch.stack) ? patch.stack : [];
  }

  // ---------- Projektzustand ----------
  const num = (v, d) => (Number.isFinite(Number(v)) && v !== '' && v !== null ? Number(v) : d);
  const int = (v, lo, hi, d) => Math.min(hi, Math.max(lo, Math.round(num(v, d))));
  const isHex = (v) => /^#[0-9a-f]{6}$/i.test(String(v));

  function newId() { return 'f' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6); }

  function normalizeSeg(s, n, a) {
    s = s || {};
    if (s.cable) {
      // Kabel: Verbindungsstück ohne Pixel, Länge frei
      return { n: 0, a: normAngle(a), cable: true, len: Math.max(0, Math.min(10000, num(s.len, 10))), id: typeof s.id === 'string' && s.id ? s.id : newId(), name: '', off: false };
    }
    return {
      n, a: normAngle(a),
      id: typeof s.id === 'string' && s.id ? s.id : newId(),
      name: typeof s.name === 'string' ? s.name : '',
      off: !!s.off,
    };
  }

  // Anzeigename eines Abschnitts (automatisch "Abschnitt 1", "Abschnitt 2" …)
  function segName(f, k) {
    const sg = f.segs[k];
    if (sg.cable) return 'Kabel';
    if ((sg.name || '').trim()) return sg.name.trim();
    const pixelSegs = f.segs.filter((x) => !x.cable);
    if (pixelSegs.length === 1) return 'Ganzer Streifen';
    return `Abschnitt ${f.segs.slice(0, k).filter((x) => !x.cable).length + 1}`;
  }

  function normalizeFixture(f, i) {
    f = f || {};
    let start, segs, pitch;
    if (Array.isArray(f.segs) && f.segs.length && Array.isArray(f.start)) {
      start = [num(f.start[0], 0), num(f.start[1], 0)];
      segs = f.segs.map((s) => normalizeSeg(s, int(s && s.n, 1, 2000, 1), num(s && s.a, 0)));
      pitch = Math.max(0.1, Math.min(100, num(f.pitch, 3.2)));
    } else {
      // Ältere Projekte: Punkte (bzw. x1/y1 – x2/y2) mit frei verteilten Pixeln
      let points = Array.isArray(f.points)
        ? f.points.filter((p) => Array.isArray(p) && p.length >= 2).map((p) => [num(p[0], 0), num(p[1], 0)])
        : null;
      if (!points || points.length < 2) points = [[num(f.x1, 0), num(f.y1, 0)], [num(f.x2, 100), num(f.y2, 0)]];
      const pixels = int(f.pixels, points.length - 1, 2000, 50);
      let counts = Array.isArray(f.counts) && f.counts.length === points.length - 1
        ? f.counts.map((c) => int(c, 1, 2000, 1)) : null;
      if (counts && counts.reduce((a, b) => a + b, 0) !== pixels) counts = null;
      if (!counts) counts = distributeCounts(points, pixels);
      let L = 0;
      for (let k = 1; k < points.length; k++) L += Math.hypot(points[k][0] - points[k - 1][0], points[k][1] - points[k - 1][1]);
      pitch = L > 0 ? Math.round((L / pixels) * 100) / 100 : 3.2;
      start = points[0];
      segs = counts.map((n, k) => ({
        ...normalizeSeg(null, n, (Math.atan2(points[k + 1][1] - points[k][1], points[k + 1][0] - points[k][0]) * 180) / Math.PI),
      }));
    }
    // max. 2000 Pixel insgesamt
    let total = 0;
    segs = segs.filter((s) => (total += s.n) <= 2000 || ((s.n -= total - 2000) > 0 && (total = 2000)));
    if (!segs.some((sg) => !sg.cable)) segs = [normalizeSeg(null, 50, 0)];
    while (segs.length && segs[0].cable) segs.shift();          // Kabel nur zwischen Abschnitten
    while (segs.length && segs[segs.length - 1].cable) segs.pop();
    // doppelte Abschnitts-IDs vermeiden (z. B. nach Duplizieren)
    const seen = new Set();
    for (const sg of segs) { if (seen.has(sg.id)) sg.id = newId(); seen.add(sg.id); }
    return layout({
      id: String(f.id || newId()),
      name: String(f.name ?? `Streifen ${i + 1}`),
      universe: int(f.universe, 0, 32767, 0),
      address: int(f.address, 1, 510, 1),
      order: ORDERS.includes(f.order) ? f.order : 'BGR',
      watts: Number(f.watts) > 0 ? Math.min(5000, Number(f.watts)) : null, // Leistung bei vollem Weiß (für die Watt-Anzeige)
      pitch,
      start,
      segs,
    });
  }

  const DEFAULT_VIEW = { grid: true, gridOpacity: 0.5, gridWidth: 1, gridColor: '#ffffff', gridMajor: true, labels: true, bg: true, bgOpacity: 0.35 };

  function defaultState() {
    return {
      version: 2,
      stage: { w: 200, h: 120, grid: 5, space: 'stage' },
      view: { ...DEFAULT_VIEW },
      output: { ip: '255.255.255.255', enabled: true, fps: 40, gamma: true, spread: false, artsync: false, limit: 1 },
      clock: { bpm: 120, anchor: 0, downbeat: 0 },
      master: 1,
      blackout: false,
      fixtures: [0, 1, 2, 3].map((k) => normalizeFixture({
        id: 's' + (k + 1), name: `Streifen ${k + 1}`, universe: k, address: 1, order: 'BGR',
        pitch: 3.2, start: [20, 22 + k * 25], segs: [{ n: 50, a: 0 }],
      }, k)),
      effect: 'rainbow',
      effectParams: {},
      presets: [],
      stacks: {},
      project: { name: 'Unbenannt', savedSig: null },
      pools: [],
      live: { poolId: null, presetId: null, history: [], nextAt: null, seq: 0 },
      quant: 'bar',
      xfade: 0,
      transition: null,
      recentColors: [],
      pins: [],
      plugins: {},
      midi: { mappings: [], profiles: [], feedback: true },
    };
  }

  // MIDI: Zuordnungen "Nachricht -> Ziel", gespeicherte Belegungen, LED-Rückmeldung an/aus
  function normalizeMappings(list) {
    return Array.isArray(list)
      ? list.filter((m) => m && /^([nc]:\d+:\d+|k:[^\s]{1,40})$/.test(m.msg) && typeof m.target === 'string' && m.target).map((m) => ({ msg: m.msg, target: m.target })) // k: = Taste der Tastatur
      : [];
  }
  function normalizeMidi(m) {
    m = m && typeof m === 'object' ? m : {};
    return {
      mappings: normalizeMappings(m.mappings),
      profiles: Array.isArray(m.profiles)
        ? m.profiles.filter((p) => p && p.id).map((p) => ({ id: String(p.id), name: String(p.name || 'Belegung'), mappings: normalizeMappings(p.mappings) }))
        : [],
      feedback: m.feedback !== false,
    };
  }

  function normalizeState(s) {
    const d = defaultState();
    s = s && typeof s === 'object' ? s : {};
    const v = s.view || {};
    return {
      version: 2,
      stage: {
        w: Math.max(1, num(s.stage?.w, d.stage.w)),
        h: Math.max(1, num(s.stage?.h, d.stage.h)),
        grid: Math.max(0.1, num(s.stage?.grid, d.stage.grid)),
        space: s.stage?.space === 'fixtures' ? 'fixtures' : 'stage',
      },
      view: {
        grid: v.grid !== false,
        gridOpacity: clamp(num(v.gridOpacity, DEFAULT_VIEW.gridOpacity)),
        gridWidth: clamp(num(v.gridWidth, DEFAULT_VIEW.gridWidth), 0.25, 4),
        gridColor: isHex(v.gridColor) ? v.gridColor : DEFAULT_VIEW.gridColor,
        gridMajor: v.gridMajor !== false,
        labels: v.labels !== false,
        bg: v.bg !== false,
        bgOpacity: clamp(num(v.bgOpacity, DEFAULT_VIEW.bgOpacity)),
      },
      output: {
        ip: String(s.output?.ip ?? d.output.ip).trim(),
        enabled: s.output?.enabled !== false,
        fps: int(s.output?.fps, 1, 60, 40),
        gamma: s.output?.gamma !== false,
        spread: !!s.output?.spread,   // Universen eines Bildes mit kleinem Abstand senden statt alle auf einmal
        artsync: !!s.output?.artsync, // nach jedem Bild ArtSync senden (Decoder gibt alle Universen gleichzeitig aus)
        limit: clamp(num(s.output?.limit, 1), 0.05, 1), // Helligkeits-Limiter: Master 100 % = dieser Wert
      },
      clock: {
        bpm: clamp(num(s.clock?.bpm, 120), 20, 300),
        anchor: num(s.clock?.anchor, 0),
        downbeat: num(s.clock?.downbeat, 0), // ändert sich, wenn die "1" gesetzt wird
      },
      master: clamp(num(s.master, 1)),
      blackout: !!s.blackout,
      fixtures: Array.isArray(s.fixtures) ? s.fixtures.map(normalizeFixture) : d.fixtures,
      effect: EFFECTS[s.effect] ? s.effect : d.effect,
      effectParams: s.effectParams && typeof s.effectParams === 'object' ? s.effectParams : {},
      presets: Array.isArray(s.presets) ? s.presets.filter((p) => p && EFFECTS[p.effect]).map((p) => ({
        ...p,
        id: typeof p.id === 'string' && p.id ? p.id : newId(),
        name: String(p.name || 'Preset'),
        tags: Array.isArray(p.tags) ? [...new Set(p.tags.map((t) => String(t).trim()).filter(Boolean))] : [],
        flash: !!p.flash,
        flashMode: p.flashMode === 'over' ? 'over' : 'replace', // Flash: alles überschreiben oder sich drüberlegen
        pinned: !!p.pinned, // angepinnt: steht in der Clip-Leiste immer vorne
        stack: normalizeStack(p.stack),
      })) : [],
      pools: Array.isArray(s.pools) ? s.pools.filter((p) => p && p.id).map((p) => ({
        id: String(p.id),
        name: String(p.name || 'Pool'),
        tags: Array.isArray(p.tags) ? p.tags.map(String) : [],
        order: Array.isArray(p.order) ? p.order.map(String) : [],
        mode: p.mode === 'random' ? 'random' : 'seq',
        fade: Math.max(0, Math.min(20, num(p.fade, 0))),
        auto: [0, 1, 2, 4, 8, 16, 32].includes(Number(p.auto)) ? Number(p.auto) : 0,
      })) : [],
      live: s.live && typeof s.live === 'object'
        ? { poolId: (POOLS && s.live.poolId) || null, presetId: s.live.presetId || null, history: Array.isArray(s.live.history) ? s.live.history.slice(-30) : [], nextAt: POOLS && Number.isFinite(Number(s.live.nextAt)) && s.live.nextAt !== null ? Number(s.live.nextAt) : null, startAt: num(s.live.startAt, 0), prevPresetId: s.live.prevPresetId || null, clickAt: num(s.live.clickAt, 0), seq: num(s.live.seq, 0) }
        : { poolId: null, presetId: null, history: [], nextAt: null, seq: 0 },
      xfade: Math.max(0, Math.min(XFADE_MAX, num(s.xfade, 0))),
      quant: ['now', 'beat', 'bar', '2', '4', '8', '16'].includes(s.quant) ? s.quant : 'bar',
      transition: s.transition && s.transition.from && EFFECTS[s.transition.from.effect]
        ? { id: String(s.transition.id || ''), from: { effect: s.transition.from.effect, params: s.transition.from.params || {}, stack: normalizeStack(s.transition.from.stack) }, at: num(s.transition.at, 0), fade: Math.max(0, num(s.transition.fade, 0)) }
        : null,
      stacks: normalizeStacks(s),
      project: { name: String((s.project && s.project.name) || 'Unbenannt').slice(0, 60), savedSig: (s.project && typeof s.project.savedSig === 'string') ? s.project.savedSig : null },
      recentColors: Array.isArray(s.recentColors) ? s.recentColors.filter(isHex).slice(0, 12) : [],
      pins: Array.isArray(s.pins) ? [...new Set(s.pins.filter((k) => EFFECTS[k]))] : [], // angepinnte Effekte
      midi: normalizeMidi(s.midi),
      plugins: normalizePlugins(s.plugins), // Daten der Plug-ins (z. B. DMX-Spots)
      preview: normalizePreview(s.preview), // LED-Vorschau: Aufbauten (nur Ansicht, ändert das Mapping nicht)
    };
  }

  return {
    POOLS, fmtParam, XFADE_MAX, XFADE_CURVE, xfadeFromPos, xfadeToPos, ORDERS, MULTS, PARAMS, EFFECTS, BLEND_MODES, Renderer, blendInto, powerOf, outLevel, WATT_PER_PIXEL, normalizeStack, buildMap, effectSpace, placeInSpace, toUniverses,
    layout, normAngle, kinkAfterPixel, moveKink, insertCable, removeCable, kinkAtSegment, removeKink, straighten, setTotalPixels, setSegmentPixels, setPitch,
    rotateFixture, reverseFixture, segLength, segName, pixelAddress, fixtureUniverses, universeUsage,
    normalizePreview, registerPlugin, pluginList, pluginItems, pluginData, itemKey, itemColors, fieldValue, normalizePlugins,
    fixtureLength, getParam, paramVisible, canSync, poolPresets, quantTime, nextAutoAt, fadeTransition, applyPreset, cuePool, autoAdvance, livePatch, applyLivePatch, normalizeMappings, clockBeats, setBpm, defaultState, normalizeState, normalizeFixture, newId, DEFAULT_VIEW,
  };
});
