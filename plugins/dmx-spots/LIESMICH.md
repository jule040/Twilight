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

## USB (Enttec Open DMX USB)

- Das Interface einstecken. Twilight findet es automatisch.
- Mac: Der Treiber ist in macOS eingebaut. Windows installiert ihn normalerweise beim ersten Einstecken.
- Der USB-Teil läuft als eigener Hintergrundprozess. Hängt oder stürzt er ab, laufen die LED-Streifen weiter, und er startet nach ein paar Sekunden neu.
- Das Open DMX hat keinen eigenen Prozessor, der Computer erzeugt das Signal selbst. Flackern die Spots, hilft wie bei den Streifen: Netzteil einstecken und den Stromsparmodus ausschalten.

## Art-Net

Die Spots werden als eigenes Universum mit den Streifen an dieselbe Ziel-IP geschickt. Das ist zum Beispiel für einen Art-Net-zu-DMX-Wandler gedacht. Wähle ein Universum, das kein Streifen benutzt.
