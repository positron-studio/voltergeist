// relayRoom (src/room.mjs): who gets each frame in a relay room. Pure, no sockets.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { encode, decode, MAP, SAMPLES, PING, PONG, REPORT, HELLO, ROLE_CLASH, F32, samplesMap, relayRoom } from '../src/index.mjs';

const map = samplesMap({ name: 'm', rate: 100, channels: ['a'] });
const mapOn = (stream) => encode({ type: MAP, stream, seq: 0, clock: 1, map: 1, json: map });
const data = (stream) => encode({ type: SAMPLES, stream, seq: 0, clock: 1, map: 1, format: F32, channels: 1, redundant: 0, values: [[0.5]] });
const ping = (stream) => encode({ type: PING, stream, seq: 0, clock: 1 });
const pong = (stream) => encode({ type: PONG, stream, seq: 0, clock: 3, t0: 1, t1: 2 });
const report = (stream) => encode({ type: REPORT, stream, seq: 0, clock: 3, fraction: 0, lost: 0, highest: 0, jitter: 0, late: 0, recovered: 0 });
const hello = () => encode({ type: HELLO, stream: 0, seq: 0, clock: 1, role: 1 });
const to = (out) => out.map((o) => o.to).sort();

test('relayRoom: a sender reaches every receiver, never itself or another sender', () => {
  const r = relayRoom();
  r.join('s1', 'send'); r.join('s2', 'send'); r.join('r1', 'recv'); r.join('r2', 'recv');
  assert.deepEqual(to(r.route('s1', mapOn(7))), ['r1', 'r2']);
  assert.deepEqual(to(r.route('s1', data(7))), ['r1', 'r2']);
  assert.equal(r.route('s1', data(7))[0].bytes.length, data(7).length, 'the frame goes unchanged');
});

test('relayRoom: a receiver only answers, and an answer goes to the owner of the stream', () => {
  const r = relayRoom();
  r.join('s1', 'send'); r.join('s2', 'send'); r.join('r', 'recv');
  r.route('s1', mapOn(7)); r.route('s2', mapOn(9));
  assert.deepEqual(to(r.route('r', pong(7))), ['s1']);
  assert.deepEqual(to(r.route('r', report(9))), ['s2']);
  assert.deepEqual(r.route('r', data(11)), [], 'a receiver\'s data goes nowhere');
  assert.deepEqual(r.route('r', pong(5)), [], 'an answer for a stream nobody owns or pinged goes nowhere');
});

test('relayRoom: before any data, an answer goes to the source that pinged on that id', () => {
  const r = relayRoom();
  r.join('s1', 'send'); r.join('s2', 'send'); r.join('r', 'recv');
  assert.deepEqual(to(r.route('s1', ping(7))), ['r']);
  assert.deepEqual(to(r.route('r', pong(7))), ['s1']);
});

test('relayRoom: a later sender on an id is refused and told with a clash HELLO, once a second', () => {
  let t = 0;
  const r = relayRoom({ name: 'vg-x', now: () => t });
  r.join('a', 'send'); r.join('b', 'send'); r.join('rx', 'recv');
  r.route('a', mapOn(7));
  const told = r.route('b', data(7));
  assert.equal(told.length, 1); assert.equal(told[0].to, 'b');
  const h = decode(told[0].bytes).frame;
  assert.equal(h.type, HELLO); assert.equal(h.role, ROLE_CLASH); assert.equal(h.stream, 7); assert.equal(h.name, 'vg-x');
  assert.deepEqual(r.route('b', data(7)), [], 'not told again within the second');
  t = 1500;
  assert.equal(r.route('b', data(7))[0].to, 'b', 'told again after a second');
});

test('relayRoom: leave lets go of a source\'s ids; HELLO, junk and strangers go nowhere', () => {
  const r = relayRoom();
  r.join('a', 'send'); r.join('b', 'send'); r.join('rx', 'recv');
  r.route('a', mapOn(7));
  r.leave('a');
  assert.deepEqual(to(r.route('b', mapOn(7))), ['rx'], 'b may take the id once a has left');
  assert.deepEqual(r.route('b', hello()), []);
  assert.deepEqual(r.route('b', new Uint8Array(20)), [], 'not voltergeist');
  assert.deepEqual(r.route('nobody', mapOn(3)), [], 'never joined');
  assert.throws(() => r.join('x', 'listen'), /role/);
  assert.equal(r.size, 2);
});

test('relayRoom: in a room of peers that both send and receive, a frame goes to every other peer', () => {
  const r = relayRoom();
  r.join('p1'); r.join('p2'); r.join('p3');
  assert.deepEqual(to(r.route('p1', data(4))), ['p2', 'p3']);
  assert.deepEqual(to(r.route('p2', pong(4))), ['p1'], 'and an answer still goes only to the owner');
});
