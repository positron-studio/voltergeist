// A browser sender with no page: test signals or a MIDI input into a socket (tools/bridge.mjs or a relay room), over
// WebSocket or, through a relay room, WebRTC. send.html and the site's /try draw it; this file draws nothing.
import { encode, decode, MAP, PING, PONG, CLOCK, REPORT, NOTE_ON, NOTE_OFF } from '../src/frame.mjs';
import { samplesMap, eventsMap } from '../src/map.mjs';
import { sampleBatcher, eventSender } from '../src/batcher.mjs';
import { clockEstimator, nowUs } from '../src/clock.mjs';
import { SIGNALS } from '../src/signals.mjs';
import { midiParser } from '../src/midi-encode.mjs';
import { isClash, pickStreamId } from '../src/clash.mjs';
import { rtcCarrier } from './rtc.mjs';

// p: { source: 'test' | 'midi', rate, channels, batch, redundant, signals: 'ramp,sine', name, stream, midich }.
// port(): the MIDI input to read now, or null. onPush(values, clock): every sample made, for a picture of what left.
export function startSender({ url, carrier = 'websocket', p, port = () => null, onPush = null, onStream = null }) {
  const midi = p.source === 'midi', rate = Number(p.rate), midich = Number(p.midich ?? -1);
  let stream = Number(p.stream), evStream = stream + 1;
  const sigs = String(p.signals).split(',').map((s) => s.trim());
  // MIDI channels appear as controllers are first moved; each change of the channel list is a new map id.
  const chans = midi ? [] : Array.from({ length: Number(p.channels) }, (_, i) => ({ name: `${sigs[i % sigs.length]}${i + 1}`, unit: 'V', min: 0, max: 1 }));
  const vals = [], index = new Map();
  let mapId = 1, map = chans.length ? samplesMap({ name: p.name, rate, channels: chans }) : null;
  const evMap = eventsMap({ name: p.name, channels: ['notes'] });
  const ws = new WebSocket(url);
  ws.binaryType = 'arraybuffer';
  const est = clockEstimator();
  const st = { frames: 0, samples: 0, bytes: 0, messages: 0, events: 0, midiIn: 0, best: null, report: null, state: 'connecting', url: ws.url, clashes: [] };
  // WebRTC through a relay (not this page's own server): the room carries the handshake, then frames go peer to peer.
  const rtc = carrier === 'webrtc' && !ws.url.includes(`//${location.host}/`) ? rtcCarrier({ ws, role: 'offer', onFrame: incoming }) : null;
  const via = () => (rtc?.open ? 'WebRTC' : 'WebSocket');
  const send = (b) => {
    if (rtc?.open) rtc.send(b); else if (ws.readyState === 1) ws.send(b); else return;
    st.messages++; st.bytes += b.length;
  };
  const batcher = sampleBatcher({ stream, mapId, map: map ?? samplesMap({ name: p.name, rate, channels: ['none'] }), k: Number(p.batch), redundant: Number(p.redundant),
    send: (b, f) => { st.frames++; st.samples += f.values.length - f.redundant; send(b); } });
  // Over a WebSocket nothing is lost, so events go once. A data channel loses like UDP, so twice (PROTOCOL.md 4.2).
  const notes = eventSender({ stream: evStream, mapId: 1, send: (b, f) => { st.events += f.events.length; send(b); if (rtc?.open) setTimeout(() => send(b), 5); } });
  let pingSeq = 0, clockSeq = 0, i = 0, t0 = 0;
  const sendMap = () => {
    if (map) send(encode({ type: MAP, stream, seq: batcher.nextSeq, clock: nowUs(), map: mapId, json: map }));
    if (midi) send(encode({ type: MAP, stream: evStream, seq: notes.nextSeq, clock: nowUs(), map: 1, json: evMap }));
  };
  // CLOCK per stream rather than stream 0, so two senders in one relay room each set their own offset.
  const sendClock = () => { if (st.best) for (const s of midi ? [stream, evStream] : [stream]) send(encode({ type: CLOCK, stream: s, seq: clockSeq++, clock: nowUs(), offset: st.best.offset, rtt: st.best.rtt })); };
  const remap = () => { map = samplesMap({ name: p.name, rate, channels: chans }); batcher.setMap(++mapId, map); sendMap(); };

  // A channel's map entry says which controller it came from and in how many bits (map keys a reader may ignore, PROTOCOL.md 4.3).
  const parser = midiParser({
    channel: midich,
    onValue(name, x, ch) {
      const n = /^cc(\d+)$/.exec(name)?.[1], midiKey = name === 'bend' ? { bend: true } : { cc: Number(n), bits: Number(n) < 32 && parser.fine(ch, Number(n)) ? 14 : 7 };
      let c = index.get(name);
      if (c === undefined) { c = chans.length; index.set(name, c); vals.push(x); chans.push({ name, min: 0, max: 1, midi: midiKey }); remap(); }
      else if (midiKey.bits && chans[c].midi.bits !== midiKey.bits) { chans[c] = { ...chans[c], midi: midiKey }; remap(); }
      vals[c] = x;
    },
  });
  // A MIDI message's timeStamp is on performance.now(), so a note keeps its own clock.
  const midiIn = (data, ts) => {
    st.midiIn++;
    const b = Array.from(data), type = b[0] & 0xf0;
    if (type !== 0x90 && type !== 0x80) { parser.parse(b); return; }
    if (midich >= 0 && (b[0] & 15) !== midich) return;
    const on = type === 0x90 && b[2] > 0, clock = ts > 0 ? (performance.timeOrigin + ts) * 1000 : nowUs();
    notes.send([{ clock, channel: 0, kind: on ? NOTE_ON : NOTE_OFF, note: b[1], value: type === 0x90 && !on ? 0 : b[2] / 127 }]);
  };
  let held = null;
  const listen = () => {
    if (held) held.onmidimessage = null;
    held = midi ? port() : null;
    if (held) held.onmidimessage = (e) => midiIn(e.data, e.timeStamp);
  };
  listen();

  ws.onmessage = (m) => { if (typeof m.data === 'string') rtc?.onSignal(m.data); else incoming(m.data); };
  function incoming(data) {
    const t3 = nowUs(), r = decode(new Uint8Array(data));
    if (!r.ok) return;
    // A relay echoes this page's own frames and carries other pages' answers; only answers for this stream count.
    if (r.frame.type === PONG && r.frame.stream === stream) { const first = !st.best; st.best = est.pong(r.frame, t3); if (first) sendClock(); }
    else if (r.frame.type === REPORT && r.frame.stream === stream) st.report = r.frame;
    // A relay's clash HELLO (PROTOCOL.md 2, 5.1): another source had this id first, so take new ones and send the maps again.
    else if (isClash(r.frame, [stream, evStream])) {
      const from = stream;
      stream = pickStreamId([from - 1, from, from + 1, 65535]); evStream = stream + 1;
      batcher.setStream(stream); notes.setStream(evStream);
      st.clashes.push({ from, to: stream }); st.report = null;
      onStream?.(stream);
      sendMap(); sendClock();
    }
  }
  const timers = [];
  ws.onopen = () => {
    st.state = 'sending'; t0 = nowUs(); sendMap(); rtc?.hello();
    timers.push(
      // Browsers clamp timers to about 4 ms; every due sample is made, stamped with its own clock. MIDI holds its last value.
      setInterval(() => {
        const due = Math.floor(((nowUs() - t0) * rate) / 1e6);
        for (; i <= due; i++) {
          if (!map) continue;
          const t = t0 + (i * 1e6) / rate;
          const v = midi ? vals : chans.map((_, c) => (SIGNALS[sigs[c % sigs.length]] ?? SIGNALS.off)((t - t0) / 1e6));
          batcher.push(v, t);
          onPush?.(v, t);
        }
      }, 1),
      setInterval(sendMap, 1000),
      setInterval(() => send(encode({ type: PING, stream, seq: pingSeq++, clock: nowUs() })), 250),
      setInterval(sendClock, 1000));
  };
  ws.onclose = () => { st.state = 'closed'; };
  return {
    st, midiIn, listen,
    get carrier() { return via(); },
    // what the carrier is doing, for a readout: WebRTC while its channel is open, else WebSocket and why
    get carrierSays() { return rtc && !rtc.open ? `WebSocket (WebRTC ${rtc.st.state})` : via(); },
    get rtc() { return rtc ? { ...rtc.st } : null; },
    get stream() { return stream; }, get evStream() { return evStream; },
    get channels() { return chans.map((c) => c.name); }, get vals() { return vals.slice(); }, get mapId() { return mapId; },
    get port() { return held; },
    // Another test signal list on the running stream: the next sample is made from it, nothing restarts.
    setSignals(list) { sigs.splice(0, sigs.length, ...String(list).split(',').map((s) => s.trim())); },
    stop() { timers.forEach(clearInterval); batcher.flush(); if (held) held.onmidimessage = null; rtc?.close(); ws.close(); st.state = 'stopped'; },
  };
}
