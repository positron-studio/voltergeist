# VCV Rack Free 2.6.6 for Linux (x64, run under emulation on Apple silicon), headless or under Xvfb.
FROM --platform=linux/amd64 debian:bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends \
      libgl1 libgl1-mesa-dri libx11-6 libasound2 libjack-jackd2-0 libpulse0 libpulse-mainloop-glib0 \
      xvfb xauth zstd ca-certificates procps \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /work
