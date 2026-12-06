// Runs wasm32-wasi builds of c/test.c and c/trace.c under Node's WASI, so the C core is checked on a 32 bit,
// little endian target without a native binary on the host. node c/wasm/run.mjs [file.wasm ...]
import { readFile } from 'node:fs/promises';
import { WASI } from 'node:wasi';

const here = new URL('./out/', import.meta.url);
const files = process.argv.slice(2).length ? process.argv.slice(2) : ['test.wasm', 'trace.wasm'].map((f) => new URL(f, here));
let worst = 0;
for (const f of files) {
  const wasi = new WASI({ version: 'preview1', args: [String(f)], returnOnExit: true });
  const { instance } = await WebAssembly.instantiate(await readFile(f), wasi.getImportObject());
  const t0 = performance.now();
  const code = wasi.start(instance);
  console.log(`${String(f).split('/').pop()}: exit ${code} in ${(performance.now() - t0).toFixed(1)} ms`);
  worst = Math.max(worst, code);
}
process.exit(worst);
