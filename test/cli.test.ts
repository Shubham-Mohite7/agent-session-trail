import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { CLAUDE_DIR, CLAUDE_DRIFT, CODEX_HOME, HAS_SQLITE, isolatedEnv } from './helpers.js';

const CLI = fileURLToPath(new URL('../src/cli.js', import.meta.url));

function run(...args: string[]) {
  return runInZone('UTC', ...args);
}

function runInZone(zone: string, ...args: string[]) {
  const r = spawnSync(process.execPath, [CLI, ...args], {
    env: isolatedEnv({ CLAUDE_CONFIG_DIR: CLAUDE_DIR, CODEX_HOME, TZ: zone }),
    encoding: 'utf8',
  });
  return { code: r.status, out: r.stdout, err: r.stderr };
}

test('list shows sessions newest first and hides subagents by default', () => {
  const r = run('list', '--json', '--limit', '0');
  assert.equal(r.code, 0, r.err);
  const j = JSON.parse(r.out) as { total: number; hiddenSubagents: number; sessions: { ref: { id: string }; cwd?: string }[] };
  assert.equal(j.total, 7, "Codex subagents are only known after reading, so list shows them");
  assert.equal(j.hiddenSubagents, 1);
  assert.ok(j.sessions.some((s) => s.cwd === '/work/demo'));
  const text = run('list');
  assert.equal(text.code, 0);
  assert.match(text.out, /7 sessions/);
});

