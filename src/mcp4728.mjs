// MCP4728 out: four 12 bit DAC channels over I2C (Microchip DS22187E). Part of the kit, not of the wire format.
// Multi-Write (section 5.6.2): per channel 3 bytes carrying VREF, gain and the code, so every write is self contained.
// why: hardware/README.md, "Wiring the Electrokit board to a Pi", and README.md, "MCP4728".
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { delimiter, join } from 'node:path';

// i2c-tools installs into /usr/sbin, which a non-login shell (ssh host cmd, systemd) leaves off PATH.
export function findI2ctransfer(path = process.env.PATH ?? '') {
  for (const dir of [...path.split(delimiter).filter(Boolean), '/usr/sbin', '/sbin']) if (existsSync(join(dir, 'i2ctransfer'))) return join(dir, 'i2ctransfer');
  return 'i2ctransfer';
}

export const MCP4728_ADDR = 0x60, MCP4728_MAX = 4095;
// Reference: 'vdd' (VREF 0, gain 1), '2.048' (internal, gain 1), '4.096' (internal, gain 2, needs VDD of 5 V).
export const MCP4728_REFS = { vdd: { vref: 0, gain: 0 }, '2.048': { vref: 1, gain: 0 }, '4.096': { vref: 1, gain: 1 } };

// A value in min..max to a code 0..4095, clamped; NaN reads as min.
export function dacCode(x, min = -1, max = 1) {
  const t = max === min ? 0 : (x - min) / (max - min);
  return t >= 1 ? MCP4728_MAX : t > 0 ? Math.round(t * MCP4728_MAX) : 0;
}

// Multi-Write bytes for [{ dac 0..3, code }]: 0b01000 DAC1 DAC0 UDAC, VREF PD1 PD0 GX D11..D8, D7..D0.
// udac 0 updates each output at its own last byte (no LDAC needed); 1 waits for an LDAC pulse.
export function multiWrite(writes, { ref = 'vdd', udac = 0 } = {}) {
  const r = MCP4728_REFS[ref];
  if (!r) throw new RangeError(`MCP4728 reference is vdd, 2.048 or 4.096, not ${ref}`);
  const out = [];
  for (const { dac, code } of writes) {
    if (!(dac >= 0 && dac <= 3)) throw new RangeError(`MCP4728 channel is 0 to 3, not ${dac}`);
    const c = Math.max(0, Math.min(MCP4728_MAX, code | 0));
    out.push(0x40 | (dac << 1) | (udac ? 1 : 0), (r.vref << 7) | (r.gain << 4) | (c >> 8), c & 0xff);
  }
  return Uint8Array.from(out);
}

// Fast Write (section 5.6.1) for all four codes, A to D, PD bits 00: two bytes a channel, VREF and gain untouched.
export const fastWrite = (codes) => Uint8Array.from(codes.flatMap((c) => { c = Math.max(0, Math.min(MCP4728_MAX, c | 0)); return [c >> 8, c & 0xff]; }));

// '0-3', '2,3,0,1' or '1' to the source channel for DAC A, B, C, D (undefined where nothing is routed).
export function parseChannels(s = '0-3') {
  const list = String(s).split(',').flatMap((p) => {
    const m = /^(\d+)-(\d+)$/.exec(p.trim());
    if (!m) return [Number(p)];
    const out = [];
    for (let i = Number(m[1]); i <= Number(m[2]); i++) out.push(i);
    return out;
  });
  if (list.length > 4 || list.some((x) => !Number.isInteger(x) || x < 0 || x > 254)) throw new RangeError(`channels: up to four source channels, got ${s}`);
  return list;
}

// 'bus=1,addr=0x60,ref=vdd,channels=0-3,rate=200' to options; a comma not followed by key= stays in channels.
export function parseMcpOptions(s) {
  const o = { bus: 1, addr: MCP4728_ADDR, ref: 'vdd', channels: [0, 1, 2, 3], rate: 200, min: undefined, max: undefined, stream: undefined };
  if (typeof s !== 'string' || !s) return o;
  for (const part of s.split(/,(?=[a-z]+=)/)) {
    const [k, v] = part.split('=');
    if (k === 'bus') o.bus = Number(v);
    else if (k === 'addr') o.addr = Number(v);
    else if (k === 'ref') o.ref = v;
    else if (k === 'channels') o.channels = parseChannels(v);
    else if (k === 'rate') o.rate = Number(v);
    else if (k === 'min' || k === 'max') o[k] = Number(v);
    else if (k === 'stream') o.stream = v;
    else throw new RangeError(`--mcp4728: unknown option ${k}`);
  }
  if (!MCP4728_REFS[o.ref]) throw new RangeError(`--mcp4728 ref is vdd, 2.048 or 4.096, not ${o.ref}`);
  if (!(o.addr >= 0x60 && o.addr <= 0x67)) throw new RangeError(`--mcp4728 addr is 0x60 to 0x67, not ${o.addr}`);
  return o;
}

