#!/bin/bash
# Galleria Clienti — avvio con doppio clic (Mac)
cd "$(dirname "$0")" || exit 1
DIR="$(pwd)"
fail() { echo; echo "  ✗ $1"; echo; read -n 1 -s -r -p "  Premi un tasto per chiudere"; exit 1; }

NODE=""
if command -v node >/dev/null 2>&1; then
  V=$(node -p 'process.versions.node.split(".")[0]' 2>/dev/null)
  [ -n "$V" ] && [ "$V" -ge 18 ] && NODE="node"
fi
[ -z "$NODE" ] && [ -x "$DIR/app/runtime/bin/node" ] && NODE="$DIR/app/runtime/bin/node"

if [ -z "$NODE" ]; then
  echo
  echo "  Primo avvio: scarico il motore Node.js (circa 50 MB, una volta sola)…"
  [ "$(uname -m)" = "x86_64" ] && A="x64" || A="arm64"
  BASE="https://nodejs.org/dist/latest-v22.x"
  SUMS=$(curl -fsSL "$BASE/SHASUMS256.txt") || fail "Download non riuscito: controlla la connessione a internet."
  LINE=$(echo "$SUMS" | grep "darwin-$A.tar.gz$" | head -n 1)
  FILE=$(echo "$LINE" | awk '{print $2}'); SHA=$(echo "$LINE" | awk '{print $1}')
  [ -z "$FILE" ] && fail "Non trovo la versione di Node.js per questo Mac."
  TMP=$(mktemp -d)
  curl -fL --progress-bar "$BASE/$FILE" -o "$TMP/$FILE" || fail "Download di Node.js non riuscito."
  echo "$SHA  $TMP/$FILE" | shasum -a 256 -c - >/dev/null 2>&1 || fail "Il file scaricato non è integro. Riprova."
  mkdir -p "$DIR/app/runtime" && tar -xzf "$TMP/$FILE" -C "$DIR/app/runtime" --strip-components=1 || fail "Estrazione non riuscita."
  rm -rf "$TMP"
  NODE="$DIR/app/runtime/bin/node"
  echo "  Fatto."
fi

"$NODE" "$DIR/app/server.js"
echo
read -n 1 -s -r -p "  La galleria è spenta. Premi un tasto per chiudere"
