#!/bin/bash
# Galleria Clienti — prepara questo Mac come computer fisso della galleria:
# cartella dati (anche su hard disk esterno), indirizzo fisso con Tailscale, avvio automatico senza finestra.
cd "$(dirname "$0")" || exit 1
DIR="$(pwd)"
fail() { echo; echo "  ✗ $1"; echo; read -n 1 -s -r -p "  Premi un tasto per chiudere"; exit 1; }
echo
echo "  GALLERIA CLIENTI — installazione come server"
echo "  ============================================"

NODE=""
if command -v node >/dev/null 2>&1; then
  V=$(node -p 'process.versions.node.split(".")[0]' 2>/dev/null)
  [ -n "$V" ] && [ "$V" -ge 18 ] && NODE="$(command -v node)"
fi
[ -z "$NODE" ] && [ -x "$DIR/app/runtime/bin/node" ] && NODE="$DIR/app/runtime/bin/node"
[ -z "$NODE" ] && fail "Prima apri una volta «Avvia Galleria.command» (scarica il motore Node.js), chiudilo e rilancia questo file."

echo
echo "  1) Cartella dei dati"
echo "     Trascina qui la cartella dell'hard disk dove salvare le gallerie e premi Invio."
echo "     (Solo Invio = cartella «dati» accanto al programma)"
read -r -p "     > " RAW
DATA=$("$NODE" -e 'let s=process.argv[1].trim().replace(/^["\x27]|["\x27]$/g,"").replace(/\\(.)/g,"$1").replace(/\/+$/,"");console.log(s)' "$RAW")
if [ -n "$DATA" ]; then
  [ -d "$DATA" ] || fail "La cartella «$DATA» non esiste."
  touch "$DATA/.prova" 2>/dev/null && rm -f "$DATA/.prova" || fail "Non riesco a scrivere in «$DATA»."
  if [ -f "$DIR/dati/gallerie.json" ] && [ ! -f "$DATA/gallerie.json" ]; then
    read -r -p "     Copio le gallerie che hai già nella nuova cartella? [S/n] " C
    if [ "$C" != "n" ] && [ "$C" != "N" ]; then echo "     Copio… (può volerci un po')"; ditto "$DIR/dati" "$DATA" || fail "Copia non riuscita."; echo "     Fatto. La vecchia cartella «dati» resta com'era: cancellala tu quando hai controllato."; fi
  fi
fi

echo
echo "  2) Indirizzo fisso con Tailscale Funnel (gratuito)"
TS=""
for c in /Applications/Tailscale.app/Contents/MacOS/Tailscale /opt/homebrew/bin/tailscale /usr/local/bin/tailscale; do [ -x "$c" ] && TS="$c" && break; done
if [ -z "$TS" ]; then
  echo "     Tailscale non è installato. Ti apro la pagina per scaricarlo:"
  echo "     installalo, accedi con il tuo account e poi torna qui."
  open "https://tailscale.com/download/mac" 2>/dev/null
  read -r -p "     Premi Invio quando hai finito (oppure scrivi «salta» per continuare senza)… " X
  for c in /Applications/Tailscale.app/Contents/MacOS/Tailscale /opt/homebrew/bin/tailscale /usr/local/bin/tailscale; do [ -x "$c" ] && TS="$c" && break; done
fi
LINK="tailscale"
if [ -z "$TS" ]; then
  echo "     Continuo senza Tailscale: userò il link temporaneo di Cloudflare. Puoi rilanciare questo file più tardi."
  LINK="cloudflare"
else
  "$TS" funnel --bg 4001 >/tmp/galleria_funnel.txt 2>&1 &
  P=$!; sleep 8
  if kill -0 $P 2>/dev/null; then
    kill $P 2>/dev/null
    U=$(grep -o 'https://login.tailscale.com/[^ ]*' /tmp/galleria_funnel.txt | head -n 1)
    echo "     Va abilitato Funnel sul tuo account Tailscale (una volta sola)."
    [ -n "$U" ] && { echo "     Ti apro la pagina: conferma e poi torna qui."; open "$U"; }
    read -r -p "     Premi Invio quando hai confermato… " X
    "$TS" funnel --bg 4001 >/dev/null 2>&1
  fi
  NAME=$("$TS" status --json 2>/dev/null | "$NODE" -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{try{console.log(JSON.parse(s).Self.DNSName.replace(/\.$/,""))}catch(e){}})')
  [ -n "$NAME" ] && echo "     Il tuo indirizzo fisso sarà: https://$NAME  (Studio: https://$NAME/studio)"
