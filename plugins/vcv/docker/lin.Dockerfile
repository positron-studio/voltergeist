# lin-x64 builds against an old glibc (2.31), so the plugin loads wherever Rack (glibc 2.17) does.
FROM debian:bullseye-slim
RUN apt-get update && apt-get install -y --no-install-recommends g++-x86-64-linux-gnu make zstd file \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /work
