# Cross builds of the plugin (mac-arm64, mac-x64 with clang and lld; lin-x64 and win-x64 with gcc) and the tests.
FROM debian:trixie-slim
RUN apt-get update && apt-get install -y --no-install-recommends \
      clang-19 lld-19 llvm-19 libclang-rt-19-dev \
      g++ g++-x86-64-linux-gnu g++-mingw-w64-x86-64-posix \
      make jq zstd tar rsync xxd ca-certificates file \
    && rm -rf /var/lib/apt/lists/*
ENV PATH=/usr/lib/llvm-19/bin:$PATH
WORKDIR /work
