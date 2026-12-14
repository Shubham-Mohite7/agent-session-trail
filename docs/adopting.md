# Replacing a hand-written parser

This guide is for projects that read coding agents' session files themselves (cost trackers, session viewers, memory tools, audit tools) and want to read them through agent-session-trail instead. It maps the jobs such parsers usually do to library calls.

Every `js` block in this file and in the README runs in the test suite (`test/docs-snippets.test.ts`) against a home folder built from the test fixtures, so the code below matches the current API.

## Install and version range

```
npm install agent-session-trail
```

Before 1.0 a breaking change raises the minor version, so `^0.1.3` receives fixes and additions and never a breaking change. `SCHEMA_VERSION` (now 1) changes only on a breaking change to the event types. New event kinds and new optional fields keep it: handle the kinds you use and ignore the rest.

The package is ESM with bundled types and no runtime dependencies. CommonJS code can load it with `require('agent-session-trail')` on every Node version the package supports (22.13 and later).

## What maps to what

| What a parser usually does | Library call |
|---|---|
| Walk `~/.claude/projects`, `~/.codex/sessions` and other agents' folders | `findSessions({ agents })` yields a `SessionRef` per session from listings and stats, honouring each agent's own environment variables |
| Parse one session file | `readEvents(ref)` streams events; `readSession(ref)` folds them into a `Session` summary |
| Read a session's title, folder and start time for a list | `peekSession(ref)` reads only the first 40 records |
| Per-call token counts, with cache reads and writes split out | `usage` events: `e.usage.input`, `cacheRead`, `cacheWrite`, `cacheWrite1h`, `output`, `reasoning` |
| Skip calls copied into resumed and forked sessions | `CallIndex`, or `collectUsage`, which does it for you |
| Tokens and cost per day, agent and model | `collectUsage({ since, until })` |
| Price tokens yourself | `priceCall(model, usage, undefined, speed)`, or the agent's own `e.cost` |
| Find subagents and their parents | `ref.parentSessionId` and `ref.subagent`, and `session.parentSessionId` after reading |
| Messages and tool calls for a viewer or memory tool | `message`, `tool_call` and `tool_result` events, joined by `callId` |
| Tell "no usage" from "usage not recorded" | `session.usageRecorded === false` |
| Find out that an agent changed its format | `runDoctor()` and `strictFailure(report)`, or `npx agent-session-trail doctor --strict` |
| Test against fixed files | `home`, the per-agent location options and `env: {}` |

## Per-call token usage

One `usage` event is one model call. Every agent's counts are mapped to the same rule: `input` excludes cache reads and writes, `output` includes reasoning, and `reasoning` and `cacheWrite1h` are subsets of `output` and `cacheWrite`. Claude Code writes one record per content block, each repeating the message's usage; the library emits one event per message with the final counts.

```js
import { findSessions, readEvents } from 'agent-session-trail';

for await (const ref of findSessions({ agents: ['claude-code', 'codex'] })) {
  for await (const e of readEvents(ref)) {
    if (e.kind !== 'usage') continue;
    const { input, cacheRead, cacheWrite, cacheWrite1h = 0, output, reasoning = 0 } = e.usage;
    console.log(ref.agent, ref.id, e.timestamp, e.model, input, cacheRead, cacheWrite, cacheWrite1h, output, reasoning);
  }
}
```

