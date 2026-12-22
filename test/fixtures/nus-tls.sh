#!/usr/bin/env bash
set -euo pipefail
umask 077
dir="${1:?fixture output directory}"
openssl req -x509 -newkey rsa:2048 -nodes -sha256 -days 1 -subj /CN=game.nyaitter.jp \
  -addext 'subjectAltName=DNS:game.nyaitter.jp,DNS:ne-api.nyaitter.jp,IP:127.0.0.1' \
  -keyout "$dir/server.key" -out "$dir/server.pem" >/dev/null 2>&1