// The chip: set(values, ranges) with the source channels' values, tick(now) writes at most rate times a second and only
// when a code changed. bus.write(addr, bytes) is injected; ldac() (optional) is pulsed after each write with udac 1.
export function mcp4728Out({ bus, addr = MCP4728_ADDR, ref = 'vdd', channels = [0, 1, 2, 3], rate = 200, ldac = null }) {
  const period = 1e6 / rate, codes = new Array(channels.length).fill(null), sent = new Array(channels.length).fill(null);
  let at = -Infinity, writes = 0, skipped = 0;
  return {
    // values: the stream's values by source channel; range(c) gives { min, max } for source channel c.
    set(values, range = () => ({})) {
      channels.forEach((src, dac) => {
        if (src === undefined || values?.[src] === undefined) return;
        const { min = -1, max = 1 } = range(src) ?? {};
        codes[dac] = dacCode(values[src], min, max);
      });
    },
    // now in microseconds. Returns the bytes written, or null.
    tick(now) {
      if (now - at < period) { skipped++; return null; }
      // Every routed channel goes out when any changed, so a bus that coalesces or drops a write loses nothing.
      if (!codes.some((code, dac) => code !== null && code !== sent[dac])) return null;
      const list = [];
      codes.forEach((code, dac) => { if (code !== null) list.push({ dac, code }); });
      const bytes = multiWrite(list, { ref, udac: ldac ? 1 : 0 });
      bus.write(addr, bytes);
      if (ldac) ldac();
      for (const { dac, code } of list) sent[dac] = code;
      at = now; writes++;
      return bytes;
    },
    get codes() { return codes.slice(); },
    get writes() { return writes; },
    get skipped() { return skipped; },
  };
}

const hex = (b) => '0x' + b.toString(16).padStart(2, '0');

// The i2ctransfer command line for one write: i2ctransfer -y 1 w9@0x60 0x40 ...
export const i2ctransferArgs = (bus, addr, bytes) => ['-y', String(bus), `w${bytes.length}@${hex(addr)}`, ...Array.from(bytes, hex)];

// What a failed i2ctransfer means, in words.
export function i2cProblem(err, { bus, addr, cmd = 'i2ctransfer', stderr = '' }) {
  if (err?.code === 'ENOENT') return `${cmd} not found: install i2c-tools (sudo apt install i2c-tools) to write to the MCP4728`;
  // The Pi's bcm2835 driver reports a NACK as EIO (Input/output error), others as EREMOTEIO or ENXIO.
  if (/Remote I\/O|Input\/output error|No such device or address|NACK/i.test(stderr)) return `no device answered at ${hex(addr)} on bus ${bus}: is the MCP4728 wired and powered, and is that its address?`;
  if (/Permission denied/i.test(stderr)) return `no permission for /dev/i2c-${bus}: add the user to the i2c group`;
  if (/Could not open file|No such file/i.test(stderr) || (stderr && !existsSync(`/dev/i2c-${bus}`))) return `no /dev/i2c-${bus}: enable I2C (sudo raspi-config, Interface Options, I2C) or pick another bus=`;
  if (err?.timeout) return `${cmd} did not finish in time on bus ${bus}: the bus may be held low`;
  return `${cmd} failed on bus ${bus} at ${hex(addr)}: ${stderr.trim() || err?.message || 'exit ' + err?.code}`;
}

// A bus that spawns i2ctransfer per write. One process at a time: writes that arrive while one runs are coalesced to
// the latest per address, which is what a control voltage wants. onError gets each distinct problem once, in words.
export function i2ctransferBus({ bus = 1, cmd = findI2ctransfer(), timeout = 1000, onError = (m) => console.error(m), spawnFn = spawn } = {}) {
  const pending = new Map(), seen = new Set();
  let running = false, done = 0, failed = 0, fatal = null;
  const report = (m) => { if (!seen.has(m)) { seen.add(m); onError(m); } };
  function next() {
    if (running || fatal || !pending.size) return;
    const [addr, bytes] = pending.entries().next().value;
    pending.delete(addr);
    running = true;
    let stderr = '', timer = null, settled = false;
    const finish = (err) => {
      if (settled) return; settled = true;
      clearTimeout(timer); running = false;
      if (err) {
        failed++;
        report(i2cProblem(err, { bus, addr, cmd, stderr }));
        if (err.code === 'ENOENT') fatal = err;
      } else done++;
      next();
    };
    const p = spawnFn(cmd, i2ctransferArgs(bus, addr, bytes), { stdio: ['ignore', 'ignore', 'pipe'] });
    p.stderr?.on('data', (d) => { stderr += d; });
    p.on('error', finish);
    p.on('close', (code) => finish(code === 0 ? null : { code }));
    timer = setTimeout(() => { p.kill('SIGKILL'); finish({ timeout: true }); }, timeout);
  }
  return {
    write(addr, bytes) { if (fatal) return false; pending.set(addr, bytes); next(); return true; },
    get busy() { return running; },
    get done() { return done; },
    get failed() { return failed; },
    get fatal() { return fatal ? i2cProblem(fatal, { bus, addr: MCP4728_ADDR, cmd }) : null; },
  };
}
