// The stream id clash rule (PROTOCOL.md 2, 5.1): the guard alone, a sender that is told, and tools/relay.mjs between
// two UDP senders and between a UDP sender and a room sender, through web/serve.mjs as the room server. No network.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createSocket } from 'node:dgram';
import { join } from 'node:path';
import { encode, decode, MAP, SAMPLES, PING, PONG, REPORT, HELLO, ROLE_CLASH, samplesMap, sampleBatcher, eventSender, nowUs,
  clashGuard, clashHello, isClash, peekHead, pickStreamId } from '../src/index.mjs';

const root = new URL('..', import.meta.url).pathname;
const kids = [];
after(() => { for (const k of kids) if (k.exitCode === null) k.kill('SIGKILL'); });
const start = (file, args) => {
  const p = spawn(process.execPath, [join(root, file), ...args.map(String)], { stdio: ['ignore', 'pipe', 'pipe'] });
  kids.push(p);
  let out = '';
  p.stdout.on('data', (d) => { out += d; });
  return { p, out: () => out, exited: new Promise((r) => p.on('exit', r)) };
};
const port = () => 30000 + Math.floor(Math.random() * 20000);
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 4000) => { const end = Date.now() + ms; while (Date.now() < end) { if (fn()) return true; await wait(20); } return false; };

test('clashGuard: the first source owns an id, a later one is refused and told once a second', () => {
  let t = 0;
  const g = clashGuard({ staleMs: 5000, tellMs: 1000, now: () => t });
  assert.deepEqual(g.check('a', MAP, 7), { pass: true, tell: false });
  assert.deepEqual(g.check('a', SAMPLES, 7), { pass: true, tell: false });
  assert.deepEqual(g.check('b', SAMPLES, 7), { pass: false, tell: true });
  t = 500; assert.deepEqual(g.check('b', SAMPLES, 7), { pass: false, tell: false }, 'not told again within tellMs');
  t = 1600; assert.deepEqual(g.check('b', PING, 7), { pass: false, tell: true }, 'a refused source\'s PING of the id is refused too');
  assert.equal(g.check('b', SAMPLES, 8).pass, true, 'its other ids are its own');
  assert.equal(g.check('c', PONG, 7).pass, true, 'PONG answers a stream and never claims');
  assert.equal(g.check('c', REPORT, 7).pass, true);
  assert.equal(g.check('c', PING, 7).pass, true, 'a PING on an owned id from a non-sender is not data');
  assert.equal(g.owner(7), 'a');
  t = 1700; g.check('a', SAMPLES, 7);
  // b stays refused while it keeps sending, even after a goes quiet (PROTOCOL.md 2: until it falls silent).
  for (t = 2000; t <= 9000; t += 1000) assert.equal(g.check('b', SAMPLES, 7).pass, false, `b refused at ${t}`);
  assert.equal(g.owner(7), undefined, 'a silent past staleMs lets go');
  t = 15000; assert.equal(g.check('b', SAMPLES, 7).pass, true, 'b silent past staleMs, then the id is free');
  g.forget('b');
  assert.equal(g.owner(7), undefined);
  assert.equal(g.check('d', SAMPLES, 7).pass, true);
});

test('clashHello matches the hello-clash vector, and a sender recognises it', () => {
  const b = clashHello({ stream: 4660, seq: 1, clock: 1733480000123456.5, room: 'studio' });
  assert.equal(Buffer.from(b).toString('hex'), '101034120100000002c9870e5da218430400000073747564696f');
  const f = decode(b).frame;
  assert.ok(isClash(f, [4660, 4661]));
  assert.ok(!isClash(f, [11, 12]));
  assert.ok(!isClash({ ...f, role: 1 }, [4660]));
  assert.deepEqual(peekHead(b), { type: HELLO, stream: 4660 });
  assert.equal(peekHead(new Uint8Array(15)), null);
  assert.equal(peekHead(Uint8Array.from({ length: 16 }, () => 0x20)), null, 'version 2 is not read');
  for (let i = 0; i < 2000; i++) { const id = pickStreamId([5, 65535]); assert.ok(id >= 1 && id <= 65534 && id !== 5); }
});

test('sampleBatcher and eventSender setStream: the next frame carries the new id', () => {
  const got = [], map = samplesMap({ name: 'x', rate: 1000, channels: ['a'] });
  const b = sampleBatcher({ stream: 1, mapId: 1, map, k: 2, redundant: 1, send: (_, f) => got.push(f) });
  b.push([0], 0); b.push([0.1], 1000); b.push([0.2], 2000);
  b.setStream(9);
  b.push([0.3], 3000); b.push([0.4], 4000);
  assert.deepEqual(got.map((f) => [f.stream, f.redundant]), [[1, 0], [1, 1], [9, 0]], 'held samples leave under the old id, nothing repeats into the new');
  assert.equal(b.stream, 9);
  const ev = [], e = eventSender({ stream: 2, mapId: 1, send: (_, f) => ev.push(f.stream) });
  e.send([{ clock: 0, channel: 0, kind: 1, value: 1 }]); e.setStream(10); e.send([{ clock: 1, channel: 0, kind: 1, value: 0 }]);
  assert.deepEqual(ev, [2, 10]);
});

