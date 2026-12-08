// make scenarios / make scenario-<name>: runs fault scenarios against the local Anvil chain and
// writes a report per scenario to docs/scenarios.
import { relative } from 'node:path';
import { REPO_DIR, World } from './harness.js';
import { scenarios } from './scenarios.js';

const arg = process.argv[2] ?? 'all';
const chosen =
  arg === 'all' ? scenarios : scenarios.filter((s) => s.name === arg);
if (chosen.length === 0) {
  console.error(`scenarios: all, ${scenarios.map((s) => s.name).join(', ')}`);
  process.exit(1);
}

let failed = 0;
for (const s of chosen) {
  console.log(`== ${s.name}: ${s.title}`);
  const w = new World(s.name);
  try {
    await w.setup();
    await s.run(w);
  } catch (err) {
    w.report.error = (err as Error).message.split('\n')[0];
    console.log(`  error: ${w.report.error}`);
  } finally {
    await w.stopAll();
  }
  const out = w.write(s);
  console.log(
    `  ${w.report.passed ? 'passed' : 'FAILED'}: ${relative(REPO_DIR, out)}`,
  );
  if (!w.report.passed) failed++;
}
console.log(
  failed
    ? `${failed} of ${chosen.length} failed`
    : `all ${chosen.length} passed`,
);
process.exit(failed ? 1 : 0);
