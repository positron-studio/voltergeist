// Shared by the tools: --key value arguments, host:port, and percentiles.
import { readFileSync } from 'node:fs';

// A flag with no value (or followed by another --flag) reads as true. With `self` (the tool's import.meta.url),
// --help or -h prints the tool's top comment and its defaults, then exits.
export function parseArgs(argv, defaults, self) {
  if (self && argv.some((a) => a === '--help' || a === '-h')) { printHelp(self, defaults); process.exit(0); }
  const o = { ...defaults };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) continue;
    const key = a.slice(2), next = argv[i + 1];
    if (self && !(key in defaults)) console.error(`unknown flag --${key}, ignored (--help lists the flags)`);
    if (next === undefined || next.startsWith('--')) o[key] = true;
    else { o[key] = typeof defaults[key] === 'number' ? Number(next) : next; i++; }
  }
  return o;
}

export function hostPort(s, defHost = '127.0.0.1') {
  const i = String(s).lastIndexOf(':');
  return i < 0 ? { host: defHost, port: Number(s) } : { host: s.slice(0, i) || defHost, port: Number(s.slice(i + 1)) };
}

// Microseconds in, milliseconds out.
export function percentiles(list) {
  if (!list || !list.length) return null;
  const s = Float64Array.from(list).sort(), at = (q) => s[Math.min(s.length - 1, Math.floor(q * s.length))] / 1000;
  return { n: s.length, min: s[0] / 1000, p50: at(0.5), p95: at(0.95), p99: at(0.99), max: s[s.length - 1] / 1000 };
}

export const ms = (us, d = 2) => (us === null || us === undefined || !Number.isFinite(us) ? '-' : (us / 1000).toFixed(d));

export function printHelp(self, defaults) {
  const lines = readFileSync(new URL(self), 'utf8').split('\n');
  const top = [];
  for (const l of lines.slice(lines[0]?.startsWith('#!') ? 1 : 0)) { if (!l.startsWith('//')) break; top.push(l.replace(/^\/\/ ?/, '')); }
  const defs = Object.entries(defaults).filter(([, v]) => v !== '' && v !== false).map(([k, v]) => `--${k} ${v === true ? '' : v}`.trim());
  console.log(top.join('\n') + (defs.length ? `\n\ndefaults: ${defs.join(' ')}` : ''));
}
