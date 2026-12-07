// EXPERIMENTAL, a test target: the C core and the trace receiver as WebAssembly. The pages use the JS library.
// const vg = await loadWasm(); vg.decode(bytes); vg.encodeSamples({...}); const rx = vg.createReceiver(config).
// The module keeps one decoded frame and one receiver; load it again for a second receiver. Build: c/wasm/build.sh.
const NAMES = ['hold', 'rest'];

async function source(src) {
  if (src instanceof WebAssembly.Module || src instanceof ArrayBuffer || ArrayBuffer.isView(src)) return src;
  const url = src instanceof URL ? src : new URL(src, globalThis.location?.href ?? import.meta.url);
  if (url.protocol === 'file:') {
    const fs = 'node:fs/promises'; // a variable, so a browser bundler does not try to resolve it
    return (await import(fs)).readFile(url);
  }
  const r = await fetch(url);
  if (!r.ok) throw new Error(`voltergeist.wasm: ${r.status} from ${url}`);
  return r.arrayBuffer();
}

// src: a URL or path string, bytes (ArrayBuffer, Uint8Array) or a compiled WebAssembly.Module.
export async function loadWasm(src = new URL('../c/wasm/voltergeist.wasm', import.meta.url)) {
  const s = await source(src);
  const instance = s instanceof WebAssembly.Module ? await WebAssembly.instantiate(s, {}) : (await WebAssembly.instantiate(s, {})).instance;
  return wrap(instance.exports);
}

