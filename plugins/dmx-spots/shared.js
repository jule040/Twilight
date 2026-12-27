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

  // Belegung als Liste von Kanälen, z. B. ['D','R','G','B']
  function channels(item) {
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
    item: { label: 'Spot', plural: 'Spots', add: '+ Neuer Spot' },
    // Einstellungen je Spot
    fields: [
      { key: 'address', label: 'DMX-Adresse', type: 'number', min: 1, max: 512, default: 1, title: 'Startadresse, wie am Spot eingestellt (z. B. „A001“ oder „d001“)' },
      { key: 'layout', label: 'Kanäle', type: 'select', options: LAYOUTS, default: 'R G B', title: 'DMX-Modus des Spots – steht im Handbuch (z. B. „3CH“ oder „7CH“)' },
      { key: 'custom', label: 'Belegung', type: 'text', default: 'D R G B S 0 0', placeholder: 'z. B. D R G B S 0 0',
        title: 'Ein Buchstabe pro Kanal: R G B W = Farben, D = Dimmer (voll), S = Strobe (aus), F = immer voll, 0 = aus',
        show: (it) => it.layout === 'custom' },
    ],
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
    channels, writeChannels,
    // kurze Info in der Liste, z. B. "A001 · 4 Kan."
    describe: (it) => `A${String(it.address).padStart(3, '0')} · ${channels(it).length} Kan.`,
  });
});
