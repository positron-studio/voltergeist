#!/bin/sh
# sh firmware/pico/build.sh [host|sabotage|pico|all]   (default all)
# Builds inside a throwaway container, never on the Mac: the toolchain (Alpine's gcc, cmake, arm-none-eabi-gcc,
# newlib) is installed into a RAM disk and run through chroot, so nothing lands on the host disk but the pico-sdk in
# firmware/.cache and the .uf2 in firmware/pico/build. The container is removed when the script ends.
set -e
here=$(cd "$(dirname "$0")" && pwd)
repo=$(cd "$here/../.." && pwd)
what=${1:-all}

case $what in
  host|sabotage) pkgs="busybox build-base" ;;
  pico|all) pkgs="busybox build-base linux-headers cmake git python3 ca-certificates gcc-arm-none-eabi g++-arm-none-eabi newlib-arm-none-eabi" ;;
  *) echo "usage: build.sh [host|sabotage|pico|all]"; exit 2 ;;
esac

mkdir -p "$here/build" "$repo/firmware/.cache"
exec docker run --rm --tmpfs /t:size=6g,exec,dev -v "$repo":/t/sys/repo -e WHAT="$what" -e PKGS="$pkgs" alpine sh -c '
set -e
apk add -q --root /t/sys --initdb --keys-dir /etc/apk/keys --repositories-file /etc/apk/repositories --no-cache $PKGS >/dev/null
mkdir -p /t/sys/dev /t/sys/tmp && chmod 1777 /t/sys/tmp
[ -e /t/sys/dev/null ] || mknod -m 666 /t/sys/dev/null c 1 3
[ -e /t/sys/dev/urandom ] || mknod -m 666 /t/sys/dev/urandom c 1 9
cp /etc/resolv.conf /t/sys/etc/
exec chroot /t/sys /usr/bin/env -i PATH=/usr/bin:/bin:/usr/sbin:/sbin HOME=/tmp WHAT="$WHAT" sh /repo/firmware/pico/build-inside.sh
'
