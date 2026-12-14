// Prints cost per day for the last 7 days using collectUsage().
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { collectUsage } from '../dist/index.js';

function parseArgs(argv) {
  const opts = {};
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--home' && argv[i + 1]) opts.home = argv[++i];
    else if (argv[i] === '--since' && argv[i + 1]) opts.since = argv[++i];
  }
  return opts;
}

export async function main(options = {}) {
  const write = options.out ?? ((s) => process.stdout.write(s));
  const now = options.now ?? new Date();
  const cutoff = new Date(now.getTime() - 6 * 86_400_000).toISOString().slice(0, 10);
  const since = options.since ?? cutoff;
  const { rows } = await collectUsage({ home: options.home, env: options.env, since, cache: false });

  const byDate = new Map();
  for (const r of rows) {
    const entry = byDate.get(r.date) ?? { cost: 0, calls: 0, unpriced: 0 };
    entry.cost += r.cost;
    entry.calls += r.calls;
    entry.unpriced += r.unpricedCalls;
    byDate.set(r.date, entry);
  }
  const lines = [...byDate.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([date, d]) => `${date}  ${d.unpriced === d.calls ? 'unpriced' : `$${d.cost.toFixed(4)}`}`);
  if (lines.length === 0) lines.push(`No usage recorded since ${since}.`);
  write(`${lines.join('\n')}\n`);
}

const isEntry = process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href;
if (isEntry) await main(parseArgs(process.argv.slice(2)));