fi

"$NODE" -e 'const fs=require("fs");const [f,d,l]=process.argv.slice(1);let c={};try{c=JSON.parse(fs.readFileSync(f,"utf8"))}catch(e){}if(d)c.cartellaDati=d;else delete c.cartellaDati;c.link=l;fs.writeFileSync(f,JSON.stringify(c,null,2)+"\n")' "$DIR/impostazioni.json" "$DATA" "$LINK" || fail "Non riesco a salvare le impostazioni."

echo
echo "  3) Avvio automatico"
PL="$HOME/Library/LaunchAgents/it.galleriaclienti.server.plist"
mkdir -p "$HOME/Library/LaunchAgents" "$HOME/Library/Logs"
"$NODE" -e '
const fs=require("fs"),x=s=>s.replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;");
const [pl,node,dir,log]=process.argv.slice(1);
fs.writeFileSync(pl,`<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>Label</key><string>it.galleriaclienti.server</string>
<key>ProgramArguments</key><array><string>/usr/bin/caffeinate</string><string>-ims</string><string>${x(node)}</string><string>${x(dir)}/app/server.js</string></array>
<key>WorkingDirectory</key><string>${x(dir)}</string>
<key>EnvironmentVariables</key><dict><key>NO_BROWSER</key><string>1</string><key>PATH</key><string>/usr/local/bin:/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin</string></dict>
<key>RunAtLoad</key><true/>
<key>KeepAlive</key><true/>
<key>ThrottleInterval</key><integer>30</integer>
<key>StandardOutPath</key><string>${x(log)}</string>
<key>StandardErrorPath</key><string>${x(log)}</string>
</dict></plist>
`)' "$PL" "$NODE" "$DIR" "$HOME/Library/Logs/GalleriaClienti.log" || fail "Non riesco a creare l'avvio automatico."
launchctl bootout "gui/$(id -u)/it.galleriaclienti.server" >/dev/null 2>&1
sleep 1
lsof -ti tcp:4000 >/dev/null 2>&1 && echo "     ⚠︎ La galleria è già aperta in un'altra finestra: chiudila, il servizio partirà da solo entro 30 secondi."
launchctl bootstrap "gui/$(id -u)" "$PL" || fail "Avvio automatico non riuscito."
echo "     Fatto: la galleria parte da sola all'accensione e resta attiva senza finestre."
echo "     Il Mac non andrà in stop finché la galleria è accesa."

echo
read -r -p "  4) Vuoi che il Mac si riaccenda da solo dopo un'interruzione di corrente? Serve la password del Mac. [S/n] " R
if [ "$R" != "n" ] && [ "$R" != "N" ]; then sudo pmset -a autorestart 1 sleep 0 disksleep 0 && echo "     Fatto."; fi

echo
echo "  ULTIMO PASSO (a mano): Impostazioni di Sistema → Utenti e gruppi → «Login automatico»"
echo "  con il tuo utente, così dopo un riavvio la galleria riparte senza che nessuno digiti la password."
echo "  (Se FileVault è attivo il login automatico non è disponibile: vedi LEGGIMI.)"
echo
echo "  Registro della galleria: ~/Library/Logs/GalleriaClienti.log"
sleep 4
CODE_FILE="${DATA:-$DIR/dati}/CODICE-PRIMO-ACCESSO.txt"
[ -f "$CODE_FILE" ] && { echo; echo "  $(cat "$CODE_FILE" | head -n 1)"; }
echo
read -n 1 -s -r -p "  Tutto pronto. Premi un tasto per chiudere"
