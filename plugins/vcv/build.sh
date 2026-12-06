#!/bin/sh
# Builds .vcvplugin files into dist/. Runs INSIDE the vgr-build container (see docker/build.Dockerfile):
#   docker run --rm -v <repo>:/repo -v <MacOSX.sdk>:/macsdk:ro vgr-build sh /repo/plugins/vcv/build.sh mac-arm64 lin-x64 ...
# The Rack SDKs are unpacked in .sdk/<target>/Rack-SDK. Each target builds in its own copy under /tmp.
set -eu
HERE=/repo/plugins/vcv
SDK=$HERE/.sdk
VERSION=$(sed -n 's/.*"version": *"\([^"]*\)".*/\1/p' $HERE/plugin.json | head -1)
MK="SLUG=voltergeist VERSION=$VERSION"
mkdir -p $HERE/dist
for T in "$@"; do
  W=/tmp/build-$T
  rm -rf $W && mkdir -p $W && cp -r $HERE/src $HERE/res $HERE/plugin.json $HERE/Makefile $W/
  cp -r $SDK/$T/Rack-SDK $W/sdk  # a private copy, so the import library can be adjusted below
  RD=$W/sdk
  cd $W
  case $T in
    lin-x64)
      make -j4 $MK RACK_DIR=$RD VG_C=/repo/c CC=x86_64-linux-gnu-gcc CXX=x86_64-linux-gnu-g++ all
      x86_64-linux-gnu-strip -s plugin.so; BIN=plugin.so ;;
    win-x64)
      cp $RD/libRack.dll.a $RD/libRack.a  # found by -static, which skips .dll.a
      make -j4 $MK RACK_DIR=$RD VG_C=/repo/c CC=x86_64-w64-mingw32-gcc-posix CXX=x86_64-w64-mingw32-g++-posix all
      x86_64-w64-mingw32-strip -s plugin.dll; BIN=plugin.dll ;;
    mac-arm64|mac-x64)
      if [ $T = mac-arm64 ]; then M=arm64-apple-darwin; MIN=11.0; else M=x86_64-apple-darwin; MIN=10.13; fi
      # Link against a copy of libRack whose id is the path Rack symlinks at run time, as `make dist` would set it.
      llvm-install-name-tool -id /tmp/Rack2/libRack.dylib $RD/libRack.dylib
      make -j4 $MK RACK_DIR=$RD VG_C=/repo/c CROSS_COMPILE=$M CC=clang CXX=clang++ \
        EXTRA_FLAGS="-isysroot /macsdk -mmacosx-version-min=$MIN" \
        EXTRA_LDFLAGS="-fuse-ld=lld -Wl,-S -Wl,-x" all
      BIN=plugin.dylib ;;
    *) echo "unknown target $T"; exit 2 ;;
  esac
  rm -rf pkg && mkdir -p pkg/voltergeist && cp -r $BIN plugin.json res pkg/voltergeist/
  OUT=$HERE/dist/voltergeist-$VERSION-$T.vcvplugin
  (cd pkg && tar --no-xattrs -c voltergeist | zstd -q -19 -f -o $OUT)
  echo "built $OUT $(wc -c < $OUT) bytes"
  file $BIN
done
