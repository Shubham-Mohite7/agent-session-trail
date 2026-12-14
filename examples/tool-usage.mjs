// Prints how often each tool was called across all sessions of one agent.
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { findSessions, readEvents } from '../dist/index.js';

function parseArgs(argv) {
  const opts = {};
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--home' && argv[i + 1]) opts.home = argv[++i];
    else if (argv[i] === '--agent' && argv[i + 1]) opts.agent = argv[++i];
  }
  return opts;
}

export async function main(options = {}) {
  const write = options.out ?? ((s) => process.stdout.write(s));
  const agent = options.agent ?? 'claude-code';
  const counts = new Map();

  for await (const ref of findSessions({ home: options.home, env: options.env, agents: [agent] })) {
    for await (const e of readEvents(ref)) {
      if (e.kind === 'tool_call') counts.set(e.name, (counts.get(e.name) ?? 0) + 1);
    }
  }

  const lines = [...counts.entries()]
    .sort((a, b) => (b[1] !== a[1] ? b[1] - a[1] : a[0].localeCompare(b[0])))
    .map(([name, n]) => `${name}  ${n}`);
  if (lines.length === 0) lines.push(`No tool calls found for ${agent}.`);
  write(`${lines.join('\n')}\n`);
}

const isEntry = process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href;
if (isEntry) await main(parseArgs(process.argv.slice(2)));
