import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { CLAUDE_DIR, CLAUDE_MAIN, CODEX_HOME, FIXTURES, NO_HOME } from './helpers.js';

const REPO_ROOT = fileURLToPath(new URL('../..', import.meta.url));
const exampleUrl = (name: string) => pathToFileURL(join(REPO_ROOT, 'examples', name)).href;

test('daily-cost example prints daily totals against synthetic fixtures', async () => {
  const mod = (await import(exampleUrl('daily-cost.mjs'))) as {
    main: (opts?: Record<string, unknown>) => Promise<void>;
  };
  let out = '';
  await mod.main({
    home: NO_HOME,
    env: { CLAUDE_CONFIG_DIR: CLAUDE_DIR, CODEX_HOME },
    since: '2026-11-15',
    out: (s: string) => {
      out += s;
    },
  });
  assert.match(out, /^2026-11-20  \$\d+\.\d{4}$/m);

  const cli = spawnSync(
    process.execPath,
    [join(REPO_ROOT, 'examples', 'daily-cost.mjs'), '--home', join(FIXTURES, 'mistral-vibe'), '--since', '2026-01-01'],
    { encoding: 'utf8', env: { PATH: process.env.PATH } },
  );
  assert.equal(cli.status, 0, cli.stderr);
  assert.match(cli.stdout, /\S/);
});

test('session-to-markdown example formats messages and tool calls from a fixture file', async () => {
  const mod = (await import(exampleUrl('session-to-markdown.mjs'))) as {
    main: (opts?: Record<string, unknown>) => Promise<void>;
  };
  let out = '';
  await mod.main({
    file: CLAUDE_MAIN,
    out: (s: string) => {
      out += s;
    },
  });
  assert.match(out, /^# Session claude-code: 11111111-1111-4111-8111-111111111111/m);
  assert.match(out, /^## User/m);
  assert.match(out, /^## Assistant/m);
  assert.match(out, /^- Tool: `[^`]+`/m);
});

test('tool-usage example counts tool calls across an agent fixtures', async () => {
  const mod = (await import(exampleUrl('tool-usage.mjs'))) as {
    main: (opts?: Record<string, unknown>) => Promise<void>;
  };
  let out = '';
  await mod.main({
    home: NO_HOME,
    env: { CLAUDE_CONFIG_DIR: CLAUDE_DIR },
    agent: 'claude-code',
    out: (s: string) => {
      out += s;
    },
  });
  assert.match(out, /^Read  \d+$/m);
});
