<div align="center">

# 📊 pi-tps

**Tokens-per-second tracker for [pi](https://github.com/earendil-works/pi-coding-agent)**

_Generation speed, TTFT, stall detection, and cost — after every agent turn._

[![pi extension](https://img.shields.io/badge/pi-extension-blueviolet)](https://github.com/earendil-works/pi-coding-agent)
[![license](https://img.shields.io/badge/license-MIT-blue)](./LICENSE)

</div>

## Pi 1.0 compatibility (1.3.15)

Development SDKs are pinned to **1.0.0**; host-provided dependencies remain wildcard peers. Run `bun run test:pi` for offline real-host registrations, prompt/tool loadouts, nested calls, reload and shutdown. Set `PI1_HOST_PACKAGE` to an installed Pi package directory and `PI1_HOST_ENTRY=bundle` to check its bundled runtime.

---

_Originally from [badlogic/pi-mono](https://github.com/badlogic/pi-mono/blob/main/.pi/extensions/tps.ts). Packaged as an installable pi extension._

---

## Quick start

```bash
pi install npm:@monotykamary/pi-tps
```

## What's included

|               |                                                                        |
| ------------- | ---------------------------------------------------------------------- |
| **Extension** | Tracks TPS, TTFT, stall time, token usage, and cost after each turn    |
| **Export**    | `/tps-export` command — dump telemetry as JSONL with session structure |

### Features

- **Accurate TPS**: Uses `performance.now()` sub-millisecond timing; excludes TTFT, tool-execution gaps, and network latency from generation speed
- **Stall detection**: Detects inference pauses (GPU queuing, request queuing) and subtracts them from generation TPS — no inflated rates
- **Burst discrimination**: Distinguishes genuine streaming from buffer-flush dispatch; shows `—` when the rate is structurally unidentifiable
- **Multi-message turns**: Aggregates tokens and timing across tool-call chains within one turn
- **Notification banner**: Shows a transient popup with TPS, TTFT, total time, tokens, and stalls
- **Completion notification**: After the assistant fully settles, the TPS notification includes `done` and the local completion time. Aborted runs do not show it.
- **Persisted notifications**: Restored on session resume and `/tree` navigation (structured + legacy backward compatible)
- **Compaction stats**: Wall time + tokens of the compaction LLM call (which bypasses turn events), tagged with its trigger reason
- **Status line**: Each turn reports TPS, TTFT, total time, tokens, and stalls in the chat, in dim text below the turn
- **Persisted notifications**: turn telemetry _and_ the exchange summary line are recorded in the session file, and re-rendered on resume and `/tree` navigation (legacy entries still read)
- **Completion clock**: The exchange and compaction lines end in their own local `HH:MM` (`finished at 14:23`, `aborted at 14:23`), so a wall time read later still has a reference point. Separate from the per-turn `done` above, which is 1.3.19's; whether one affordance should own the completion time is an open question.
- **Export command**: Dump telemetry as JSONL with automatic tree re-chaining for web inspectors
- **Extensible**: Emits `tps:telemetry` events so other extensions can react to telemetry

## Install

```bash
pi install npm:@monotykamary/pi-tps
```

Or install from GitHub:

```bash
pi install https://github.com/monotykamary/pi-tps
```

The published npm package is intentionally slim: only `extensions/pi-tps/index.ts`, `README.md`, and `LICENSE`. It has **no runtime `dependencies`** and does **not** ship `npm-shrinkwrap.json` / lockfiles, so installs do not pull the multi-hundred-MB developer toolchain into `~/.pi/agent/npm`.

<details>
<summary>Manual install</summary>

```bash
cp -r extensions/pi-tps ~/.pi/agent/extensions/
```

Then `/reload` in pi.

</details>

---

## Output format

```
TPS 42.5 tok/s · TTFT 1.2s · 29.7s · in 567 · out 1.2K · stall 4.3s×1 · $3.60/M
```

| Field   | Description                                                                              |
| ------- | ---------------------------------------------------------------------------------------- |
| `TPS`   | Tokens per second (generation speed, excludes TTFT & stalls)                             |
| `TTFT`  | Time to first token (seconds, 1 decimal)                                                 |
| `s`     | Total wall-clock time from request to completion                                         |
| `in`    | Input tokens (human-readable: K/M/B)                                                     |
| `out`   | Output tokens (human-readable: K/M/B)                                                    |
| `stall` | Accumulated stall time × stall count (shown only when stalls exist)                      |
| `$/M`   | Blended $/million-tokens rate for this turn (shown only when a cost source is available) |

When TPS can't be determined (burst delivery, too few chunks), the field shows `—`:

```
TPS — · TTFT 0.8s · 1.3s · in 291 · out 46 · $2.59/M
```

### Exchange and compaction lines

Besides the per-turn line, pi-tps emits two summary lines:

```
exchange: 2 turns · 7.1s · in 9K · out 68 · TPS 53.4 tok/s · finished at 14:23
exchange: 9 turns · 12m 6s · in 210K · out 11K · +compact in 88K out 2.4K · stall 3.2s×4 · TPS 47.1 tok/s · finished at 14:41
compacted: 14.2s · in 51.3K · out 2.1K · threshold · at 14:41
```

- `exchange` — shown once per exchange (a full agent run that ends with the agent waiting for user input). Wall time spans the whole run, including tool execution between turns; `in`/`out` are summed across turns; `TPS` averages the reliable (primary-branch) turns as tokens ÷ active-stream-window and is shown only when those turns carry at least half of the exchange's output tokens (otherwise `TPS —`). Single-turn exchanges get the line too: the aggregate and the last per-turn readout share one status slot (`ui.notify` → `showStatus` replaces the current status line in place), so nothing is duplicated — and it is the only place a short or aborted run's `finished at` / `aborted at` can appear.
- `compacted` — compaction is a direct LLM call outside the agent loop, so no per-turn line ever appears for it. This line reports the compaction's wall time and the summarization call's token usage (when reported), followed by the trigger reason (`manual`, `threshold`, or `overflow`). It lands just below pi's own "Compacted from N tokens" notice — deliberately, see the note below.
- `+compact` — token cost of the compaction passes that ran **inside** that exchange, kept out of `in`/`out`. A summarisation pass re-reads the transcript, so its input can exceed the whole exchange's own output; blending the two would hide the conversation behind bookkeeping. A pass with no reported usage adds no segment rather than a misleading zero. Its time is not shown because `7.1s`/`12m 6s` already contains it (a mid-run pass happens between turns of the run) — unlike its tokens, which no other field counted.
- **Completion clock** (`finished at 14:23`, `aborted at 14:23`, or `at 14:23` on the compaction line) — minute resolution, because the field exists to answer "did this finish just now, or has it been idle for hours?". A wall-clock duration goes stale the moment you look away: `20m 44s` says how long a run took, not when it ended. The verb follows the state, so an interrupted run never reads as a clean finish.

### Clock format: your locale, or an override

The clock follows the runtime locale, so 12-hour locales get `2:23 PM` and 24-hour locales get `14:23`. The 12/24 choice, the leading zero, and the position and wording of the day-period marker all come from the locale (`2:23 PM` in en-US, `2:23 pm` in en-GB, `午後2:23` in ja-JP). One thing does not: the separator, which is always `:`. CLDR writes Finnish time with a dot (`14.23`) because that is written Finnish — the language authority prescribes it ([Kielitoimiston ohjepankki](https://kielitoimistonohjepankki.fi/ohje/ajanilmaukset-kellonajat-merkinta-ja-taivutus/): "tunnit ja minuutit erotetaan yleensä toisistaan pisteellä"), and [Kielikello](https://kielikello.fi/ajan-ilmaiseminen/) attributes the colon to the international standard SFS-EN 28601 while noting it is not generally followed in Finnish prose. CLDR 49 keeps the dot for `fi` and `da`, colon for `sv` and `nb`.

The override is not a verdict on that, it is local to this line: the durations and the TPS figure already use `.` as a decimal separator (`stall 0.1s×16`, `TPS 54.9 tok/s`), so a dotted clock in the same sentence reads as a number. Finnish guidance is split even for screens — [duet.ds](https://www.duetds.com/data-formats/) tells designers to use the dot in Finnish UI — so if you want the locale's own punctuation, that is a defensible preference and there is currently no knob for it; `PI_TPS_CLOCK` changes the hour cycle only.

Force a format with `PI_TPS_CLOCK=12` or `PI_TPS_CLOCK=24`; any other value (including unset) follows the locale.

**The Linux gotcha, since it surprises people.** `Intl`'s locale comes from `LC_ALL`, then `LANG` — **not** `LC_TIME`, the variable coreutils' `date` consults, and not `LC_CTYPE` either (verified on Node 24). So on a box with `LANG=en_US.UTF-8` and per-category overrides like `LC_NUMERIC=fi_FI.UTF-8`, `Intl` reports en-US and the clock comes out 12-hour — even though `date +%X` in the same shell follows `LC_TIME`, and the desktop panel follows its own setting again (`org.gnome.desktop.interface clock-format` on GNOME, keyed differently on other desktops), which is what you actually look at all day. Nothing in the locale family moves the clock format on its own: `LC_ALL`/`LANG` move everything.

And "then just set `LANG`" is not the free option it looks like. `LANG` is what programs use to choose the language of _their own messages_, and non-English translations of open-source software are usually partial, so a fully-translated UI is not on offer for most locales — plenty of people keep `LANG=en_US` deliberately, for error messages they can read and paste. That is exactly the case the override is for: the clock format and the message language are two preferences, and `LANG` is the only variable that reaches the first, so it cannot be used for it.

### Why the compaction line is drawn one task late

`ctx.ui.notify(msg, 'info')` is not a toast — pi appends it as a status line to
the TUI's chat container. And pi emits the extension event `session_compact`
_before_ its own internal `compaction_end`, whose handler clears that container
and re-renders the session (adding its "Compacted from N tokens" line). So a
notification issued synchronously from a `session_compact` handler is drawn and
then erased inside the same task — the extension fires, the numbers are real,
and nothing ever reaches the screen. pi-tps defers the notification one
macrotask, which lands after the rebuild. Pinned end-to-end by
`scripts/test-tui-compaction.mjs` (real `InteractiveMode`, headless terminal),
because a unit test that calls the handler directly cannot see the rebuild that
ate the line.

### $/M-tokens rate

The trailing `$/M` segment is a blended per-turn rate: `effectiveCost / (totalTokens / 1_000_000)`, shown to two decimals. Only one cost source contributes per turn (no double-counting):

- When [pi-neuralwatt-provider](https://github.com/monotykamary/pi-neuralwatt-provider) reports the **energy-billed cost** for the turn (what you're actually invoiced), that wins outright.
- Otherwise the **list-price compute cost** from `message.usage.cost.total` (derived from the model's pricing table via pi-ai) is used.
- When neither is available (no pricing, zero tokens), the segment is omitted.

The cross-extension handoff is event-based: pi-neuralwatt-provider emits `neuralwatt:turn-energy` with `{ costUsd, energyJoules, turnIndex }` in its own `turn_end`; pi-tps subscribes at load and stashes `costUsd` keyed by `turnIndex`. pi dispatches `turn_end` handlers sequentially, so if the neuralwatt provider was registered before pi-tps the value is already cached when pi-tps's `turn_end` runs; if not, pi-tps falls back to the list-price rate for that one turn (the neuralwatt widget still shows billing separately). No latency is added — pi-tps reads the cache synchronously, never awaits.

Human-readable scaling (for token counts):

- `< 1K`: raw integer (`567`)
- `≥ 1K`: one decimal, drops `.0` (`1.2K`, `2K`, `15.3K`)
- `≥ 1M`: same pattern (`1.5M`)
- `≥ 1B`: same pattern (`1.2B`)

Duration formatting:

- `< 60s`: one decimal (`2.3s`, `45.0s`)
- `≥ 60s`: up to two units with no decimals (`1m 30s`, `2h 15m`, `3d 12h`, `1w 3d`, `1mo 0d`, `1y 0d`)

---

## How it works

The extension hooks into pi's lifecycle events. The critical detail: `message_start` fires at stream creation (before any tokens), so **TTFT is measured at the first `message_update`**, which carries the first real token content.

### Event sequence

```
turn_start         →  request sent to LLM, timer starts
message_start      →  stream created, stall-tracking reset for this message
message_update (1) →  first token arrives → TTFT captured
message_update (N) →  streaming tokens arrive → inter-update span & stall detection
message_end        →  message complete, generation time accumulated
turn_end           →  telemetry computed and displayed
```

### Timing breakdown

| Phase           | Measured by                                                                                  |
| --------------- | -------------------------------------------------------------------------------------------- |
| **TTFT**        | `turn_start` → first `message_update`                                                        |
| **Generation**  | per-message wall clock (`message_start` → `message_end`), summed across messages in the turn |
| **Stream span** | first `message_update` (post-TTFT) → last `message_update` — the pure streaming window       |
| **Total**       | `turn_start` → last `message_end` in the turn                                                |

This approach excludes:

- **Network latency** (included in TTFT)
- **Tool-execution gaps** between messages (stall clock resets on each `message_start`)
- **Server queue time** (included in TTFT)

### Stall detection

Every `message_update` (after TTFT) measures the gap since the last update. Gaps ≥ 500ms are classified as inference stalls:

- The full gap is accumulated as `stallMs`
- Consecutive stalled updates count as one stall event
- Stalls are subtracted from the streaming window when computing generation TPS
- The stall clock resets at each `message_start`, so tool-execution gaps between messages are never counted as stalls

When a stall occurs **before** the first stream update (common in request-queuing scenarios), the TPS algorithm detects the artifact and falls back to a conservative estimate rather than producing an inflated rate.

### TPS algorithm (three-branch gate)

The extension uses a defense-in-depth strategy to produce reliable TPS:

1. **Primary** — Requires ≥5 streaming updates with ≥1ms average inter-chunk gap and stall time < active generation time. Subtracts stalls from the streaming window for pure generation speed.

2. **Fallback** — When primary conditions fail but ≥2 updates exist and total generation time ≥50ms. Uses the full generation window (includes TTFT, so it underestimates — safe by design). Applies partial stall reduction when stalls dominate.

3. **Null** — Returns `null` (displayed as `—`) when the timing is structurally unidentifiable: burst delivery (all tokens arrive in the same tick), too few chunks, or generation time too short for a reliable rate.

---

## Loading a change you just made

Pi runs this package from a **snapshot checkout**, not from a working tree. When it is installed the
way this fork's owner has it configured — a `packages` entry of
`git:github.com/Technologicat/pi-tps@feat/exchange-stats` in `~/.pi/agent/settings.json` — the code pi
loads lives under `~/.pi/agent/git/github.com/Technologicat/pi-tps`, and it only moves when the package
is reconciled. A branch ref is not pinned, so:

```sh
git push origin HEAD              # the snapshot pulls from the remote, not from here
pi update --extensions            # "Updated 1 package: … 1325bf3 -> 6b87cc3"
# then restart pi: extensions are read at process startup
```

Forgetting the middle step looks exactly like a broken fix: the extension keeps rendering whatever the
snapshot had, and no amount of restarting changes it. During active development, install from the
working path instead — `pi install ~/Documents/lmstudio_mcp/pi-tps` — and a restart picks up uncommitted
edits, with the push and reconcile saved for when the change is settled. A pinned source (tag, commit,
or versioned npm spec) never moves on `update`; that is the point of pinning, but it is the wrong shape
for a fork you are iterating on.

## Rehydration

When you resume a session (or navigate branches with `/tree`), pi-tps restores the most recent TPS
notification: the **exchange summary line** if the last thing that finished was an exchange, otherwise
the last turn's line.

Both are re-rendered from the session file rather than replayed from memory, because that is the only
durable place a line can live. `ui.notify` draws into the TUI chat container, and pi **rebuilds that
container from session entries** — so a notification with no entry of its own cannot outlive a rebuild,
which is how the exchange line and its `finished at` used to disappear on restart. A settled exchange
now appends a `tps-exchange` record holding the aggregate the line was drawn from (turn count, token
totals, active streaming window, stalls, wall time, `aborted`, the compaction fold, and the settle clock
as `finishedAtMs`), and resume recomposes it through the same pure renderer — so the restored line is
identical to the one you saw. The epoch time is stored rather than a formatted string, so a resumed
session renders it in _its_ own clock format. Sessions written before the record existed fall back to
the last turn's telemetry.
Supports both the current structured `TurnTelemetry` format and legacy `{ message, timestamp }` entries for backward compatibility with session files created by earlier versions.

### What this adds to the session file

Restoring the line requires one new entry type: **`customType: 'tps-exchange'`**, appended once when an
exchange settles. The change is **additive** — no existing entry changes shape, sessions written before it
resume from the last turn's telemetry, and a `custom` entry is inert elsewhere: pi's session manager
documents that _"plain custom entries are display/state entries and do not participate in context,"_ so the
record costs no prompt tokens and is simply not read by anything that doesn't know the name.

Fields are the scalars `composeExchangeFromAggregate` renders from: `turnCount`, `wallMs`, `input`, `output`,
`stallMs`, `stallCount`, `measurableOut`, `activeStreamMs`, `aborted`, `finishedAtMs`, `compaction`.

**Why store an aggregate when the per-turn telemetry is already in the file?** The rule is to persist what
re-reading cannot recover, and three things qualify:

- **The settle clock.** `finishedAtMs` is when the run _stopped_. A turn entry knows when that turn answered;
  nothing in the file records the moment the exchange settled. It is stored as an epoch rather than a
  formatted string because the clock format is a per-process setting, not a property of the past.
- **Runs that wrote no turn entry.** A first turn interrupted before `turn_end` leaves no telemetry to sum.
  For that case the aggregate is not a cache of something derivable — it is the only record the run happened,
  and the only place its duration lives.
- **One definition of the fold.** Storing the _turns array_ would state each turn twice, and the two copies
  would part company the first time the fold changed. So the aggregate holds the fold, the turn entries hold
  the turns, and `composeExchangeFromAggregate` is the single renderer for both the live line and resume.

---

## Export command

Dump telemetry as JSONL for inspection or analysis:

```bash
/tps-export             # current branch, all custom entries
/tps-export --full      # all branches in the session
/tps-export tps         # current branch, filter by customType "tps"
/tps-export tps --full  # all branches, filter by customType "tps"
```

Each exported file is written to `~/.cache/pi-telemetry/pi-telemetry-{scope}-{sessionId}-{timestamp}.jsonl`.

The exporter includes **structural entries** (model_change, branch_summary) alongside telemetry entries so the exported tree is fully resolvable — the web inspector can show model switches and branch points. Parent IDs are automatically re-chained to point to the nearest ancestor that's included in the export, producing a self-contained tree.

---

## Telemetry event

After each turn, pi-tps emits a `tps:telemetry` event on pi's shared event bus. Other extensions can listen to build custom widgets, dashboards, or cost trackers.

```typescript
pi.events.on('tps:telemetry', (data) => {
  // data matches the TurnTelemetry structure below
  console.log(data.tps, data.tokens, data.timing);
});
```

The event payload:

| Field                 | Type             | Description                                                                                                                                                           |
| --------------------- | ---------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `tps`                 | `number \| null` | Tokens per second, or null when unidentifiable                                                                                                                        |
| `model.provider`      | `string`         | Provider name (e.g. `openai`)                                                                                                                                         |
| `model.modelId`       | `string`         | Model identifier (e.g. `gpt-4`)                                                                                                                                       |
| `tokens.input`        | `number`         | Input tokens (summed across all assistant messages)                                                                                                                   |
| `tokens.output`       | `number`         | Output tokens generated by the LLM                                                                                                                                    |
| `tokens.cacheRead`    | `number`         | Cache-read tokens (provider-dependent)                                                                                                                                |
| `tokens.cacheWrite`   | `number`         | Cache-write tokens (provider-dependent)                                                                                                                               |
| `tokens.total`        | `number`         | Total tokens (input + output + cache)                                                                                                                                 |
| `timing.ttftMs`       | `number \| null` | Time to first token in milliseconds                                                                                                                                   |
| `timing.totalMs`      | `number`         | Total wall-clock time from request to completion                                                                                                                      |
| `timing.generationMs` | `number`         | Streaming wall clock (message_start → message_end)                                                                                                                    |
| `timing.streamMs`     | `number \| null` | Inter-update span: first → last streaming update                                                                                                                      |
| `timing.stallMs`      | `number`         | Accumulated inference stall time in ms                                                                                                                                |
| `timing.stallCount`   | `number`         | Number of discrete stall events                                                                                                                                       |
| `timing.messageCount` | `number`         | Assistant messages in this turn                                                                                                                                       |
| `cost.input`          | `number \| null` | Input token cost                                                                                                                                                      |
| `cost.output`         | `number \| null` | Output token cost                                                                                                                                                     |
| `cost.cacheRead`      | `number \| null` | Cache-read token cost                                                                                                                                                 |
| `cost.cacheWrite`     | `number \| null` | Cache-write token cost                                                                                                                                                |
| `cost.total`          | `number \| null` | Total cost for this turn                                                                                                                                              |
| `timestamp`           | `number`         | Unix timestamp (ms) when telemetry was computed                                                                                                                       |
| `rateUsdPerMTokens`   | `number \| null` | Blended $/M-tokens rate for this turn (Neuralwatt billed cost when available, else list-price compute cost). `null` when no cost source is usable or tokens are zero. |

When `cost` is unavailable (provider doesn't report it), the entire `cost` object is `null`.

---

## Testing

Dev tooling (vitest, typescript, hooks) stays in the git repo only — use `pnpm` for local development.

```bash
# Install dev dependencies (repo checkout only)
bun install

# Run tests
bun run test

# Run tests with coverage
bun run test:coverage

# Type check
bun run typecheck

# Verify published tarball contents (should be ~3 runtime files)
bun run pack:check
```

---

## License

MIT