function wrap(x) {
  // The module has no allocator, so its memory never grows; the views are remade only if the buffer ever changes.
  let buf = null, M8, M64;
  const mem = () => { if (buf !== x.memory.buffer) { buf = x.memory.buffer; M8 = new Uint8Array(buf); M64 = new Float64Array(buf); } };
  const u8 = (p, n) => (mem(), M8.subarray(p, p + n));
  const f64 = (p, n) => (mem(), M64.subarray(p / 8, p / 8 + n));
  const inp = x.input(), enc = x.encoded(), nums = x.numbers(), out = x.output(), text = new TextDecoder();
  const cstr = (p) => { mem(); let e = p; while (M8[e]) e++; return text.decode(M8.subarray(p, e)); };
  const put = (bytes) => {
    if (bytes.length > 65535) return false;
    u8(inp, bytes.length).set(bytes);
    return true;
  };

  // Decodes like src/frame.mjs decode: { ok: true, frame } or { ok: false, error }. A version 1 frame of a type this
  // reader does not know is { ok: true, skip: true, frame } with the header only.
  function decode(bytes) {
    if (!put(bytes)) return { ok: false, error: 'length' };
    const st = x.decode(bytes.length);
    if (st < 0) return { ok: false, error: cstr(x.status_name(st)) };
    mem();
    const n = x.frame_info(), o = M64.subarray(out / 8, out / 8 + n);
    const f = { type: o[0], stream: o[2], seq: o[3], clock: o[4] };
    if (st > 0) return { ok: true, skip: true, frame: f };
    if (f.type === 1) {
      const [map, channels, format, k, redundant, irr] = o.slice(5);
      Object.assign(f, { channels, format, map, redundant });
      x.samples();
      const v = M64, b = nums / 8;
      if (irr) { f.offsets = []; for (let i = 0; i < k; i++) f.offsets.push(v[b + k * channels + i]); }
      f.values = [];
      for (let i = 0, j = b; i < k; i++) { const row = []; for (let c = 0; c < channels; c++) row.push(v[j++]); f.values.push(row); }
    } else if (f.type === 2) {
      const [map, m, redundant] = o.slice(5);
      x.events();
      const v = f64(nums, 5 * m);
      Object.assign(f, { map, redundant, events: [] });
      for (let i = 0; i < m; i++) f.events.push({ offset: v[5 * i], channel: v[5 * i + 1], kind: v[5 * i + 2], note: v[5 * i + 3], value: v[5 * i + 4] });
    } else if (f.type === 3) {
      f.map = o[5];
      f.json = text.decode(u8(inp + o[7], o[6]));
    } else if (f.type === 19) {
      f.offset = o[5]; f.rtt = o[6];
    }
    return { ok: true, frame: f };
  }

  const encoded = (len) => {
    if (!len) throw new Error('voltergeist.wasm: the encoder refused the frame');
    return u8(enc, len).slice();
  };
  // { stream, seq, clock, map, channels, format (1 f32, 2 i16, 3 i24 raw), values: rows, offsets?, redundant? }
  function encodeSamples(f) {
    const k = f.values.length, n = f.channels, v = f64(nums, k * n + k);
    f.values.forEach((row, i) => v.set(row, i * n));
    if (f.offsets) v.set(f.offsets, k * n);
    return encoded(x.encode_samples(f.stream ?? 0, f.seq ?? 0, f.clock ?? 0, f.map ?? 0, n, f.format, k, f.redundant ?? 0, f.offsets ? 1 : 0));
  }
  // { stream, seq, clock, map, events: [{ offset, channel, kind, note, value }], redundant? }
  function encodeEvents(f) {
    const v = f64(nums, 5 * f.events.length);
    f.events.forEach((e, i) => v.set([e.offset, e.channel, e.kind, e.note ?? 0, e.value], 5 * i));
    return encoded(x.encode_events(f.stream ?? 0, f.seq ?? 0, f.clock ?? 0, f.map ?? 0, f.events.length, f.redundant ?? 0));
  }

  // The options of src/receiver.mjs createReceiver, by the same names. cap and eventCap are bounded by the C receiver's
  // fixed buffers (2048 and 512); channels go by index, at most 8. One receiver per module: a second call resets it.
  function createReceiver({ delay = 20000, mode = 'hold', maxPending = 64, eventLate = 10000, limits = [], cap = 16384,
    eventCap = 4096, closeOnLoss = true, stale = 3e6, forget = 60e6, fallback = 'hold', fallbacks = [], restartBack = 1e6,
    offsetSlew = 1000, offsetStep = 1e5 } = {}) {
    const kind = (to) => (NAMES.includes(to) ? NAMES.indexOf(to) : 2), value = (to) => (typeof to === 'number' ? to : 0);
    fallbacks.forEach((f, i) => x.rx_fallback(i, Number(f.ch), kind(f.to), value(f.to), f.after ?? stale));
    limits.forEach((l, i) => x.rx_limit(i, Number(l.ch), l.clamp ? 1 : 0, l.clamp?.[0] ?? 0, l.clamp?.[1] ?? 0, l.slew ?? 0,
      Number.isFinite(l.start) ? 1 : 0, Number.isFinite(l.start) ? l.start : 0));
    x.rx_reset(delay, eventLate, mode === 'interpolate' ? 1 : 0, maxPending, Math.min(cap, 2048), Math.min(eventCap, 512),
      closeOnLoss ? 1 : 0, stale, forget, restartBack, offsetSlew, offsetStep, kind(fallback), value(fallback), fallbacks.length, limits.length);
    return {
      // Raw datagram bytes, decoded in C: 'clock', 'map', 'data', 'held', 'ignored' or 'reject:<why>'.
      handleBytes: (bytes, at) => (put(bytes) ? cstr(x.rx_handle(bytes.length, at)) : 'reject:length'),
      read(_key, id, now) {
        const state = cstr(x.rx_read(id, now)), n = x.rx_nvals();
        return state === 'empty' ? null : { values: n < 0 ? null : Float64Array.from(f64(out, n)), state };
      },
      due(_key, id, now) {
        const n = x.rx_due(id, now), v = f64(out, 5 * n), r = [];
        for (let i = 0; i < n; i++) r.push({ t: v[5 * i], event: { channel: v[5 * i + 1], kind: v[5 * i + 2], note: v[5 * i + 3], value: v[5 * i + 4] } });
        return r;
      },
      // The counts a trace probe step reads, in the shape of src/receiver.mjs's stream().
      stream(_key, id) {
        x.rx_probe(id);
        const [samples, events, held, stale] = f64(out, 4);
        return { playout: { size: samples }, events: { size: events }, pending: { length: held }, stale };
      },
    };
  }

  return { decode, encodeSamples, encodeEvents, createReceiver, toUnit: x.to_unit, exports: x };
}
