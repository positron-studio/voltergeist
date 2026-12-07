# Open-source OSC receivers for test/e2e/osc.mjs: liblo's oscdump and headless Pure Data, with Node 24 for the tools.
# docker build -t vg-e2e test/e2e
FROM node:24-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends liblo-tools puredata-core \
  && rm -rf /var/lib/apt/lists/*
