// A relay room (PROTOCOL.md 2, 5.3): who gets each frame, for anyone writing a relay. It reads only the head, holds no
// frames and opens no sockets; the relay calls route() for each frame and sends what it returns.
import { HELLO, PING, PONG, REPORT } from './frame.mjs';
import { clashGuard, clashHello, peekHead } from './clash.mjs';

// Roles: 'send' gets only the answers to its own streams and clash HELLOs, 'recv' gets every sender's frames and may only
// answer (PONG, REPORT), 'both' does both. A PONG or REPORT goes to the source that owns its stream id, else to the one
// that sent PINGs on it, so the clock stays end to end. name is the room's name in a clash HELLO.
export function relayRoom({ name = '', staleMs, tellMs, now } = {}) {
  const guard = clashGuard({ staleMs, tellMs, now }), roles = new Map(), pingers = new Map();
  let clashSeq = 0;
  return {
    join(key, role = 'both') {
      if (role !== 'send' && role !== 'recv' && role !== 'both') throw new RangeError(`role ${role}: send, recv or both`);
      roles.set(key, role);
    },
    leave(key) {
      roles.delete(key); guard.forget(key);
      for (const [id, k] of pingers) if (k === key) pingers.delete(id);
    },
    // [{ to, bytes }]: where this frame from `from` goes. A frame that is not voltergeist, or from a key that never
    // joined, goes nowhere. HELLO is between neighbours and is not forwarded.
    route(from, bytes) {
      const role = roles.get(from), h = peekHead(bytes);
      if (!role || !h || h.type === HELLO) return [];
      if (h.type === PONG || h.type === REPORT) {
        const to = guard.owner(h.stream) ?? pingers.get(h.stream);
        return to !== undefined && to !== from && roles.has(to) ? [{ to, bytes }] : [];
      }
      if (role === 'recv') return [];
      const v = guard.check(from, h.type, h.stream);
      if (!v.pass) return v.tell ? [{ to: from, bytes: clashHello({ stream: h.stream, seq: clashSeq++, room: name }) }] : [];
      if (h.type === PING) pingers.set(h.stream, from);
      const out = [];
      for (const [key, r] of roles) if (key !== from && r !== 'send') out.push({ to: key, bytes });
      return out;
    },
    owner: (stream) => guard.owner(stream),
    get size() { return roles.size; },
  };
}
