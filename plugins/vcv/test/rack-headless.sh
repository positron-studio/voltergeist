#!/bin/sh
# Runs INSIDE vgr-rack: loads the lin-x64 plugin in VCV Rack Free headless with a patch holding one VOLTERGEIST,
# keeps Rack up for <seconds> while senders elsewhere send to port 9100, then quits Rack cleanly and prints its log.
set -u
SECS=${1:-40}
R=/repo/plugins/vcv/.sdk/rack/Rack2Free
U=/tmp/user
rm -rf $U /tmp/p && mkdir -p $U/plugins-lin-x64 /tmp/p
cp /repo/plugins/vcv/dist/voltergeist-*-lin-x64.vcvplugin $U/plugins-lin-x64/
L='"","","","","","","","","","","","","","","",""'
cat > /tmp/p/patch.json <<JSON
{"version":"2.6.6","modules":[{"id":1,"plugin":"voltergeist","model":"Voltergeist","version":"2.0.0",
 "params":[{"id":0,"value":40.0},{"id":1,"value":0.0}],
 "data":{"port":9100,"mode":"hold","range":0,"route":[0,1,2,3,4,5,6,7],"limits":[$L]},"pos":[0,0]}],"cables":[]}
JSON
(cd /tmp/p && tar -c patch.json | zstd -q -o /tmp/patch.vcv)
cd $R
(sleep $SECS; echo) | ./Rack -h -u $U /tmp/patch.vcv > /tmp/rack.out 2>&1
{
  echo "rack exit $?"
  grep -iE "voltergeist|error|fatal|crash|segv|signal" $U/log.txt /tmp/rack.out | head -30
} 2>&1 | tee /repo/plugins/vcv/build/rack-headless.log
