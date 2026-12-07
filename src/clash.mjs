// The stream id clash rule (PROTOCOL.md 2, 5.1). The first source to send data on an id in a room owns it; a later
// source's frames of that id are refused and it is told with a HELLO of role 4. Used by tools/relay.mjs.
import { encode, HELLO, ROLE_CLASH, SAMPLES, EVENTS, MAP, MIDI, PONG, REPORT } from './frame.mjs';
import { nowUs } from './clock.mjs';

// The frames that make a source a sender on an id. PONG and REPORT carry the id of the stream they answer, from a
// receiver, so they never claim and are never refused.
export const claimsStream = (type) => type === SAMPLES || type === EVENTS || type === MAP || type === MIDI;

// source: any string naming where a frame came from. staleMs: an owner or a refused source silent this long on the id
// lets go of it. A refused source is told at most once per tellMs.
export function clashGuard({ staleMs = 5000, tellMs = 1000, now = Date.now } = {}) {
  const owners = new Map();    // id -> { source, at }
  const refused = new Map();   // "source id" -> { at, told }
  const PASS = { pass: true, tell: false };
  return {
    check(source, type, stream) {
      if (type === PONG || type === REPORT) return PASS;
      const t = now(), key = `${source} ${stream}`, r = refused.get(key);
      if (r && t - r.at <= staleMs) {
        r.at = t;
        const tell = t - r.told >= tellMs;
        if (tell) r.told = t;
        return { pass: false, tell };
      }
      if (r) refused.delete(key);
      if (!claimsStream(type)) return PASS;
      const o = owners.get(stream);
      if (!o || o.source === source || t - o.at > staleMs) { owners.set(stream, { source, at: t }); return PASS; }
      refused.set(key, { at: t, told: t });
      return { pass: false, tell: true };
    },
    // The source that owns this id now, or undefined.
    owner(stream) { const o = owners.get(stream); return o && now() - o.at <= staleMs ? o.source : undefined; },
    forget(source) {
      for (const [id, o] of owners) if (o.source === source) owners.delete(id);
      for (const k of refused.keys()) if (k.startsWith(`${source} `)) refused.delete(k);
    },
  };
}

// The two head fields the rule needs, read without decoding the body: { type, stream }, or null when the bytes are not a
// version 1 head. A relay forwards a frame it cannot read unchanged.
export function peekHead(u8) {
  if (!u8 || u8.length < 16 || u8[0] >> 4 !== 1) return null;
  return { type: u8[1], stream: u8[2] | (u8[3] << 8) };
}

// The HELLO a relay sends the later source: stream is the clashing id, the name says which room.
export const clashHello = ({ stream, seq = 0, clock = nowUs(), room = '' }) =>
  encode({ type: HELLO, stream, seq, clock, role: ROLE_CLASH, name: room });

// A sender's test: is this decoded frame a relay telling it that one of its ids clashed.
export const isClash = (f, ids) => f.type === HELLO && f.role === ROLE_CLASH && ids.includes(f.stream);

// A new random id from 1 to 65535, never one of `avoid` (a sender's other ids, and the one that clashed).
export function pickStreamId(avoid = [], rnd = Math.random) {
  for (;;) { const id = 1 + Math.floor(rnd() * 65535); if (!avoid.includes(id)) return id; }
}