test('list filters inclusive modification days before limiting, in local time or UTC', (t) => {
  const home = mkdtempSync(join(tmpdir(), 'trail-list-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const dir = join(home, 'sessions', '2026', '11', '10');
  mkdirSync(dir, { recursive: true });
  for (const [i, date] of ['2026-11-19T12:00Z', '2026-11-20T01:00Z', '2026-11-21T12:00Z'].entries()) {
    const file = join(dir, `rollout-2026-11-10T10-00-00-11111111-1111-4111-8111-11111111111${i}.jsonl`);
    writeFileSync(file, '{}\n');
    utimesSync(file, new Date(date), new Date(date));
  }
  function list(...flags: string[]) {
    const r = spawnSync(process.execPath, [CLI, 'list', '--agent', 'codex', '--no-peek', '--json', ...flags], {
      env: isolatedEnv({ CODEX_HOME: home, TZ: 'America/Los_Angeles' }),
      encoding: 'utf8',
    });
    assert.equal(r.status, 0, r.stderr);
    return JSON.parse(r.stdout) as { total: number; sessions: { ref: { modifiedAt: string } }[] };
  }
  const local = list('--until', '2026-11-19', '--limit', '1');
  assert.equal(local.total, 2);
  assert.deepEqual(local.sessions.map((s) => s.ref.modifiedAt), ['2026-11-20T01:00:00.000Z']);
  assert.equal(list('--since', '2026-11-20').total, 1);
  const utc = list('--utc', '--since', '2026-11-20', '--until', '2026-11-20');
  assert.deepEqual(utc.sessions.map((s) => s.ref.modifiedAt), ['2026-11-20T01:00:00.000Z']);
});

test('list rejects invalid dates like stats', () => {
  for (const flag of ['--since', '--until']) {
    const r = run('list', flag, '2026-02-29');
    assert.equal(r.code, 2);
    assert.equal(r.err, run('stats', flag, '2026-02-29').err);
  }
});

test('show prints text, JSON and NDJSON for an id prefix', () => {
  const text = run('show', '1111');
  assert.equal(text.code, 0, text.err);
  assert.match(text.out, /Title: Health check endpoint/);
  assert.match(text.out, /tool call Read toolu_01READ/);
  assert.match(text.out, /Tokens: in 17, out 200/);
  const json = JSON.parse(run('show', '33333333-3333-4333-8333-333333333333', '--json').out) as { session: { agent: string }; events: unknown[] };
  assert.equal(json.session.agent, 'codex');
  assert.ok(json.events.length > 20);
  const nd = run('show', '33333333', '--ndjson').out.trim().split('\n');
  assert.equal(nd.length, json.events.length);
  assert.equal(run('show', 'zzzz').code, 2);
});

test('show --utc switches both the session range and event times to UTC', () => {
  const local = runInZone('America/Los_Angeles', 'show', '1111');
  assert.equal(local.code, 0, local.err);
  assert.match(local.out, /^Time: 2026-11-20 02:00 to 2026-11-20 02:40$/m);
  assert.match(local.out, /^02:00  tool call Read/m);

  const utc = runInZone('America/Los_Angeles', 'show', '1111', '--utc');
  assert.equal(utc.code, 0, utc.err);
  assert.match(utc.out, /^Time: 2026-11-20 10:00 to 2026-11-20 10:40 \(UTC\)$/m);
  assert.match(utc.out, /^10:00  tool call Read/m);
});

test('stats prints per-day, per-model totals', () => {
  const r = run('stats', '--json', '--utc');
  assert.equal(r.code, 0, r.err);
  const j = JSON.parse(r.out) as { duplicatesSkipped: number; rows: { model: string }[] };
  assert.equal(j.duplicatesSkipped, 1);
  assert.ok(j.rows.some((x) => x.model === 'gpt-5.5-codex'));
  assert.match(run('stats', '--since', '2026-01-01').out, /Total/);
  assert.equal(run('stats', '--since', 'yesterday').code, 2);
});

test('stats CSV writes only data to stdout and rejects JSON with CSV', () => {
  const csv = run('stats', '--csv', '--utc', '--no-cache');
  assert.equal(csv.code, 0, csv.err);
  const [header, ...rows] = csv.out.trimEnd().split('\n');
  assert.equal(header, 'date,agent,model,speed,calls,input,output,cache_read,cache_write,cost,recorded_cost,unpriced_calls');
  const json = JSON.parse(run('stats', '--json', '--utc', '--no-cache').out) as {
    rows: { cost: number; calls: number; unpricedCalls: number }[];
  };
  assert.equal(rows.length, json.rows.length);
  assert.ok(json.rows.some((row) => row.calls !== row.unpricedCalls && row.cost > 0));
  for (const [index, row] of json.rows.entries()) {
    assert.equal(rows[index]!.split(',')[9], row.calls === row.unpricedCalls ? '' : String(row.cost));
  }
  assert.doesNotMatch(csv.out, /Prices:|Total/);
  assert.match(csv.err, /Prices:/);
  assert.equal(run('stats', '--csv', '--json').code, 2);
  assert.match(run('stats', '--csv', '--json').err, /--csv and --json/);
});

test('stats names the sessions it could not read, in text and JSON, and says so for none', () => {
  const xdg = mkdtempSync(join(tmpdir(), 'agent-session-trail-cli-unreadable-'));
  mkdirSync(join(xdg, 'opencode'));
  writeFileSync(join(xdg, 'opencode', 'opencode.db'), Buffer.concat([Buffer.from('SQLite format 3\0'), Buffer.alloc(4080, 0x5a)]));
  const env = isolatedEnv({ CLAUDE_CONFIG_DIR: CLAUDE_DIR, CODEX_HOME, XDG_DATA_HOME: xdg, TZ: 'UTC' });
  const stats = (...args: string[]) => spawnSync(process.execPath, [CLI, 'stats', '--no-cache', ...args], { env, encoding: 'utf8' });
  const text = stats();
  assert.equal(text.status, 0, text.stderr);
  const sqlite = HAS_SQLITE ? '' : ' \\(1 need node:sqlite, Node 22\\.13 or later\\)';
  assert.match(text.stdout, new RegExp(`^1 session store not read in full${sqlite}; what was not read is missing from these totals$`, 'm'));
  const json = JSON.parse(stats('--json').stdout) as { sessionsUnreadable: number; storesUnreadable: number; unreadableNeedingSqlite: number };
  assert.deepEqual([json.sessionsUnreadable, json.storesUnreadable, json.unreadableNeedingSqlite], [0, 1, HAS_SQLITE ? 0 : 1]);
  const ok = run('stats', '--no-cache');
  assert.doesNotMatch(ok.out, /not read in full/);
  const none = JSON.parse(run('stats', '--json', '--no-cache').out) as { sessionsUnreadable: number; storesUnreadable: number };
  assert.deepEqual([none.sessionsUnreadable, none.storesUnreadable], [0, 0]);
});

test('doctor --strict exits 0 when clean and 1 on drift', () => {
  const clean = run('doctor', '--strict');
  assert.equal(clean.code, 0, clean.out + clean.err);
  assert.match(clean.out, /Clean/);
  const drift = run('doctor', '--strict', '--file', CLAUDE_DRIFT);
  assert.equal(drift.code, 1);
  assert.match(drift.out, /unknown type\s+brand-new-record/);
  assert.match(drift.out, /unknown field\s+assistant newTopField/);
});

test('--agent takes a comma-separated list, the same as repeating it', () => {
  const repeated = run('list', '--json', '--limit', '0', '--agent', 'claude-code', '--agent', 'codex');
  const commas = run('list', '--json', '--limit', '0', '--agent', 'claude-code,codex');
  assert.equal(commas.code, 0, commas.err);
  assert.equal(repeated.code, 0, repeated.err);
  assert.deepEqual(JSON.parse(commas.out), JSON.parse(repeated.out));
  const spaced = run('list', '--json', '--limit', '0', '--agent', 'claude-code, codex,codex');
  assert.deepEqual(JSON.parse(spaced.out), JSON.parse(repeated.out));
});

test('an unknown or empty agent inside a --agent list is an error with exit code 2', () => {
  const unknown = run('list', '--agent', 'claude-code,nope');
  assert.equal(unknown.code, 2);
  assert.match(unknown.err, /unknown agent "nope"/);
  const empty = run('list', '--agent', 'claude-code,');
  assert.equal(empty.code, 2);
  assert.match(empty.err, /empty agent name in --agent "claude-code,"/);
});

test('price prints rates, tiers, fast mode, overrides, unpriced models, JSON and exits 1 when unknown', () => {
  // Table model
  const table = run('price', 'claude-haiku-4-5');
  assert.equal(table.code, 0, table.err);
  assert.match(table.out, /Input:\s+\$1\.00 \/ MTok/);
  assert.match(table.out, /Output:\s+\$5\.00 \/ MTok/);
  assert.match(table.out, /Cache read:\s+\$0\.10 \/ MTok/);
  assert.match(table.out, /Cache write:\s+\$1\.25 \/ MTok/);
  assert.match(table.out, /Cache write \(1h\):\s+\$2\.00 \/ MTok/);
  assert.match(table.out, /LiteLLM model_prices_and_context_window\.json/);

  const tableJson = run('price', 'claude-haiku-4-5', '--json');
  assert.equal(tableJson.code, 0, tableJson.err);
  assert.deepEqual(JSON.parse(tableJson.out), { input: 1, output: 5, cacheRead: 0.1, cacheWrite: 1.25, cacheWrite1h: 2 });

  // Override model (including fast mode on claude-opus-4-7 and full override codex-mini-latest)
  const override = run('price', 'codex-mini-latest');
  assert.equal(override.code, 0, override.err);
  assert.match(override.out, /Input:\s+\$1\.50 \/ MTok/);
  assert.match(override.out, /Output:\s+\$6\.00 \/ MTok/);
  assert.match(override.out, /developers\.openai\.com\/api\/docs\/models\/codex-mini-latest \(2026-12-04\)/);

  const fastModel = run('price', 'claude-opus-4-7');
  assert.equal(fastModel.code, 0, fastModel.err);
  assert.match(fastModel.out, /Fast mode:/);
  assert.match(fastModel.out, /Input:\s+\$30\.00 \/ MTok/);
  assert.match(fastModel.out, /fast-mode \(2026-12-04\)/);

  // Tiered model (multi-tier Qwen model)
  const tiered = run('price', 'qwen3-coder-plus');
  assert.equal(tiered.code, 0, tiered.err);
  assert.match(tiered.out, /Prompt > 32,000 tokens:/);
  assert.match(tiered.out, /Prompt > 128,000 tokens:/);
  assert.match(tiered.out, /Prompt > 256,000 tokens:/);
  const tieredJson = JSON.parse(run('price', 'qwen3-coder-plus', '--json').out) as { tiers?: unknown[] };
  assert.equal(tieredJson.tiers?.length, 3);

  // Unpriced model
  const unpriced = run('price', 'codex-auto-review');
  assert.equal(unpriced.code, 0, unpriced.err);
  assert.match(unpriced.out, /codex-auto-review: unpriced/);
  assert.match(unpriced.out, /Reason: .*no per-token rate/);

  // Unknown model exits 1
  const unknown = run('price', 'no-such-model-xyz');
  assert.equal(unknown.code, 1);
  assert.match(unknown.err, /unknown model "no-such-model-xyz"/);
});
