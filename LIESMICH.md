# Twilight


Lichtsteuerung für Pixel-LED-Streifen (WS2811 & Co.) über Art-Net – am Computer, mit Handy als Fernbedienung.

## Starten
Node.js ist schon im Ordner `runtime` dabei – nichts installieren.
- **Mac:** `start.command` doppelklicken. Beim allerersten Mal: Rechtsklick → **Öffnen** → Öffnen.
  Der Browser öffnet sich mit http://localhost:3000
- **Windows:** `start.bat` doppelklicken. Fragt Windows („Der Computer wurde durch Windows geschützt“): **Weitere Informationen → Trotzdem ausführen**.
  Fragt die Firewall nach „Node.js“: **Zulassen** (für die Handy-Fernbedienung nötig).
- **Beenden:** einfach das Twilight-Fenster (bzw. den Tab) im Browser schließen – Twilight beendet sich nach ein paar Sekunden selbst und schaltet die LEDs aus. Neu laden beendet nichts. Alternativ Menü **Projekt → Twilight beenden**.
- Nochmal auf „start“ doppelklicken, während Twilight läuft, öffnet einfach wieder das Fenster.
- Tipp Mac: Damit sich auch das Terminal-Fenster von selbst schließt, einmal in Terminal → Einstellungen → Profile → Shell bei „Nach Beenden der Shell“ „Fenster schließen“ wählen. Unter Windows schließt es sich von selbst.
- Oben links steht die Version (z. B. v1.87). Läuft noch eine alte Version, auf dem Mac im Terminal `pkill -f "node server.js"` eingeben.
- Ausführliche Anleitung: in Twilight Menü **Hilfe → Handbuch** (oder F1).

## Live und Einrichten
Twilight startet im **Live-Modus**: rechts der Effekt, unten die Clips. Die Fläche ist nur Vorschau –
Streifen lassen sich nicht versehentlich verschieben.
Ganz oben liegt die **Menüleiste**:
- **Projekt** – Neu, Öffnen, Speichern, Speichern unter, Sicherungen
- **Import/Export** – Projekt als Datei, Presets weitergeben/hinzufügen
- **Streifen** – Streifen einrichten, darunter alle Streifen: Klick springt direkt zu dessen Einstellungen
- **Ausgabe** – Art-Net & Decoder, Helligkeit begrenzen, Handy-Fernbedienung, Blackout
- **Steuerung** – MIDI-Gerät, MIDI lernen, Tasten lernen
- **Fenster** – Fenster und Bereiche ein-/ausblenden, Darstellung (Schrift, Grundton, Auswahlfarbe)
- **Hilfe** – das ausführliche **Handbuch** (auch mit F1), Tastenkürzel, Über Twilight

Alle Einstellungen öffnen sich in einem eigenen großen **Einstellungen-Fenster** über Twilight. Oben wechselst du zwischen Streifen, Ausgabe, Fernbedienung, Steuerung und Darstellung.
Bei **Streifen** ist links die Fläche zum Verschieben und Knicken – nur hier lassen sich Streifen bewegen. Tempo, Master und Blackout oben bleiben immer bedienbar. Das **×** oben links oder Esc schließt das Fenster.

Ein Klick auf die Art-Net-Anzeige oben öffnet direkt „Ausgabe“.

## Projekte
Links in der Leiste darunter steht der **Projektname** (● = ungespeicherte Änderungen). Menü **Projekt** (oder Klick auf den Namen):
**Neu**, **Öffnen …** (⌘O), **Speichern** (⌘S), **Speichern unter …** (⇧⌘S). Projekt als Datei: Menü **Import/Export**.
Ein Projekt enthält alles – Streifen, Effekte, Presets, MIDI, Ausgabe und die Fensteranordnung.
Projekte liegen im Ordner `projekte`. Eine Projektdatei von woanders: Import/Export → **Projekt aus Datei öffnen …**, im Öffnen-Dialog **Andere Datei …** oder die Datei einfach ins Twilight-Fenster ziehen. Zusätzlich sichert Twilight laufend automatisch (`projekt.json`, Ordner `sicherungen`) –
alte Stände holst du über Projekt → **Sicherungen …** zurück.

## Handy-Fernbedienung
1. Am Computer: Menü **Ausgabe → Handy-Fernbedienung**: PIN (4–8 Ziffern) eintragen, **Erlauben** einschalten.
   Darunter steht die Adresse, z. B. `http://192.168.1.20:3000`.
2. Handy ins **selbe WLAN** wie den Computer, die Adresse in Safari öffnen, PIN eingeben.
   Tipp: Teilen → **Zum Home-Bildschirm** – dann ist es eine App mit Twilight-Symbol.
3. macOS fragt beim ersten Mal, ob „node“ eingehende Verbindungen annehmen darf → **Erlauben**.

Auf dem Handy: Looks (deine Presets), Flash-Presets (gedrückt halten), Helligkeit, Blackout, TAP, START.
Mit **Effekte anpassen** (Standard an) zusätzlich: „Anpassen“ (alle Regler des laufenden Effekts, das Preset bleibt
unverändert) und „Überblenden“. Streifen, Ausgabe, Limiter, MIDI und Projekte bleiben am Computer.
„Erlauben“ aus = alle Handys werden getrennt.

## Überblenden (Soft Switch)
Oben in der Leiste neben Master: **Überblenden** (bis 60 s; linke Reglerhälfte = 0–10 s fein, rechte = 10–60 s). Jeder Wechsel von Effekt oder Preset blendet weich über,
egal ob per Klick, Launchpad oder Handy. Doppelklick = aus.

