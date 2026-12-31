// Twilight-Plug-in „DMX-Spots“ – Beschreibung
// Wird vom Server und vom Browser geladen. Legt fest, welche Einstellungen ein Spot hat.
// Ein Spot steht wie ein einzelner, großer Pixel im Mapping und nimmt die Effektfarbe an seiner Stelle an.
(function (factory) {
  const Engine = typeof module === 'object' && module.exports ? require('../../public/engine.js') : window.Engine;
  factory(Engine);
})(function (E) {
  'use strict';

  // Kanalbelegungen: ein Buchstabe pro DMX-Kanal
  //   R G B = Farben, W = Weiß, D = Dimmer (immer voll), S = Strobe (immer aus), 0 = Kanal bleibt 0, F = immer voll (255)
  const LAYOUTS = [
    ['R G B', 'R G B (3 Kanäle)'],
    ['D R G B', 'Dimmer R G B (4 Kanäle)'],
    ['R G B D', 'R G B Dimmer (4 Kanäle)'],
    ['D R G B S', 'Dimmer R G B Strobe (5 Kanäle)'],
    ['R G B D S', 'R G B Dimmer Strobe (5 Kanäle)'],
    ['D R G B S 0 0', 'Dimmer R G B Strobe Modus Tempo (7 Kanäle)'],
    ['R G B W', 'R G B W (4 Kanäle)'],
    ['D R G B W', 'Dimmer R G B W (5 Kanäle)'],
    ['D R G B W S', 'Dimmer R G B W Strobe (6 Kanäle)'],
    ['custom', 'Eigene Belegung …'],
  ];

  // Gerätetypen. Strobo und Nebel haben eine feste Belegung laut Handbuch.
  const KINDS = [
    ['spot', 'RGB-Spot'],
    ['strobe', 'Strobo'],
    ['fog', 'Nebel (NSF-100)'],
  ];
  const kindOf = (it) => (it.kind === 'strobe' || it.kind === 'fog' ? it.kind : 'spot');
  // Strobo-Modelle (Varytec Colors). Die Strobo-Clips steuern alle Strobos, egal welches Modell.
  const MODELS = [['nerve', 'NerveStrobe HP (12CH)'], ['sonic', 'SonicStrobe (13CH)']];
  const modelOf = (it) => (it.model === 'sonic' ? 'sonic' : 'nerve');
  const sizeOf = (it) => (kindOf(it) === 'fog' ? 8 : modelOf(it) === 'sonic' ? 13 : 12);

  // NerveStrobe HP im 12-Kanal-Modus:
  //   1 Weiß-Balken Dimmer · 2 Weiß-Balken Strobe · 3 Blitzdauer · 4 Wash Dimmer · 5 Wash Strobe
  //   6–9 Wash R G B W · 10 Farbmakro (0 = aus) · 11 Pattern (0 = aus) · 12 Pattern-Tempo
  // Strobe-Kanal: 128…250 = 1…20 Hz, 0…5 = dauerhaft an
  const hzValue = (hz) => Math.round(128 + (Math.min(20, Math.max(1, hz)) - 1) / 19 * 122);
  // Blitzdauer (Kanal 3: 7 ms … 650 ms). Sie richtet sich nach dem Tempo: Ein Blitz ist immer deutlich kürzer
  // als der Abstand bis zum nächsten – sonst laufen die Blitze ineinander und das Strobo wirkt unregelmäßig.
  //   Kurz = so kurz wie möglich · Mittel = 15 % des Abstands (höchstens 60 ms) · Lang = 30 % (höchstens 150 ms)
  function pulseMs(pulse, hz) {
    const period = 1000 / Math.min(20, Math.max(1, hz));
    if (pulse === 'short') return 7;
    return pulse === 'long' ? Math.min(150, period * 0.3) : Math.min(60, period * 0.15);
  }
  const pulseValue = (pulse, hz) => Math.max(0, Math.min(255, Math.round((pulseMs(pulse, hz) - 7) / 643 * 255)));

  // SonicStrobe im 13-Kanal-Modus:
  //   1 Strobe-LED (weiß) Intensität · 2 Strobe-LED Strobe · 3 Blitzdauer · 4 Effekt-LED Intensität · 5 Effekt-LED Strobe
  //   6–8 Effekt-LED R G B · 9 Programme (0 = aus) · 10 Programm-Tempo · 11 Mischfarben · 12 Hintergrund · 13 Richtung
  // Strobe-Kanal: 0…8 = kein Strobe (dauerhaft), 9…255 = langsam → schnell (bis 20 Hz). Das Handbuch nennt keine
  // Hz-Werte – die Umrechnung ist daher gleichmäßig verteilt angenommen.
  const sonicHz = (hz) => Math.round(9 + (Math.min(20, Math.max(1, hz)) - 1) / 19 * 246);
  function sonicValues(item, rgb, st, L) {
    const v = new Array(13).fill(0);
    if (st && L > 0) {
      const [r, g, b] = hexRgb(st.color), sv = sonicHz(st.hz);
      v[0] = st.whiteBar ? Math.round(255 * L) : 0; v[1] = sv; v[2] = pulseValue(st.pulse, st.hz); // Skala laut Handbuch unbekannt – wie beim NerveStrobe angenommen
      v[3] = Math.round(255 * L); v[4] = sv; v[5] = r; v[6] = g; v[7] = b;
    } else if (item.identify || item.idle === 'effect') {
      v[3] = 255; v[5] = rgb[0]; v[6] = rgb[1]; v[7] = rgb[2]; // Effekt-LEDs leuchten dauerhaft
    }
    return v;
  }
  function hexRgb(hex) { const n = parseInt(String(hex || '#ffffff').slice(1), 16) || 0; return [(n >> 16) & 255, (n >> 8) & 255, n & 255]; }
  const dmx10 = (x) => (x < 1 ? 0 : Math.round(10 + Math.min(255, x) / 255 * 245));
  function rgbw([r, g, b]) { const w = Math.min(r, g, b); return [r - w, g - w, b - w, w]; }

  // Blitze pro Sekunde eines Strobo-Clips: frei oder im Takt (BPM)
  function clipHz(clip, bpm) {
    if (clip.sync === 'free') return clip.hz;
    return Math.min(20, Math.max(1, (Number(bpm) || 120) / 60 * Number(clip.sync)));
  }

  // ctx: { strobe: null oder { hz, color, level, whiteBar, pulse }, fog: an/aus, level: Master 0–1 }
  function deviceValues(item, rgb, ctx) {
    const kind = kindOf(item);
    if (kind === 'strobe') {
      const st = ctx.strobe;
      const L = st ? ctx.level * st.level : 0;
      if (modelOf(item) === 'sonic') return sonicValues(item, rgb, st, L);
      const v = new Array(12).fill(0);
      if (st && L > 0) {
        const [r, g, b, w] = rgbw(hexRgb(st.color));
        const sv = hzValue(st.hz);
        v[0] = st.whiteBar ? Math.round(255 * L) : 0; v[1] = sv; v[2] = pulseValue(st.pulse, st.hz);
        v[3] = Math.round(255 * L); v[4] = sv;
        v[5] = r; v[6] = g; v[7] = b; v[8] = w;
      } else if (item.identify || item.idle === 'effect') {
        // ohne Strobo: Wash leuchtet dauerhaft in der Effektfarbe (bzw. weiß beim Identifizieren)
        const [r, g, b, w] = rgbw(rgb);
        v[1] = 0; v[3] = 255; v[4] = 0; v[5] = r; v[6] = g; v[7] = b; v[8] = w;
      }
      return v;
    }
    if (kind === 'fog') {
      // NSF-100: 1 Nebel (ab 10 an) · 2–4 LEDs R G B · 5 Farbmischung · 6 Farbwechsel · 7 Strobe · 8 Masterdimmer
      // Bei den LED-Kanälen ist 0…9 = aus, 10…255 = 1…100 % – daher die Umrechnung mit dmx10().
      const v = new Array(8).fill(0), lt = ctx.fogLight;
      if (ctx.fog) v[0] = 255;
      let col = null, L = 0;
      if (item.identify) { col = [255, 255, 255]; L = 1; } // Identifizieren: nur die LEDs, nie Nebel
      else if (lt && lt.light !== 'off') { col = lt.light === 'effect' ? rgb : hexRgb(lt.color); L = lt.light === 'effect' ? lt.level : ctx.level * lt.level; }
      else if (item.idle === 'effect') { col = rgb; L = 1; } // Effektfarbe enthält Master und Blackout schon
      if (col && L > 0 && Math.max(...col) > 0) { v[1] = dmx10(col[0]); v[2] = dmx10(col[1]); v[3] = dmx10(col[2]); v[7] = dmx10(255 * L); }
      return v;
    }
    return null;
  }

  // Belegung als Liste von Kanälen, z. B. ['D','R','G','B']
  function channels(item) {
    const kind = kindOf(item);
    if (kind !== 'spot') return new Array(sizeOf(item)).fill('0');
    const text = item.layout === 'custom' ? item.custom : item.layout;
    const list = String(text || '').toUpperCase().split(/[\s,;]+/).filter(Boolean)
      .map((c) => (/^[RGBWDSF0]$/.test(c) ? c : '0'));
    return list.length ? list.slice(0, 32) : ['R', 'G', 'B'];
  }

  // Farbe (0–255) in die DMX-Kanäle eines Spots schreiben
  function writeChannels(buf, item, rgb) {
    const chs = channels(item);
    const hasW = chs.includes('W');
    let [r, g, b] = rgb, w = 0;
    if (hasW) { w = Math.min(r, g, b); r -= w; g -= w; b -= w; } // Weißanteil auf die weiße LED legen
    chs.forEach((c, k) => {
      const i = item.address - 1 + k;
      if (i < 0 || i >= 512) return;
      buf[i] = c === 'R' ? r : c === 'G' ? g : c === 'B' ? b : c === 'W' ? w : c === 'D' || c === 'F' ? 255 : 0;
    });
  }

  E.registerPlugin({
    id: 'dmx-spots',
    name: 'DMX-Spots',
    version: '1.0',
    item: { label: 'DMX-Gerät', plural: 'DMX-Geräte', add: '+ Neues DMX-Gerät' },
    // Einstellungen je Spot
    fields: [
      { key: 'kind', label: 'Gerät', type: 'select', options: KINDS, default: 'spot',
        title: 'RGB-Spot: nimmt die Effektfarbe an. Strobo und Nebel: werden mit DMX-Clips gesteuert (Fenster Clips → DMX)' },
      { key: 'model', label: 'Modell', type: 'select', options: MODELS, default: 'nerve',
        title: 'Varytec Colors NerveStrobe HP oder SonicStrobe – am Gerät den passenden DMX-Modus einstellen', show: (it) => kindOf(it) === 'strobe' },
      { key: 'address', label: 'DMX-Adresse', type: 'number', min: 1, max: 512, default: 1, title: 'Startadresse, wie am Spot eingestellt (z. B. „A001“ oder „d001“)' },
      { key: 'layout', label: 'Kanäle', type: 'select', options: LAYOUTS, default: 'R G B', title: 'DMX-Modus des Spots – steht im Handbuch (z. B. „3CH“ oder „7CH“)', show: (it) => kindOf(it) === 'spot' },
      { key: 'custom', label: 'Belegung', type: 'text', default: 'D R G B S 0 0', placeholder: 'z. B. D R G B S 0 0',
        title: 'Ein Buchstabe pro Kanal: R G B W = Farben, D = Dimmer (voll), S = Strobe (aus), F = immer voll, 0 = aus',
        show: (it) => kindOf(it) === 'spot' && it.layout === 'custom' },
      { key: 'idle', label: 'Sonst', type: 'select', default: 'off', options: [['off', 'Aus'], ['effect', 'Effektfarbe (wie ein Spot)']],
        title: 'Was die LEDs zeigen, solange kein Clip läuft', show: (it) => kindOf(it) !== 'spot' },
      { key: 'maxFog', label: 'Max. Sekunden', type: 'number', min: 1, max: 120, default: 15, unit: 's',
        title: 'Sicherheit: länger nebelt es am Stück nicht, auch wenn ein Clip hängt. Danach einmal loslassen und neu drücken',
        show: (it) => kindOf(it) === 'fog' },
    ],
    // DMX-Clips (Fenster Clips → DMX): wie Flash-Presets – gedrückt halten (oder an/aus) startet sie.
    // Strobo-Clips steuern alle Strobos, Nebel-Clips alle Nebelmaschinen.
    clips: {
      label: 'DMX',
      kinds: [
        { kind: 'strobe', label: 'Strobo', fields: [
          { key: 'sync', label: 'Tempo', type: 'select', default: '4', options: [['free', 'Frei (Hz)'], ['1', '1 Blitz pro Beat'], ['2', '2 pro Beat (1/8)'], ['4', '4 pro Beat (1/16)'], ['8', '8 pro Beat (1/32)']],
            title: 'Im Takt: folgt dem BPM oben (höchstens 20 Blitze pro Sekunde)' },
          { key: 'hz', label: 'Blitze/s', type: 'range', min: 1, max: 20, step: 0.5, default: 10, unit: 'Hz', show: (c) => c.sync === 'free' },
          { key: 'level', label: 'Helligkeit', type: 'range', min: 0, max: 1, step: 0.01, default: 1, unit: '%' },
          { key: 'color', label: 'Farbe', type: 'color', default: '#ffffff' },
          { key: 'whiteBar', label: 'Weiße LEDs', type: 'check', default: true, title: 'Die hellen weißen Strobe-LEDs blitzen mit (NerveStrobe: Mittelbalken)' },
          { key: 'pulse', label: 'Blitzlänge', type: 'select', default: 'short', options: [['short', 'Kurz (knackig)'], ['mid', 'Mittel'], ['long', 'Lang']],
            title: 'Passt sich dem Tempo an: Ein Blitz ist immer deutlich kürzer als die Pause bis zum nächsten' },
          { key: 'mode', label: 'Auslösen', type: 'select', default: 'hold', options: [['hold', 'Gedrückt halten (Flash)'], ['toggle', 'Klick: an / aus']] },
        ] },
        { kind: 'fog', label: 'Nebel', fields: [
          { key: 'fog', label: 'Nebel', type: 'check', default: true, title: 'Aus = der Clip schaltet nur die LEDs der Nebelmaschine (kein Nebel)' },
          { key: 'light', label: 'Licht', type: 'select', default: 'color', options: [['off', 'Aus'], ['color', 'Feste Farbe'], ['effect', 'Effektfarbe']],
            title: 'Die LEDs der Nebelmaschine färben den Nebel ein' },
          { key: 'color', label: 'Farbe', type: 'color', default: '#8040ff', show: (c) => c.light === 'color' },
          { key: 'level', label: 'Helligkeit', type: 'range', min: 0, max: 1, step: 0.01, default: 1, unit: '%', show: (c) => c.light !== 'off' },
          { key: 'mode', label: 'Auslösen', type: 'select', default: 'hold', options: [['hold', 'Gedrückt halten (Flash)'], ['toggle', 'Klick: an / aus']] },
        ] },
      ],
      // Clip-Arten nur anbieten, wenn es so ein Gerät gibt
      available: (d, kind) => d.items.some((it) => kindOf(it) === kind),
    },
    // Einstellungen für alle Spots (unter Ausgabe)
    settings: [
      { key: 'output', label: 'Ausgabe', type: 'select', default: 'usb',
        options: [['usb', 'USB (Enttec Open DMX)'], ['artnet', 'Art-Net'], ['off', 'Aus']] },
      { key: 'port', label: 'USB-Anschluss', type: 'select', default: '', free: true, options: [['', 'Automatisch']], dynamic: 'ports',
        title: 'Normalerweise „Automatisch“ – nur ändern, wenn mehrere USB-Adapter angeschlossen sind', show: (s) => s.output === 'usb' },
      { key: 'universe', label: 'Universum', type: 'number', min: 0, max: 32767, default: 10,
        title: 'Art-Net-Universum für die Spots – darf sich nicht mit den Streifen überschneiden', show: (s) => s.output === 'artnet' },
    ],
    // Spot-Kanäle dürfen nicht über Kanal 512 hinausgehen
    normalize(d) {
      for (const it of d.items) it.address = Math.max(1, Math.min(it.address, 513 - channels(it).length));
      return d;
    },
    channels, writeChannels, deviceValues, kindOf, clipHz,
    itemNote: (it) => ({
      strobe: (modelOf(it) === 'sonic' ? 'Am SonicStrobe unter „XXCH“ den Modus „13CH“ und unter „Addr“ die Adresse einstellen.' : 'Am NerveStrobe „DMX Mode“ auf „12CH“ stellen.') + ' Blitzen lässt du es mit Strobo-Clips (Fenster Clips → DMX) – dort stellst du Tempo, Helligkeit und Farbe ein.',
      fog: 'An der Nebelmaschine unter „Addr“ dieselbe Adresse einstellen. Nebeln (und die LEDs färben) lässt du sie mit einem Nebel-Clip (Fenster Clips → DMX). Nach dem Einschalten heizt sie einige Minuten auf („HEAT“) – so lange kommt kein Nebel.',
    })[kindOf(it)] || 'Das Gerät nimmt die Effektfarbe an seiner Stelle auf der Bühne an – wie ein großer einzelner Pixel. Verschieben: auf der Bühne ziehen.',
    // kurze Info in der Liste, z. B. "A001 · 4 Kan."
    describe: (it) => `A${String(it.address).padStart(3, '0')} · ${({ strobe: modelOf(it) === 'sonic' ? 'SonicStrobe' : 'NerveStrobe', fog: 'Nebel' })[kindOf(it)] || channels(it).length + ' Kan.'}`,
  });
});
