#!/bin/bash
# Galleria Clienti — toglie l'avvio automatico (le gallerie e i dati non vengono toccati)
launchctl bootout "gui/$(id -u)/it.galleriaclienti.server" >/dev/null 2>&1
rm -f "$HOME/Library/LaunchAgents/it.galleriaclienti.server.plist"
echo
echo "  Avvio automatico rimosso: la galleria è spenta. Puoi riaprirla con «Avvia Galleria.command»."
echo
read -n 1 -s -r -p "  Premi un tasto per chiudere"
