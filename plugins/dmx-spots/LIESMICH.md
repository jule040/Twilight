# Plug-in „DMX-Spots“ für Twilight

Damit lassen sich DMX-Scheinwerfer, zum Beispiel RGB-Spots oder PARs, ins Mapping stellen. Ein Spot nimmt die Effektfarbe an seiner Stelle auf der Bühne an, wie ein großer einzelner Pixel. Master, Blackout, Überblenden, Presets, Flash und „Wirkt auf“ gelten wie bei den LED-Streifen.

## Installieren

Den Ordner `dmx-spots` in den Ordner `plugins` neben `server.js` legen und Twilight neu starten:

```
Twilight/
  server.js
  public/
  plugins/
    dmx-spots/   ← dieser Ordner
```

**Entfernen:** Ordner löschen und Twilight neu starten. Die Spots bleiben im Projekt gespeichert, werden aber nicht mehr angezeigt oder angesteuert.

## Einrichten

1. **Einstellungen → Streifen → Spots → „+ Neuer Spot“.** Den Spot auf der Bühne an seine Stelle ziehen.
2. **DMX-Adresse** und **Kanäle** einstellen, wie am Spot bzw. im Handbuch angegeben, zum Beispiel „A001“ und „7CH“.
3. Mit **Identifizieren** blinkt nur dieser Spot weiß. So siehst du, ob die Adresse stimmt.
4. **Einstellungen → Ausgabe → DMX-Spots:** Wähle „USB (Enttec Open DMX)“ oder „Art-Net“.

**Eigene Belegung:** ein Buchstabe pro Kanal.

| Buchstabe | Bedeutung |
|---|---|
| R G B W | Farben |
| D | Dimmer (immer voll) |
| S | Strobe (immer aus) |
| F | immer voll |
| 0 | immer aus |

Beispiel 7-Kanal-Spot: `D R G B S 0 0`

## Strobo und Nebel

Unter **Gerät** gibt es neben „RGB-Spot“ feste Geräte. Beim Strobo wählst du unter **Modell**, welches es ist:

| Gerät | Am Gerät einstellen | Kanäle |
|---|---|---|
| **Strobo (Varytec Colors NerveStrobe HP)** | „DMX Mode“ → **12CH**, „DMX Address“ | 12 |
| **Strobo (Varytec Colors SonicStrobe)** | „XXCH“ → **13CH**, „Addr“ | 13 |
| **Nebel (Eurolite NSF-100)** | „Addr“ | 8 |

Gesteuert werden sie mit **DMX-Clips**: im Fenster **Clips → DMX**.

- **＋ Strobo** legt einen Strobo-Clip an. Einstellbar: Tempo (frei in Hz oder im BPM-Takt: 1/4, 1/8, 1/16, 1/32), Helligkeit, Farbe, weißer Balken, Blitzlänge.
- **＋ Nebel** legt einen Nebel-Clip an. Einstellbar: Nebel an/aus (aus = nur Licht), Licht (aus, feste Farbe oder Effektfarbe), Farbe und Helligkeit der LEDs.
- **Sonst: Effektfarbe** am Strobo- oder Nebel-Gerät: Ohne laufenden Clip leuchten die LEDs wie ein Spot in der Effektfarbe.
- **Auslösen:** „Gedrückt halten (Flash)“ oder „Klick: an / aus“.
- Klick auf einen Clip zeigt rechts daneben seine Einstellungen. Das Zahnrad öffnet sie, ohne den Clip auszulösen.
- Strobo-Clips gelten für alle Strobos. Laufen mehrere, gilt der zuletzt gedrückte.
- **Max. Sekunden** am Nebel-Gerät begrenzt den Nebel am Stück (Sicherheit). Danach einmal loslassen und neu drücken.
- Jeder Clip lässt sich über **Steuerung → MIDI lernen / Tasten lernen** auf ein Pad oder eine Taste legen. Auf dem Handy erscheinen die Clips unter „DMX“.

**Sicherheit:**
- Gibt der Computer oder das Handy keine Rückmeldung mehr (Verbindung weg, Fenster zu), gehen laufende Clips nach weniger als 1 Sekunde von selbst aus, auch im Modus an/aus.
- Mit „Senden“ aus oder beim Beenden von Twilight sind alle DMX-Geräte aus.
- Blackout macht das Strobo dunkel.

Die Nebelmaschine heizt nach dem Einschalten einige Minuten auf („HEAT“). So lange kommt kein Nebel.

## USB (Enttec Open DMX USB)

- Das Interface einstecken. Twilight findet es automatisch.
- Mac: Der Treiber ist in macOS eingebaut. Windows installiert ihn normalerweise beim ersten Einstecken.
- Der USB-Teil läuft als eigener Hintergrundprozess. Hängt oder stürzt er ab, laufen die LED-Streifen weiter, und er startet nach ein paar Sekunden neu.
- Das Open DMX hat keinen eigenen Prozessor, der Computer erzeugt das Signal selbst. Flackern die Spots, hilft wie bei den Streifen: Netzteil einstecken und den Stromsparmodus ausschalten.

## Art-Net

Die Spots werden als eigenes Universum mit den Streifen an dieselbe Ziel-IP geschickt. Das ist zum Beispiel für einen Art-Net-zu-DMX-Wandler gedacht. Wähle ein Universum, das kein Streifen benutzt.
