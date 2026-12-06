// The MCP4728 output against a fake I2C bus: command bytes from the datasheet (DS22187E figure 5-8), clamping, the rate
// cap, channel routing, and what a missing or failing i2ctransfer says.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { findI2ctransfer, dacCode, multiWrite, fastWrite, mcp4728Out, parseMcpOptions, parseChannels, i2ctransferArgs, i2ctransferBus } from '../src/mcp4728.mjs';

const fakeBus = () => { const log = []; return { log, write: (addr, bytes) => log.push([addr, [...bytes]]) }; };

test('Multi-Write bytes: 0 1 0 0 0 DAC1 DAC0 UDAC, then VREF PD1 PD0 GX D11..D8, then D7..D0', () => {
  assert.deepEqual([...multiWrite([{ dac: 0, code: 0x123 }])], [0x40, 0x01, 0x23]);
  assert.deepEqual([...multiWrite([{ dac: 3, code: 4095 }], { ref: '4.096' })], [0x46, 0x9f, 0xff]);
  assert.deepEqual([...multiWrite([{ dac: 1, code: 2048 }], { ref: '2.048', udac: 1 })], [0x43, 0x88, 0x00]);
  assert.deepEqual([...multiWrite([{ dac: 2, code: 0 }, { dac: 0, code: 1 }])], [0x44, 0x00, 0x00, 0x40, 0x00, 0x01]);
  assert.throws(() => multiWrite([{ dac: 4, code: 0 }]), /0 to 3/);
  assert.throws(() => multiWrite([{ dac: 0, code: 0 }], { ref: '5' }), /vdd, 2.048 or 4.096/);
});

test('Fast Write bytes: two a channel, A to D, power-down bits 00', () => {
  assert.deepEqual([...fastWrite([0, 4095, 0x123, 5000])], [0x00, 0x00, 0x0f, 0xff, 0x01, 0x23, 0x0f, 0xff]);
});

test('values map through min..max to 0..4095 and clamp', () => {
  assert.equal(dacCode(-1), 0); assert.equal(dacCode(1), 4095); assert.equal(dacCode(0), 2048);
  assert.equal(dacCode(5, 0, 10), 2048); assert.equal(dacCode(12, 0, 10), 4095); assert.equal(dacCode(-0.1, 0, 10), 0);
  assert.equal(dacCode(NaN, 0, 10), 0); assert.equal(dacCode(2.5, -5, 5), Math.round(0.75 * 4095));
});

test('the rate cap holds writes to the rate, and only changes are written', () => {
  const bus = fakeBus(), out = mcp4728Out({ bus, channels: [0], rate: 100 });
  out.set([0]); assert.ok(out.tick(0));
  out.set([0.5]); assert.equal(out.tick(5000), null, 'within 10 ms of the last write');
  assert.ok(out.tick(10000), 'the change goes out once the period has passed');
  assert.equal(out.tick(30000), null, 'nothing changed');
  out.set([0.5]); assert.equal(out.tick(40000), null, 'the same value again is not a change');
  assert.equal(bus.log.length, 2);
  assert.deepEqual(bus.log[1], [0x60, [0x40, 0x0b, 0xff]]);
});

test('channel routing: channels=2,0 puts source 2 on DAC A and source 0 on DAC B; min and max from the range', () => {
  const bus = fakeBus(), out = mcp4728Out({ bus, addr: 0x61, channels: parseChannels('2,0') });
  out.set([10, 99, 0], () => ({ min: 0, max: 10 }));
  out.tick(0);
  assert.deepEqual(bus.log, [[0x61, [0x40, 0x00, 0x00, 0x42, 0x0f, 0xff]]]);
  // a change on one channel sends every routed channel, so a coalesced write loses nothing
  out.set([5, 99, 0], () => ({ min: 0, max: 10 })); out.tick(1e6);
  assert.deepEqual(bus.log[1], [0x61, [0x40, 0x00, 0x00, 0x42, 0x08, 0x00]]);
});

