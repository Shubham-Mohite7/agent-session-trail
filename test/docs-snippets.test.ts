/**
 * Runs every `js` code block of README.md and docs/adopting.md, so the code
 * people copy into their projects matches the current API.
 *
 * Each block is written to its own .mjs file inside the repository (so the
 * bare import `agent-session-trail` resolves to this package through its
 * `exports`, against the built dist/, as it would for a consumer) and run in
 * a child Node with a home folder built from the Claude Code and Codex
 * fixtures. The child gets HOME and USERPROFILE pointing there and none of
 * the agents' location variables, so the blocks, which use the default
 * locations as a reader's code would, never see the real history of the
 * machine that runs the tests. A block passes when it exits 0, prints
 * something and writes nothing to standard error (Node's SQLite
 * ExperimentalWarning excepted).
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { FIXTURES } from './helpers.js';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));

function blocks(file: string): string[] {
  const text = readFileSync(join(ROOT, file), 'utf8').replaceAll('\r\n', '\n');
  return [...text.matchAll(/^```js\n([\s\S]*?)^```$/gm)].map((m) => m[1]!);
}

/** A folder inside the repository holding a fake home and, beside it, `fixtures` (the same home, for the block that names it). */
function workDir(): { dir: string; home: string } {
  mkdirSync(join(ROOT, '.test-build'), { recursive: true });
  const dir = mkdtempSync(join(ROOT, '.test-build', 'snippets-'));
  const home = join(dir, 'fixtures');
  cpSync(join(FIXTURES, 'claude', 'projects'), join(home, '.claude', 'projects'), { recursive: true });
  cpSync(join(FIXTURES, 'codex', 'sessions'), join(home, '.codex', 'sessions'), { recursive: true });
  cpSync(join(FIXTURES, 'codex', 'archived_sessions'), join(home, '.codex', 'archived_sessions'), { recursive: true });
  return { dir, home };
}

function env(home: string): Record<string, string> {
  const keep: Record<string, string> = { HOME: home, USERPROFILE: home };
  // Windows needs these to start a process and to find its temp folder.
  for (const k of ['PATH', 'Path', 'SystemRoot', 'SYSTEMROOT', 'TEMP', 'TMP', 'TMPDIR']) {
    const v = process.env[k];
    if (v !== undefined) keep[k] = v;
  }
  return keep;
}

const { dir, home } = workDir();

for (const file of ['README.md', 'docs/adopting.md']) {
  const found = blocks(file);
  test(`${file} has js blocks`, () => assert.ok(found.length > 0));
  found.forEach((code, i) => {
    const firstLine = code.split('\n').find((l) => l && !l.startsWith('import'))?.trim() ?? '';
    test(`${file} block ${i + 1} runs: ${firstLine.slice(0, 60)}`, () => {
      const path = join(dir, `${file.replace(/\W/g, '-')}-${i + 1}.mjs`);
      writeFileSync(path, code);
      const r = spawnSync(process.execPath, [path], { cwd: dir, env: env(home), encoding: 'utf8', timeout: 60_000 });
      const stderr = r.stderr
        .split('\n')
        .filter((l) => l && !/ExperimentalWarning: SQLite|--trace-warnings/.test(l))
        .join('\n');
      assert.equal(r.status, 0, `exit ${r.status}\n${r.stderr}`);
      assert.equal(stderr, '', stderr);
      assert.ok(r.stdout.trim().length > 0, 'printed nothing');
    });
  });
}
