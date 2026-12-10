#!/bin/bash
set -e

Xvfb "$DISPLAY" -screen 0 "$RESOLUTION" -nolisten tcp &
sleep 1

fluxbox >/dev/null 2>&1 &
xterm -geometry 100x30+40+40 -fa 'DejaVu Sans Mono' -fs 11 &

mkdir -p ~/.vnc
x11vnc -storepasswd "$VNC_PASSWORD" ~/.vnc/passwd >/dev/null

# -xrandr lets the client resize the remote screen where supported
exec x11vnc -display "$DISPLAY" -rfbport 5900 -rfbauth ~/.vnc/passwd \
    -forever -shared -noxdamage -quiet
