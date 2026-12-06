// The clock estimator against a simulated line with a known offset and asymmetric jitter.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { clockEstimator } from '../src/clock.mjs';
import { prng } from '../src/signals.mjs';

// Simulate a ping: our clock t0, out over `up` us, answered after `hold` us, back over `down` us. offset = them - us.
function pong(est, t0, offset, up, hold, down) {
  const t1 = t0 + up + offset, t2 = t1 + hold, t3 = t0 + up + hold + down;
  return est.pong({ t0, t1, clock: t2 }, t3);
}

test('a symmetric line gives the offset exactly and the round trip without the answer\'s hold time', () => {
  const est = clockEstimator();
  const b = pong(est, 1e6, 12345, 500, 70, 500);
  assert.equal(b.offset, 12345);
  assert.equal(b.rtt, 1000);
});

test('with jitter both ways the fastest third and its median stay close to the truth', () => {
  const rnd = prng(3), est = clockEstimator(120), truth = -5432.1;
  let b;
  for (let i = 0; i < 120; i++) {
    const exp = () => -Math.log(1 - rnd()) * 3000; // exponential queueing delay, mean 3 ms each way
    b = pong(est, i * 1e6, truth, 2000 + exp(), 50, 2000 + exp());
  }
  assert.equal(b.n, 120);
  assert.equal(b.used, 40);
  assert.ok(Math.abs(b.offset - truth) < 600, `offset error ${b.offset - truth} us`);
});

test('the estimator forgets beyond keep', () => {
  const est = clockEstimator(5);
  for (let i = 0; i < 5; i++) pong(est, i, 1000, 10, 0, 10);
  for (let i = 0; i < 5; i++) pong(est, i, 2000, 10, 0, 10);
  assert.equal(est.best().offset, 2000);
  assert.equal(est.best().n, 5);
});

test('one fast-one-way ping does not move the estimate', () => {
  const est = clockEstimator();
  for (let i = 0; i < 30; i++) pong(est, i * 1000, 0, 1000, 0, 1000);
  // Fast out, slow back: the lowest rtt of all, but its offset is off by half the asymmetry.
  const b = pong(est, 99999, 0, 0, 0, 1500);
  assert.equal(b.offset, 0);
});
