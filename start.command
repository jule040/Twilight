#!/bin/bash
# Doppelklick startet Twilight. Node.js ist im Ordner "runtime" schon dabei.
cd "$(dirname "$0")"
NODE=""
if [ "$(uname -m)" = "arm64" ]; then ORDER="mac-arm64 mac-x64"; else ORDER="mac-x64 mac-arm64"; fi
for a in $ORDER; do
  if [ -x "runtime/$a/node" ] && "runtime/$a/node" -e "" >/dev/null 2>&1; then NODE="runtime/$a/node"; break; fi
  # aus dem Internet geladen: macOS-Sperre für das mitgelieferte Node entfernen und nochmal probieren
  if [ -f "runtime/$a/node" ]; then
    xattr -dr com.apple.quarantine runtime 2>/dev/null; chmod +x "runtime/$a/node" 2>/dev/null
    if "runtime/$a/node" -e "" >/dev/null 2>&1; then NODE="runtime/$a/node"; break; fi
  fi
done
if [ -z "$NODE" ] && command -v node >/dev/null 2>&1; then NODE="node"; fi
if [ -z "$NODE" ]; then
  echo "Node.js wurde nicht gefunden. Bitte die passende Twilight-Version laden (Apple-Chip oder Intel)"
  echo "oder Node.js von https://nodejs.org installieren."
  read -n 1 -s -r -p "Taste drücken zum Schließen …"
  exit 1
fi
# Läuft Twilight schon? Dann nur das Fenster öffnen
if curl -s -o /dev/null --max-time 1 "http://localhost:3000/"; then open "http://localhost:3000"; exit 0; fi
(sleep 1.5; open "http://localhost:3000") &
"$NODE" server.js
