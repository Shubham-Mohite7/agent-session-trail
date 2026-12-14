// Prints one session (user/assistant messages and tool call names) as Markdown.
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { findSessions, readEvents, refForFile } from '../dist/index.js';

function parseArgs(argv) {
  const opts = {};
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--home' && argv[i + 1]) opts.home = argv[++i];
    else if (argv[i] === '--file' && argv[i + 1]) opts.file = argv[++i];
    else if (!argv[i].startsWith('-') && !opts.file) opts.file = argv[i];
  }
  return opts;
}

export async function main(options = {}) {
  const write = options.out ?? ((s) => process.stdout.write(s));
  let ref = options.file ? await refForFile(options.file) : undefined;
  if (!ref) {
    for await (const found of findSessions({ home: options.home, env: options.env })) {
      ref = found;
      break;
    }
  }
  if (!ref) {
    write('No session found.\n');
    return;
  }

  const parts = [`# Session ${ref.agent}: ${ref.id}`];
  for await (const e of readEvents(ref)) {
    if (e.kind === 'message' && (e.role === 'user' || e.role === 'assistant') && e.text) {
      parts.push(`\n## ${e.role === 'user' ? 'User' : 'Assistant'}\n\n${e.text}`);
    } else if (e.kind === 'tool_call') {
      parts.push(`\n- Tool: \`${e.name}\``);
    }
  }
  write(`${parts.join('\n')}\n`);
}

const isEntry = process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href;
if (isEntry) await main(parseArgs(process.argv.slice(2)));