test('send.mjs: a clash HELLO for its id makes it pick a new one and send its map again', async () => {
  const sock = createSocket('udp4'), frames = [];
  await new Promise((r) => sock.bind(0, '127.0.0.1', r));
  let from = null;
  sock.on('message', (m, ri) => { from = ri; const r = decode(m); if (r.ok) frames.push(r.frame); });
  const tx = start('tools/send.mjs', ['--to', `127.0.0.1:${sock.address().port}`, '--stream', 4242, '--gate', '--seconds', 1.2, '--quiet', '--json']);
  assert.ok(await until(() => frames.some((f) => f.type === SAMPLES)), 'samples arrive');
  // A HELLO for another id is ignored.
  sock.send(clashHello({ stream: 999, room: 'r' }), from.port, from.address);
  await wait(100);
  sock.send(clashHello({ stream: 4242, room: 'r' }), from.port, from.address);
  const at = frames.length;
  await tx.exited;
  sock.close();
  const res = JSON.parse(tx.out().trim().split('\n').at(-1));
  assert.equal(res.clashes.length, 1, JSON.stringify(res.clashes));
  assert.equal(res.clashes[0].from, 4242);
  const id = res.stream;
  assert.ok(id !== 4242 && id !== 4243 && id !== 4241 && id >= 1 && id <= 65534);
  const later = frames.slice(at + 5);   // a few frames may have left before the HELLO landed
  assert.ok(later.some((f) => f.type === MAP && f.stream === id), 'MAP on the new id');
  assert.ok(later.some((f) => f.type === MAP && f.stream === id + 1), 'the gate stream moved with it');
  assert.ok(later.some((f) => f.type === SAMPLES && f.stream === id));
  assert.ok(!later.some((f) => f.stream === 4242 || f.stream === 4243), 'nothing more on the old ids');
});

test('relay.mjs: two UDP senders on one id, the later is refused and re-picks; a later room sender is told too', async () => {
  const web = port(), udpPort = port(), room = `vg-clash-${process.pid}`;
  const srv = start('web/serve.mjs', ['--port', web]);
  assert.ok(await until(() => srv.out().includes('serve:')), 'room server up');
  const relay = start('tools/relay.mjs', ['--room', room, '--port', udpPort, '--relay', `ws://127.0.0.1:${web}`]);
  assert.ok(await until(() => relay.out().includes('joined')), 'relay joined the room');

  // An observer in the room: every frame of the clashing id it sees.
  const watch = new WebSocket(`ws://127.0.0.1:${web}/room/${room}/ws`);
  watch.binaryType = 'arraybuffer';
  const seen = [];
  watch.onmessage = (m) => { const r = decode(new Uint8Array(m.data)); if (r.ok) seen.push(r.frame); };
  await new Promise((r, j) => { watch.onopen = r; watch.onerror = j; });

  const a = start('tools/send.mjs', ['--to', `127.0.0.1:${udpPort}`, '--stream', 4242, '--seconds', 2.5, '--quiet', '--json']);
  assert.ok(await until(() => seen.some((f) => f.type === SAMPLES && f.stream === 4242)), 'the first sender reaches the room');
  const b = start('tools/send.mjs', ['--to', `127.0.0.1:${udpPort}`, '--stream', 4242, '--seconds', 1.5, '--quiet', '--json']);

  // A room sender (as a browser page) starts on the same id while A holds it.
  await wait(300);
  const page = new WebSocket(`ws://127.0.0.1:${web}/room/${room}/ws`);
  page.binaryType = 'arraybuffer';
  const told = [];
  page.onmessage = (m) => { const r = decode(new Uint8Array(m.data)); if (r.ok && isClash(r.frame, [4242])) told.push(r.frame); };
  await new Promise((r, j) => { page.onopen = r; page.onerror = j; });
  const map = samplesMap({ name: 'page', rate: 1000, channels: ['p'] });
  page.send(encode({ type: MAP, stream: 4242, seq: 0, clock: nowUs(), map: 1, json: map }));
  const pb = sampleBatcher({ stream: 4242, mapId: 1, map, k: 10, send: (bytes) => page.send(bytes) });
  for (let i = 0; i < 50; i++) pb.push([0.5], nowUs() + i * 1000);
  assert.ok(await until(() => told.length > 0), 'the room sender got a clash HELLO');
  assert.equal(told[0].role, ROLE_CLASH);
  assert.equal(told[0].name, room);

  const [ra, rb] = await Promise.all([a.exited.then(() => a.out()), b.exited.then(() => b.out())]);
  page.close(); watch.close();
  relay.p.kill('SIGTERM'); await relay.exited;
  srv.p.kill('SIGTERM'); await srv.exited;
  const A = JSON.parse(ra.trim().split('\n').at(-1)), B = JSON.parse(rb.trim().split('\n').at(-1));
  assert.equal(A.clashes.length, 0, 'the first sender keeps its id');
  assert.equal(A.stream, 4242);
  assert.equal(B.clashes.length, 1, 'the later sender was told');
  assert.notEqual(B.stream, 4242);
  // In the room, id 4242 from UDP is one sender: its samples' seq never repeats (two senders from 0 would). The page's
  // own frames reach the observer straight from the room server, and are told apart by their one channel.
  const seqs = seen.filter((f) => f.type === SAMPLES && f.stream === 4242 && f.channels === 4).map((f) => f.seq);
  assert.ok(seqs.length > 100, `${seqs.length} frames of 4242`);
  assert.equal(new Set(seqs).size, seqs.length, 'no seq of 4242 arrived twice, so only one UDP sender got through');
  assert.ok(seen.some((f) => f.type === MAP && f.stream === B.stream), 'the later sender\'s map on its new id reached the room');
});
