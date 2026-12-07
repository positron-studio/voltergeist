#!/bin/sh
# Inside the vg-e2e container (test/e2e/Dockerfile): one OSC receiver (oscdump or Pure Data) on UDP 9000, then
# receive --osc into it and send --gate into receive, for SECS seconds. Prints the receiver's lines between markers.
# Driven by test/e2e/osc.mjs; usage: sh osc-run.sh oscdump|pd SECS [STEADY_HZ] [SABOTAGE]
set -e
RX=$1 SECS=$2 STEADY=${3:-0} SABOTAGE=${4:-}
mkdir -p /tmp/vg && cp -r /repo/src /repo/tools /repo/package.json /tmp/vg/ && cd /tmp/vg
# Sabotage edits this copy only, to prove each check can fail.
case "$SABOTAGE" in
  '') ;;
  address) sed -i 's|const base = `/${oscName(s.map.name)}/`|const base = `/${oscName(s.map.name)}x/`|' tools/receive.mjs ;;
  type) sed -i "s|send(oscMessage(address, 'f', \[s.next\]))|send(oscMessage(address, 'd', [s.next]))|" src/osc.mjs ;;
  range) sed -i 's|osc.value(base + oscName(n), r.values\[c\])|osc.value(base + oscName(n), r.values[c] * 1.5)|' tools/receive.mjs ;;
  rate) sed -i 's|const period = 1e6 / (steady > 0 ? steady : rate)|const period = 1e6 / (steady > 0 ? steady : rate) / 4|' src/osc.mjs ;;
  swap) sed -i 's|osc.value(base + oscName(n), r.values\[c\])|osc.value(base + oscName(n), r.values[(c + 1) % r.values.length])|' tools/receive.mjs ;;
  gate) sed -i "s|osc.event(a, 'f', \[e.value\])|osc.event(a, 'f', [1 - e.value])|" tools/receive.mjs ;;
  *) echo "unknown sabotage $SABOTAGE" >&2; exit 2 ;;
esac
[ -n "$SABOTAGE" ] && { cmp -s /repo/src/osc.mjs src/osc.mjs && cmp -s /repo/tools/receive.mjs tools/receive.mjs && { echo "sabotage $SABOTAGE did not apply" >&2; exit 2; }; }
if [ "$RX" = oscdump ]; then oscdump -L 9000 > /tmp/rx.txt 2>&1 & RXPID=$!; echo "receiver: $(oscdump -h 2>&1 | head -1)"
else pd -nogui -nosound -nomidi -stderr /repo/test/e2e/osc-receive.pd > /tmp/rx.txt 2>&1 & RXPID=$!; echo "receiver: $(pd -version 2>&1 | head -1)"; fi
echo "node: $(node --version)"
sleep 1
STEADYFLAG=''; [ "$STEADY" != 0 ] && STEADYFLAG="--osc-steady $STEADY"
node tools/receive.mjs --port 9100 --osc 127.0.0.1:9000 $STEADYFLAG --seconds $((SECS + 2)) --quiet & RECV=$!
sleep 0.3
node tools/send.mjs --to 127.0.0.1:9100 --gate --seconds "$SECS" --quiet
wait $RECV
sleep 0.3
kill $RXPID 2>/dev/null || true
wait $RXPID 2>/dev/null || true
echo '--- receiver output ---'
cat /tmp/rx.txt
echo '--- end ---'