A usage event also carries `provider` when the agent recorded one, `cost` when the agent recorded a US dollar amount, `speed` when the provider served the call at a non-standard speed (such as Anthropic's fast mode), and `dedupeKey`.

## Counting each call once

Claude Code copies earlier messages into resumed and forked session files, Codex copies its parent's records into forks and subagents, and several other agents do the same. Summing every usage event counts those calls twice. Each usage event carries a `dedupeKey`, prefixed with the agent. Codex also needs `dedupeOwner` and `lineage`, because one call can be recorded under two different sessions of one family. `CallIndex` handles both: call `link` for every event before the first `has`, then keep the first copy of each call.

```js
import { findSessions, readEvents, CallIndex } from 'agent-session-trail';

const calls = [];
for await (const ref of findSessions({ agents: ['claude-code', 'codex'] })) {
  for await (const e of readEvents(ref)) if (e.kind === 'usage') calls.push({ agent: ref.agent, e });
}

const index = new CallIndex();
for (const { e } of calls) index.link(e);
const unique = calls.filter(({ e }) => {
  if (index.has(e)) return false;
  index.add(e);
  return true;
});
console.log(calls.length + ' usage events, ' + unique.length + ' distinct calls');
```

`findSessions` returns sessions in a stable order (by agent, then path), so the same copy is kept on every run. A program that removes duplicates by `dedupeKey` alone counts some Codex calls twice.

## Tokens and cost per day

`collectUsage` does discovery, reading, de-duplication and pricing in one call. It reads changed sessions in worker threads. With `cache: true` it keeps per-session results in a cache file and rereads only sessions whose files changed. Without it, the library writes nothing.

```js
import { collectUsage } from 'agent-session-trail';

const report = await collectUsage({ agents: ['claude-code', 'codex'], since: '2025-01-01', utc: true });
for (const r of report.rows) {
  const cost = r.unpricedCalls === r.calls ? 'unpriced' : r.cost.toFixed(4);
  console.log(r.date, r.agent, r.model, r.calls, r.usage.input, r.usage.cacheRead, r.usage.output, cost);
}
console.log(report.duplicates + ' copied calls counted once, ' + report.unreadable + ' sessions could not be read');
```

Each row carries `cost` (the agent's recorded dollars where it has them, else tokens priced from a table generated from LiteLLM's price list at a pinned commit), `recordedCost` (the recorded part) and `unpricedCalls` (calls the table cannot price). A row whose calls are all unpriced has `cost` 0, which does not mean free. `report.undatedOutsideWindow` counts calls with no usable time that a `since` or `until` window left out.

## Pricing tokens yourself

To keep your own aggregation and use the library's price table:

```js
import { findSessions, readEvents, priceCall } from 'agent-session-trail';

let total = 0;
let unpriced = 0;
for await (const ref of findSessions({ agents: ['claude-code'] })) {
  for await (const e of readEvents(ref)) {
    if (e.kind !== 'usage') continue;
    const cost = e.cost > 0 ? e.cost : priceCall(e.model, e.usage, undefined, e.speed);
    if (cost === undefined) unpriced++;
    else total += cost;
  }
}
console.log('USD ' + total.toFixed(6) + ', unpriced calls ' + unpriced);
```

This sums every usage event, copies included; combine it with `CallIndex` above to count each call once. `priceCall` returns `undefined` for a model the table does not have and for a speed it has no rates for, never a guess. `UNPRICED_MODELS` lists models with no published rate and the reason; `PRICE_SOURCE` names the LiteLLM commit and date.

## Subagents

Claude Code subagents are found by discovery, with the parent session and the details from the subagent's sidecar file. Codex records the parent inside the file, so it is known after reading.

```js
import { findSessions, readSession } from 'agent-session-trail';

for await (const ref of findSessions({ agents: ['claude-code', 'codex'] })) {
  const { session } = await readSession(ref);
  const parent = session.parentSessionId ?? ref.parentSessionId;
  if (parent) console.log(ref.agent, ref.id, 'subagent of', parent, session.subagent?.type ?? '');
}
```

`findSessions({ includeSubagents: false })` leaves out the subagent sessions that discovery can recognise from the layout or an index (Claude Code and most other agents). Discovery cannot tell Codex subagents apart without reading them, so they stay in.

## Messages and tool calls

A viewer or memory tool reads `message`, `reasoning`, `tool_call` and `tool_result` events. `injected` marks text the agent wrote into the conversation itself (instructions, environment context, command output) rather than a person. A `tool_result` carries the `callId` of its call and, when the call was seen earlier in the file, its `name`.

```js
import { findSessions, readEvents } from 'agent-session-trail';

for await (const ref of findSessions({ agents: ['claude-code'], includeSubagents: false })) {
  for await (const e of readEvents(ref)) {
    switch (e.kind) {
      case 'message':
        if (!e.injected) console.log(e.role + ': ' + e.text.slice(0, 80));
        break;
      case 'tool_call':
        console.log('tool ' + e.name + ' (' + e.callId + ')');
        break;
      case 'tool_result':
        console.log('result of ' + e.callId + (e.isError ? ' (error)' : '') + ': ' + e.output.length + ' characters');
        break;
      default:
        // session_info, reasoning, usage, compaction, turn, agent_error, meta, unknown,
        // and any kind a later version adds.
        break;
    }
  }
}
```

## A session list

`peekSession` reads the first records of a session (40 by default): enough for the id, working folder, branch, agent version, title when it comes early, first model and start time. `endedAt` is the file's modification time.

```js
import { findSessions, peekSession } from 'agent-session-trail';

for await (const ref of findSessions({ includeSubagents: false })) {
  const s = await peekSession(ref);
  console.log(s.agent, s.id, s.startedAt ?? '', s.cwd ?? '', s.title ?? '', s.models[0] ?? '');
}
```

`readSession(ref)` reads the whole file and returns the same `Session` with complete counts, token totals, every model and agent version, and `recordedCost`. Its token totals are per file, without de-duplication across files.

## Agents that store no token counts

Cursor (current builds), Crush, some Kimi sessions and some Mistral Vibe sessions keep no token counts on disk. Their sessions have `usageRecorded: false`, so a total of zero means unknown rather than free.

```js
import { findSessions, readSession } from 'agent-session-trail';

for await (const ref of findSessions()) {
  const { session } = await readSession(ref);
  const tokens = session.usageRecorded === false ? 'not recorded' : String(session.usage.input + session.usage.output);
  console.log(session.agent, session.id, tokens);
}
```

## Errors and files the library does not understand

Nothing in a session file makes the library throw. Invalid JSON, records that are not objects, lines over the size limit, I/O and SQLite errors and adapter faults each become an `unknown` event with a `reason` and, where it exists, the raw record. Records the library recognises but does not normalise become `meta` events with the record in `raw`. A parser that used to skip bad lines can count them instead:

```js
import { findSessions, readEvents } from 'agent-session-trail';

const reasons = {};
for await (const ref of findSessions({ agents: ['claude-code', 'codex'] })) {
  for await (const e of readEvents(ref)) {
    if (e.kind === 'unknown') reasons[e.reason] = (reasons[e.reason] ?? 0) + 1;
  }
}
console.log(Object.keys(reasons).length ? reasons : 'no unknown records');
```

A path passed to `readEvents` that does not exist gives one `unknown` event of reason `read_error` as well.

## Format changes

`doctor` reports, per agent and agent version, every record type and field the adapters do not know. A project that depends on the library can run it on a schedule against real history and see a format change before its users report wrong numbers:

```js
import { runDoctor, strictFailure } from 'agent-session-trail';

const report = await runDoctor({ agents: ['claude-code', 'codex'] });
for (const a of report.agents) {
  for (const v of a.versions) console.log(a.agent, v.version, v.records + ' records', v.unknown + ' unknown');
}
const failure = strictFailure(report);
console.log(failure ?? 'clean');
if (failure) process.exitCode = 1;
```

From the command line: `npx agent-session-trail doctor --strict` exits 1 on drift, and `--redact` hides paths so the report can go into a public issue.

## Testing your integration

Every default location resolves under the `home` option and reads the agent's environment variables from `env`. Point both at a folder of your own fixtures so tests never read the developer's history:

```js
import { fileURLToPath } from 'node:url';
import { collectUsage } from 'agent-session-trail';

// A folder beside this file holding .claude/projects and .codex/sessions.
const fixtures = fileURLToPath(new URL('./fixtures', import.meta.url));
const report = await collectUsage({ home: fixtures, env: {}, agents: ['claude-code', 'codex'], workers: 1 });
console.log(report.sessions + ' sessions, ' + report.rows.length + ' rows');
```

Each agent also has its own location option (`claudeDirs`, `codexHome`, `geminiHome`, and others in `FindOptions`). `readEvents`, `readSession` and `peekSession` also accept a file path instead of a `SessionRef`; the agent is detected from the path and the first bytes, or given with `{ agent }`.

## What is not covered

- Live tailing: there is no API that follows a file as an agent writes it. Reread the session, or use `collectUsage` with `cache: true`, which rereads only changed sessions.
- Real-file verification: only Claude Code and Codex have been read against real files. The other fifteen readers follow each agent's published source (Cursor, which is closed source: other open parsers) and are tested on hand-made files. A `doctor --redact` report from a user of one of those agents is the most useful issue to open.
- Prices change over time; the table holds one price per model, so calls made before a price change are priced at the later rate.
