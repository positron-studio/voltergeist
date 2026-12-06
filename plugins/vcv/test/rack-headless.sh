#!/bin/sh
# Runs INSIDE vgr-rack: loads the lin-x64 plugin in VCV Rack Free headless with a patch where a Fundamental LFO feeds
# VOLTERGEIST TX (sine into CV 1, square into GATES), which sends to VOLTERGEIST RX on 127.0.0.1:9100 in the same Rack.
# Rack runs <seconds> (other senders may send to port 9100 too), quits cleanly, and both modules log their counts.
set -u
SECS=${1:-40}
R=/repo/plugins/vcv/.sdk/rack/Rack2Free
U=/tmp/user
V=$(sed -n 's/.*"version": *"\([^"]*\)".*/\1/p' /repo/plugins/vcv/plugin.json | head -1)
rm -rf $U /tmp/p && mkdir -p $U/plugins-lin-x64 /tmp/p
cp /repo/plugins/vcv/dist/voltergeist-$V-lin-x64.vcvplugin $R/Fundamental-*-lin-x64.vcvplugin $U/plugins-lin-x64/
L='"","","","","","","","","","","","","","","",""'
C='{"name":"cv1","unit":"V","min":-10,"max":10}'
cat > /tmp/p/patch.json <<JSON
{"version":"2.6.6","modules":[
 {"id":1,"plugin":"voltergeist","model":"VoltergeistTX","version":"$V",
  "params":[{"id":0,"value":2.0},{"id":1,"value":1.0}],
  "data":{"host":"127.0.0.1","port":9100,"name":"rack","batch":10,"redundant":false,"format":"f32","channels":[$C]},"pos":[0,0]},
 {"id":2,"plugin":"voltergeist","model":"VoltergeistRX","version":"$V",
  "params":[{"id":0,"value":40.0},{"id":1,"value":0.0}],
  "data":{"port":9100,"mode":"hold","range":0,"route":[0,1,2,3,4,5,6,7],"limits":[$L]},"pos":[10,0]},
 {"id":3,"plugin":"Fundamental","model":"LFO","version":"2.6.4","params":[],"pos":[20,0]}],
 "cables":[{"id":10,"outputModuleId":3,"outputId":0,"inputModuleId":1,"inputId":0,"color":"#f3374b"},
           {"id":11,"outputModuleId":3,"outputId":3,"inputModuleId":1,"inputId":9,"color":"#ffb437"}]}
JSON
(cd /tmp/p && tar -c patch.json | zstd -q -o /tmp/patch.vcv)
cd $R
(sleep $SECS; echo) | ./Rack -h -u $U /tmp/patch.vcv > /tmp/rack.out 2>&1
{
  echo "rack exit $?"
  grep -iE "voltergeist|Fundamental LFO|error|fatal|crash|segv|signal" $U/log.txt /tmp/rack.out | head -40
} 2>&1 | tee /repo/plugins/vcv/build/rack-headless.log