test('--mcp4728 options and the i2ctransfer command line', () => {
  const o = parseMcpOptions('bus=3,addr=0x61,ref=2.048,channels=2,3,0,1,rate=50');
  assert.deepEqual([o.bus, o.addr, o.ref, o.channels, o.rate], [3, 0x61, '2.048', [2, 3, 0, 1], 50]);
  assert.deepEqual(parseMcpOptions('').channels, [0, 1, 2, 3]);
  assert.deepEqual(parseChannels('1-2'), [1, 2]);
  assert.throws(() => parseChannels('0-4'), /up to four/);
  assert.throws(() => parseMcpOptions('addr=0x50'), /0x60 to 0x67/);
  assert.deepEqual(i2ctransferArgs(1, 0x60, Uint8Array.from([0x40, 0x0f, 0xff])), ['-y', '1', 'w3@0x60', '0x40', '0x0f', '0xff']);
});

test('a missing i2ctransfer is reported in words, once, and stops further writes', async () => {
  const errors = [];
  const bus = i2ctransferBus({ cmd: 'no-such-i2ctransfer-here', onError: (m) => errors.push(m) });
  bus.write(0x60, Uint8Array.from([0x40, 0, 0]));
  await new Promise((r) => setTimeout(r, 300));
  assert.equal(bus.write(0x60, Uint8Array.from([0x40, 0, 0])), false);
  assert.deepEqual(errors, ['no-such-i2ctransfer-here not found: install i2c-tools (sudo apt install i2c-tools) to write to the MCP4728']);
});

test('no chip on the bus reads as no device answering; writes while busy coalesce to the latest', async () => {
  const errors = [], calls = [];
  const spawnFn = (cmd, args) => {
    const p = new EventEmitter(); p.stderr = new EventEmitter(); p.kill = () => {};
    calls.push(args);
    // the Pi 4 answered exactly this on 2026-12-06 with nothing at 0x60
    setTimeout(() => { p.stderr.emit('data', 'Error: Sending messages failed: Input/output error\n'); p.emit('close', 1); }, 10);
    return p;
  };
  const bus = i2ctransferBus({ spawnFn, onError: (m) => errors.push(m) });
  bus.write(0x60, Uint8Array.from([0x40, 0, 1]));
  bus.write(0x60, Uint8Array.from([0x40, 0, 2]));
  bus.write(0x60, Uint8Array.from([0x40, 0, 3]));
  await new Promise((r) => setTimeout(r, 100));
  assert.deepEqual(calls.map((a) => a.at(-1)), ['0x01', '0x03']);
  assert.equal(bus.failed, 2);
  assert.deepEqual(errors, ['no device answered at 0x60 on bus 1: is the MCP4728 wired and powered, and is that its address?']);
});

test('a hung i2ctransfer is killed after the timeout and reported', async () => {
  const errors = []; let killed = false;
  const spawnFn = () => { const p = new EventEmitter(); p.stderr = new EventEmitter(); p.kill = () => { killed = true; }; return p; };
  const bus = i2ctransferBus({ spawnFn, timeout: 50, onError: (m) => errors.push(m) });
  bus.write(0x60, Uint8Array.from([0x40, 0, 1]));
  await new Promise((r) => setTimeout(r, 120));
  assert.equal(killed, true);
  assert.match(errors[0], /did not finish in time on bus 1/);
  assert.equal(bus.busy, false);
});

test('i2ctransfer is found on PATH, or in /usr/sbin where a non-login shell does not look', () => {
  const dir = mkdtempSync(join(tmpdir(), 'vg-i2c-'));
  try {
    writeFileSync(join(dir, 'i2ctransfer'), '');
    assert.equal(findI2ctransfer(dir), join(dir, 'i2ctransfer'));
    const none = findI2ctransfer('');
    assert.ok(none === 'i2ctransfer' || none === '/usr/sbin/i2ctransfer' || none === '/sbin/i2ctransfer');
  } finally { rmSync(dir, { recursive: true }); }
});
