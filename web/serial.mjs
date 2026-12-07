// The cable receiver's page side: frames to a Pico over Web Serial, each behind its u16 length (PROTOCOL.md 1.1).
// No DOM here, so firmware/pico/make-vector.mjs runs the same test source in Node and the host test checks its bytes.
import { encode, decode, MAP, PING, PONG, CLOCK, REPORT, HELLO, GATE } from '../src/frame.mjs';
import { encodeStream, streamReader } from '../src/stream.mjs';
import { samplesMap, eventsMap } from '../src/map.mjs';
import { sampleBatcher, eventSender } from '../src/batcher.mjs';
import { SIGNALS } from '../src/signals.mjs';

export const PICO_DELAY_MS = 20; // the firmware's own fixed delay, VGRX_DELAY_US in firmware/pico/vgrx.h
export const PICO_USB = { usbVendorId: 0x2e8a, usbProductId: 0x0009 }; // firmware/pico/usb_descriptors.c
export const wrap = encodeStream;

// Four channels for the MCP4728's A to D, and a gate on channel 0 of a second stream (GP16), edges at 2 Hz.
// ramp4 is in volts, -5 to 5, so one channel exercises a range other than 0..1.
export const TEST_CHANNELS = [
  { name: 'ramp1', unit: 'V', min: 0, max: 1 }, { name: 'sine2', unit: 'V', min: 0, max: 1 },
  { name: 'square3', unit: 'V', min: 0, max: 1 }, { name: 'ramp4', unit: 'V', min: -5, max: 5 },
];
const TEST_SIGNALS = [SIGNALS.ramp, SIGNALS.sine, SIGNALS.square, (t) => 10 * SIGNALS.ramp(t) - 5];

// send(bytes, at, frame): bytes already wrapped, at the sender clock the frame can leave (its last sample's).
// until(now) makes every sample due by sender time now; sample i is at t0 + i / rate and its value uses i / rate.
export function testSource({ stream, rate = 1000, k = 10, gate = true, send }) {
  const map = samplesMap({ name: 'serial', rate, channels: TEST_CHANNELS }), evMap = eventsMap({ name: 'serial-gate', channels: ['gate'] });
  const period = 1e6 / rate;
  const batcher = sampleBatcher({ stream, mapId: 1, map, k, send: (b, f) => send(wrap(b), f.clock + (f.values.length - 1) * period, f) });
  const gates = eventSender({ stream: stream + 1, mapId: 1, send: (b, f) => send(wrap(b), f.clock, f) });
  let t0 = null, i = 0, edge = -1;
  return {
    map, evMap, rate,
    maps(clock) {
      send(wrap(encode({ type: MAP, stream, seq: batcher.nextSeq, clock, map: 1, json: map })), clock);
      if (gate) send(wrap(encode({ type: MAP, stream: stream + 1, seq: gates.nextSeq, clock, map: 1, json: evMap })), clock);
    },
    until(now) {
      if (t0 === null) t0 = now;
      for (; t0 + i * period <= now; i++) {
        const t = t0 + i * period, s = i / rate;
        batcher.push(TEST_SIGNALS.map((f) => f(s)), t);
        const e = Math.floor((i * 4) / rate);
        if (gate && e !== edge) { edge = e; gates.send([{ clock: t, channel: 0, kind: GATE, value: e % 2 ? 0 : 1 }]); }
      }
    },
    get samples() { return i; },
  };
}

export const pingFrame = (seq, clock, stream = 0) => wrap(encode({ type: PING, stream, seq, clock }));
export const clockFrame = (seq, clock, offset, rtt, stream = 0) => wrap(encode({ type: CLOCK, stream, seq, clock, offset, rtt }));

// The vector firmware/pico/host-test.c checks: a PING, a CLOCK, both MAPs, then `count` samples and their gates,
// each frame with the sender clock it leaves at. offset is the Pico's clock minus the page's.
export const VECTOR = { stream: 4242, t0: 1764979200000000, offset: 10000000 - 1764979200000000, count: 600, rate: 1000, k: 10 };
export function vectorFrames(v = VECTOR) {
  const frames = [], send = (bytes, at) => frames.push({ at, bytes });
  const src = testSource({ stream: v.stream, rate: v.rate, k: v.k, send });
  const start = v.t0 - 1000;
  send(pingFrame(0, start, v.stream), start);
  send(clockFrame(0, start, v.offset, 0), start);
  src.maps(start);
  src.until(v.t0); // the first call sets t0
  src.until(v.t0 +((v.count - 1) * 1e6) / v.rate);
  return frames;
}

// The status a Pico sends as its HELLO name: "vgrx 1 i2c=ok writes=12 ..." to { i2c: 'ok', writes: '12', ... }.
export function parseStatus(name) {
  const out = {};
  for (const m of String(name).matchAll(/(\w+)=(\S+)/g)) out[m[1]] = m[2];
  return out;
}

// One serial port: open, read every frame the Pico sends (decoded), write wrapped frames. onFrame(frame, t3).
// DTR is dropped and raised on open so the firmware starts a new byte stream (vgrx_reset_link).
export async function openLink(port, { onFrame, onError = () => {}, now }) {
  await port.open({ baudRate: 115200 }); // USB CDC ignores the rate
  try { await port.setSignals({ dataTerminalReady: false }); await port.setSignals({ dataTerminalReady: true }); } catch { /* not every port has DTR */ }
  const writer = port.writable.getWriter();
  const stats = { out: 0, frames: 0, in: 0, rejected: 0, error: null };
  const rd = streamReader({
    onFrame(u8) {
      const t3 = now(), r = decode(u8);
      if (!r.ok) { stats.rejected++; return; }
      stats.frames++;
      onFrame(r.frame, t3);
    },
    onError(e) { stats.error = e; onError(`the Pico sent a length under 16 (${e}); reconnect`); },
  });
  let reader = null, closed = false;
  const loop = (async () => {
    while (!closed && port.readable) {
      reader = port.readable.getReader();
      try {
        for (;;) { const { value, done } = await reader.read(); if (done) break; stats.in += value.length; rd.push(value); }
      } catch (e) { if (!closed) onError(e.message); } finally { reader.releaseLock(); }
    }
  })();
  return {
    stats,
    write(bytes) { stats.out += bytes.length; return writer.write(bytes).catch((e) => onError(e.message)); },
    async close() {
      closed = true;
      try { await reader?.cancel(); } catch { /* gone */ }
      await loop;
      try { writer.releaseLock(); } catch { /* gone */ }
      try { await port.close(); } catch { /* gone */ }
    },
  };
}

export { decode, encode, PING, PONG, CLOCK, REPORT, HELLO, MAP };
