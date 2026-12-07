// Senders' framing: push one sample at a time, a SAMPLES frame leaves every k new samples (PROTOCOL.md, "SAMPLES").
import { encode, SAMPLES, EVENTS, FORMAT_ID } from './frame.mjs';
import { fromUnit } from './map.mjs';

// redundant r repeats the last r samples of the previous frame at the start of the next (RFC 2198's idea), never more
// than the new samples in that frame. irregular sends each sample's own clock as an offset instead of the map's rate.
// send(bytes, frame) is called per frame. The first sample of a batch waits (k - 1) / rate for the last one.
export function sampleBatcher({ stream, mapId, map, k = 10, redundant = 0, irregular = false, send }) {
  if (k < 1 || k + redundant > 255 || redundant > k) throw new RangeError('k 1..255, redundant at most k, k + redundant at most 255');
  let nextSeq = 0, held = [], tail = [], id = mapId, m = map;
  const flush = () => {
    if (!held.length) return;
    const r = Math.min(tail.length, held.length), samples = tail.slice(tail.length - r).concat(held);
    const fmt = FORMAT_ID[m.format], c0 = samples[0].clock;
    const frame = { type: SAMPLES, stream, seq: samples[0].seq, clock: c0, channels: m.channels.length, format: fmt, map: id,
      redundant: r, values: samples.map((s) => s.values.map((x, c) => fromUnit(x, m.format, m.channels[c]))) };
    if (irregular) frame.offsets = samples.map((s) => Math.round(s.clock - c0));
    send(encode(frame), frame);
    tail = redundant ? samples.slice(-redundant) : [];
    held = [];
  };
  return {
    push(values, clock) {
      held.push({ seq: nextSeq, clock, values: values.slice() });
      nextSeq = (nextSeq + 1) >>> 0;
      if (held.length >= k) flush();
    },
    flush,
    // A new map takes effect from the next frame; what is held goes out under the old one first.
    setMap(mapId2, map2) { flush(); tail = []; id = mapId2; m = map2; },
    // A new stream id (after a relay's clash HELLO): what is held goes out under the old one, nothing repeats into the new.
    setStream(s) { flush(); tail = []; stream = s; },
    get stream() { return stream; },
    get nextSeq() { return nextSeq; },
  };
}

// Events leave as soon as they are sent: send([{ clock, channel, kind, note, value }]). redundant as for samples.
export function eventSender({ stream, mapId, redundant = 0, send }) {
  let nextSeq = 0, tail = [];
  return {
    send(list) {
      if (!list.length) return;
      const fresh = list.map((e) => ({ ...e, seq: (nextSeq++) >>> 0 }));
      nextSeq >>>= 0;
      const r = Math.min(tail.length, fresh.length), all = tail.slice(tail.length - r).concat(fresh), c0 = all[0].clock;
      const frame = { type: EVENTS, stream, seq: all[0].seq, clock: c0, map: mapId, redundant: r,
        events: all.map((e) => ({ offset: Math.round(e.clock - c0), channel: e.channel, kind: e.kind, note: e.note ?? 0, value: e.value ?? 0 })) };
      send(encode(frame), frame);
      tail = redundant ? all.slice(-redundant) : [];
    },
    setStream(s) { tail = []; stream = s; },
    get stream() { return stream; },
    get nextSeq() { return nextSeq; },
  };
}