## Streifen einrichten
Menü **Streifen → Streifen einrichten**. Neu, Duplizieren, Umdrehen und Löschen findest du dort oben in der Streifen-Liste. Alles passiert im Einstellungen-Fenster unter „Streifen“ – nur dort lassen sich Streifen auf der Fläche verschieben.
**Adressen automatisch**: „Einzeln“ = jeder Streifen in einem eigenen Universum, „Fortlaufend“ = alle lückenlos hintereinander.
Unter „Allgemein“ **Pixel** (Anzahl im ganzen Streifen) und **Länge** (cm, ohne Kabel) – der Pixelabstand ergibt sich daraus.
Universum und Startkanal wie im Decoder. **Testen → Identifizieren**: Anfang grün, Ende rot – nochmal klicken schaltet aus. **Pixel suchen**: ein weißes Pixel
wandert am Streifen entlang (jedes 10. schwach rot), ⇧ beim Ziehen = 10× feiner – „Knick nach diesem Pixel“ setzt dort einen Knick, „Kabel nach diesem Pixel“ ein Kabelstück (50 cm).
**Mehrere Streifen zusammen verschieben:** ⇧ + Klick wählt weitere Streifen dazu, Ziehen oder Pfeiltasten verschieben alle gleich weit.

## Ausgabe (Art-Net)
- Ziel-IP: die IP des Decoders, oder `…255` (z. B. `192.168.1.255`) für „an alle“ in diesem Netz.
- Der Computer braucht eine IP im selben Bereich wie der Decoder. Gelbe Warnungen unter „Ausgabe“ sagen, wenn etwas nicht passt
  (z. B. Anschluss ohne feste IP 169.254…, Ziel-IP ist der eigene Computer, WLAN und LAN im selben Netz).
- QLC+ vorher komplett beenden (⌘Q).
- **Helligkeit begrenzen** (Menü Ausgabe): legt fest, wie hell es höchstens wird – Master 100 % ist dann dieser Wert.
  Darunter steht, wie viel Watt die Streifen bei voll Weiß ungefähr ziehen. Ist der Limiter an, steht neben MASTER oben
  klein z. B. „max 60 %“ (Klick darauf öffnet die Einstellung). Gilt auch für die Handy-Fernbedienung.

## Effekte
Klick auf einen Clip startet ihn, das Zahnrad am Clip öffnet die Einstellungen, ohne ihn zu starten.
**Suchen** (Feld oben in den Clips, ⌘F) und **Anpinnen** (Stecknadel am Clip – steht dann immer vorne).
**Farbmodus:** Einfarbig, Bunt oder **Eigene** (2–8 eigene Farben, der Effekt verteilt sie).
**Regler:** Klick springt an die Stelle, Ziehen verändert den Wert, ⇧ beim Ziehen = fein. Doppelklick = Standardwert, Rechtsklick = Wert eintippen. Prozent-Regler rasten bei 25/50/75 % ein, die Richtung bei 0°, 45°, 90° … – mit ⌥ frei. BPM sind immer ganze Zahlen.

**Weitere Effekte:** Clip in den Bereich „Weitere Effekte“ ziehen – legt sich drüber (Mischmodus, Deckkraft, eigene Regler).
Effekte mit dem Schild **STREIFEN** laufen entlang der Streifen (Komet, Lauflicht, Scanner, Füllen, Theater, Welle, Pegel).

## Presets & Flash
- **Preset & Tags** im Effekt-Fenster: Name, Tags, „Als Preset speichern“.
- **+** unten rechts in den Clips (Effekte und Presets): kleines Fenster mit Name, Flash und Tags → Speichern oder Abbrechen.
- **Flash**: läuft nur, solange gedrückt – „Ersetzen“ oder „Drüber“ (Schwarz durchsichtig).
- **Sortieren & filtern** (Clips → Presets oben rechts, am Handy bei den Looks): Sortieren nach Neueste, Name oder Tags
  (je Tag eine Überschrift); bei „Tags“ erscheinen die Tag-Schildchen – antippen zum Filtern, mehrere = „oder“.
- Presets weitergeben: Menü Import/Export → „Presets exportieren …“ / „… hinzufügen …“.

## Tempo
TAP (Taste T) im Takt tippen, START (Taste 1) setzt die Eins. Bei Effekten „Timing: BPM“ wählen.

## Steuerung (MIDI, Launchpad, Tastenkürzel)
Menü Steuerung → Steuerung einrichten. Menü Steuerung → **MIDI lernen** oder **Tasten lernen**, Element anklicken, Pad bzw. Taste drücken. Esc beendet.
Jedes Element kann ein Pad und eine Taste haben; eigene Tasten gehen vor die eingebauten. MIDI funktioniert in Chrome oder Firefox (nicht Safari).

## Fenster anordnen
Menü **Fenster**: Fenster und Bereiche ein-/ausblenden. Tabs ziehen – eine blaue Fläche zeigt, wo das Fenster landet (Tab-Leiste, daneben, oder an Stelle eines Fensters).
Unten mehrere Fenster nebeneinander: ⇧-Klick auf einen Tab. Rechtsklick auf eine Gruppen-Überschrift: „Als eigenes Fenster lösen“.

## Tastenkürzel
T = Tap · 1 = Start · F = Einpassen · ⌘Z / ⇧⌘Z = Rückgängig / Wiederholen ·
⌘S = Speichern · ⇧⌘S = Speichern unter · ⌘O = Öffnen
