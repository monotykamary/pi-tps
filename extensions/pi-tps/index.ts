/**
 * pi-tps — Tokens-per-second tracker for pi
 *
 * Captures structured telemetry at every LLM turn (per-API-call).
 * Tracks real-time TPS via token-by-token updates, detects inference
 * stalls (GPU queuing / request queuing pauses), and persists telemetry
 * as custom entries in the session JSONL for provider debugging.
 *
 * Originally from: https://github.com/badlogic/pi-mono/blob/main/.pi/extensions/tps.ts
 */

import { execSync } from 'child_process';
import { writeFileSync, mkdirSync } from 'fs';
import { homedir } from 'os';
import { join } from 'path';

import type { AssistantMessage } from '@earendil-works/pi-ai';
import type {
  ExtensionAPI,
  ExtensionCommandContext,
  ExtensionContext,
} from '@earendil-works/pi-coding-agent';

// ─── Event types (not exported from pi's public API) ────────────────────────
// These mirror the internal types in @earendil-works/pi-coding-agent's
// dist/core/extensions/types.d.ts. When pi starts exporting them, replace
// these local definitions with imports.

interface TurnStartEvent {
  type: 'turn_start';
  turnIndex: number;
  timestamp: number;
}

interface TurnEndEvent {
  type: 'turn_end';
  turnIndex: number;
  message: unknown;
  toolResults: unknown[];
}

interface MessageStartEvent {
  type: 'message_start';
  message: unknown;
}

interface MessageUpdateEvent {
  type: 'message_update';
  message: unknown;
}

interface MessageEndEvent {
  type: 'message_end';
  message: unknown;
}

interface SessionTreeEvent {
  type: 'session_tree';
  newLeafId: string | null;
  oldLeafId: string | null;
}

interface ToolExecutionStartEvent {
  type: 'tool_execution_start';
  toolCallId: string;
  toolName: string;
  args: unknown;
}

interface AgentSettledEvent {
  type: 'agent_settled';
  aborted: boolean;
}

interface SessionCompactEvent {
  type: 'session_compact';
  compactionEntry: { usage?: { input?: number; output?: number } };
  reason: 'manual' | 'threshold' | 'overflow';
}

interface SessionCompactFailedEvent {
  type: 'session_compact_failed';
  reason: 'manual' | 'threshold' | 'overflow';
  errorMessage?: string;
  aborted: boolean;
  willRetry: boolean;
  fromExtension: boolean;
}

// ─── Constants ──────────────────────────────────────────────────────────────

/** Minimum gap between token updates to count as a stall (ms) */
const STALL_THRESHOLD_MS = 500;

/** Event name emitted by pi-neuralwatt-provider per turn with energy-billed cost data. */
const NEURALWATT_ENERGY_EVENT = 'neuralwatt:turn-energy';

/**
 * Minimum fraction of exchange output tokens that must come from reliably
 * measurable (primary-branch) turns before the aggregate TPS is shown.
 * Below this, the "average" would describe only a minority of the
 * exchange's output and is reported as "TPS —".
 */
const EXCHANGE_TPS_MIN_COVERAGE = 0.5;

// ─── Data types ─────────────────────────────────────────────────────────────

/** Structured telemetry persisted per turn in the session JSONL */
export interface TurnTelemetry {
  model: { provider: string; modelId: string };
  tokens: { input: number; output: number; cacheRead: number; cacheWrite: number; total: number };
  timing: {
    ttftMs: number | null; // time to first token
    totalMs: number; // wall clock: turn_start → turn_end
    generationMs: number; // wall clock streaming time (message_start → message_end per message)
    streamMs: number | null; // inter-update span: first streaming update → last streaming update
    stallMs: number; // accumulated gaps > STALL_THRESHOLD_MS
    stallCount: number; // how many discrete stall events
    messageCount: number; // assistant messages in this turn
  };
  tps: number | null; // output / (streamMs / 1000), null when burst/degenerate
  isPrimaryBranch: boolean; // TPS came from primary-branch (reliable) measurement
  cost: {
    input: number;
    output: number;
    cacheRead: number;
    cacheWrite: number;
    total: number;
  } | null;
  /**
   * Blended $/M-tokens rate shown in the notification banner: the per-turn
   * cost divided by (totalTokens / 1_000_000). Cost source is the Neuralwatt
   * billed cost when available (energy-based), otherwise the list-price
   * compute cost from `cost.total`. null when neither is usable or tokens
   * are zero. Purely derived — recomputed in composeDisplayString, not a
   * duplicate of the cost block.
   */
  rateUsdPerMTokens: number | null;
  timestamp: number;
}

/** In-memory state accumulated during one LLM turn */
interface TurnTiming {
  turnIndex: number;
  turnStartMs: number;
  lastUpdateMs: number;
  firstTokenMs: number | null;
  currentMessageStartMs: number | null;
  assistantMessages: AssistantMessage[];
  totalGenerationMs: number;
  // Inter-update TPS tracking: measures the streaming span between
  // the first and last non-TTFT message_update events.
  updateCount: number; // number of message_update events after the first (TTFT) one
  firstStreamUpdateMs: number | null; // timestamp of first non-TTFT update
  lastStreamUpdateMs: number; // timestamp of most recent non-TTFT update
  stallMs: number;
  stallCount: number;
  inStall: boolean;
  messageCount: number;
  isToolCall: boolean; // tool_execution_start fired during this turn
  isPrimaryBranch: boolean; // TPS came from primary-branch (reliable) measurement
  turnStartTimestamp: number; // wall-clock ms at turn_start, for correlating session energy entries
}

/**
 * Token totals of the compaction passes that ran *during* an exchange, folded
 * into its summary line. Counted separately from turn telemetry on purpose:
 * compaction is a direct LLM call whose tokens are not attributable to any
 * turn, and its output is a summary rather than an answer.
 */
export interface CompactionFold {
  count: number;
  input: number;
  output: number;
}

/** Per-exchange (agent run) accumulator for the settled-run summary line */
export interface ExchangeAccumulator {
  runStartMs: number; // performance.now() at the run's first turn_start
  turns: TurnTelemetry[];
  compaction: CompactionFold;
}

// ─── Clock format ─────────────────────────────────────────────────────────

/**
 * How to render a wall-clock time. `hour12 === undefined` means "ask the
 * locale", which is what most users want.
 *
 * The locale that `Intl` asks is the one V8 picked at process start from
 * `LC_ALL` → `LANG`. Worth knowing because it is *not* the whole POSIX locale
 * family: `LC_TIME` — the variable coreutils' `date` consults — is ignored by
 * V8, as is `LC_CTYPE` (both verified on Node 24). So a desktop configured
 * with `LANG=en_US.UTF-8` and per-category `LC_*` overrides gets the en-US
 * 12-hour clock from `Intl`, whatever `date +%X` prints, and whatever the
 * desktop panel shows.
 */
export interface ClockFormat {
  locale?: string;
  hour12?: boolean;
}

/**
 * Env override for the clock format, read once per activation: `12` or `24`.
 * Deliberately an environment variable rather than a setting: the value is
 * personal rather than per-project, it must not need a schema key in pi's
 * settings, and a flag would have to be retyped on every launch. Anything else
 * (including unset) follows the locale, so the default stays zero-config.
 */
const CLOCK_FORMAT_ENV = 'PI_TPS_CLOCK';

/** @internal Exported for testing only. */
export function resolveClockFormat(raw: string | undefined): ClockFormat {
  const value = (raw ?? '').trim().toLowerCase();
  if (value === '12' || value === '12h' || value === 'am/pm') return { hour12: true };
  if (value === '24' || value === '24h') return { hour12: false };
  return {};
}

// ─── Helpers ────────────────────────────────────────────────────────────────

/**
 * Compute the blended $/M-tokens rate: costUsd / (totalTokens / 1_000_000).
 * The single calculation backing the banner's $/M-tokens field. Returns null
 * when the inputs can't produce a meaningful rate (zero/negative tokens,
 * non-finite or negative cost).
 */
function computeRateUsdPerM(costUsd: number | null, totalTokens: number): number | null {
  if (costUsd === null || !Number.isFinite(costUsd) || costUsd < 0) return null;
  if (!Number.isFinite(totalTokens) || totalTokens <= 0) return null;
  const rate = costUsd / (totalTokens / 1_000_000);
  if (!Number.isFinite(rate) || rate < 0) return null;
  return Math.round(rate * 100) / 100;
}

/**
 * Fallback: find a Neuralwatt energy entry that was persisted in this session
 * during the current turn. This covers the case where pi-neuralwatt-provider
 * loads before pi-tps, so the energy entry exists before our turn_end runs,
 * but the live event cache missed (e.g. malformed payload, event ordering, or
 * a race).
 *
 * Scans backward from the most recent entry and requires the entry timestamp
 * to be >= turnStartTimestamp so a previous turn's energy data is not reused.
 */
function findEnergyCostFromSession(
  ctx: ExtensionContext,
  turnStartTimestamp: number
): number | null {
  if (!ctx.sessionManager?.getEntries) return null;

  const entries = ctx.sessionManager.getEntries();
  for (let i = entries.length - 1; i >= 0; i--) {
    const e = entries[i];
    if (e.type !== 'custom' || e.customType !== 'neuralwatt-energy') continue;

    const entryTimestamp = typeof e.timestamp === 'number' ? e.timestamp : 0;
    if (entryTimestamp < turnStartTimestamp) return null;

    const data = e.data as Record<string, unknown> | null | undefined;
    if (!data) continue;

    const costUsd = typeof data.cost_usd === 'number' ? data.cost_usd : null;
    if (costUsd !== null && Number.isFinite(costUsd) && costUsd >= 0) return costUsd;
  }

  return null;
}

function isAssistantMessage(message: unknown): message is AssistantMessage {
  if (!message || typeof message !== 'object') return false;
  const msg = message as Record<string, unknown>;
  if (msg.role !== 'assistant') return false;
  // Guard: ensure usage exists with required numeric fields before downstream access.
  if (typeof msg.usage !== 'object' || msg.usage === null) return false;
  const usage = msg.usage as Record<string, unknown>;
  if (typeof usage.input !== 'number' || typeof usage.output !== 'number') return false;
  return true;
}

/**
 * Format a number with human-readable scaling (K, M, B).
 * - Values < 1000: raw integer (e.g. 567 → "567")
 * - Values ≥ 1000: scaled with one decimal, dropping ".0" (e.g. 1234 → "1.2K", 2000 → "2K")
 * - Handles up to billions (e.g. 1_234_567_890 → "1.2B")
 */
function formatNumber(num: number): string {
  if (num < 1_000) return String(num);

  let value: number;
  let suffix: string;

  if (num >= 1_000_000_000) {
    value = num / 1_000_000_000;
    suffix = 'B';
  } else if (num >= 1_000_000) {
    value = num / 1_000_000;
    suffix = 'M';
  } else {
    value = num / 1_000;
    suffix = 'K';
  }

  // Drop trailing ".0" for clean display
  const formatted = value.toFixed(1);
  return formatted.endsWith('.0') ? `${value.toFixed(0)}${suffix}` : `${formatted}${suffix}`;
}

/**
 * Format duration in seconds to human-readable string.
 * Sub-minute values show 1 decimal (e.g. "2.3s" for TTFT precision).
 * Rules: no decimals, up to 2 units, includes years.
 * @internal Exported for testing only.
 */
export function formatDuration(totalSeconds: number): string {
  if (totalSeconds < 60) {
    return `${totalSeconds.toFixed(1)}s`;
  }

  const seconds = Math.round(totalSeconds);
  const units = [
    { label: 'y', seconds: 365 * 24 * 60 * 60 }, // 365 days
    { label: 'mo', seconds: 30 * 24 * 60 * 60 }, // 30 days
    { label: 'w', seconds: 7 * 24 * 60 * 60 },
    { label: 'd', seconds: 24 * 60 * 60 },
    { label: 'h', seconds: 60 * 60 },
    { label: 'm', seconds: 60 },
    { label: 's', seconds: 1 },
  ];

  const parts: { value: number; label: string }[] = [];
  let remaining = seconds;

  // First pass: extract all units with non-zero values
  for (let i = 0; i < units.length; i++) {
    const unit = units[i];
    if (remaining >= unit.seconds) {
      const value = Math.floor(remaining / unit.seconds);
      parts.push({ value, label: unit.label });
      remaining %= unit.seconds;
    }
  }

  // If we only found one unit, add the next smaller unit as zero
  // Skip 'w' (weeks) when the primary unit is 'mo' (months) for better readability
  if (parts.length === 1) {
    const firstUnitIndex = units.findIndex((u) => u.label === parts[0].label);
    if (firstUnitIndex < units.length - 1) {
      let nextIndex = firstUnitIndex + 1;
      // Skip weeks when showing months, skip months+weeks when showing years —
      // go directly to days for a cleaner display
      if (parts[0].label === 'mo' && units[nextIndex].label === 'w') {
        nextIndex++;
      } else if (parts[0].label === 'y' && units[nextIndex].label === 'mo') {
        nextIndex += 2; // skip mo and w, land on d
      }
      if (nextIndex < units.length) {
        parts.push({ value: 0, label: units[nextIndex].label });
      }
    }
  }

  // Return up to 2 most significant units
  const top2 = parts.slice(0, 2);
  return top2.map((p) => `${p.value}${p.label}`).join(' ');
}

/**
 * Format an epoch-ms timestamp as a local wall-clock time in the user's
 * convention: `14:23` for a 24-hour locale, `2:23 PM` for a 12-hour one.
 *
 * The point of this field is a *reference point for elapsed time*: a settled
 * exchange line reads "20m 44s" long after the run ended, and without a
 * completion clock the reader cannot tell whether the session finished a
 * minute ago or has been sitting idle for hours. Minute granularity is the
 * right resolution — the question is "idle for hours?", not sub-minute timing.
 *
 * Built from `formatToParts` rather than `format()` so the *separator* is ours
 * while the *hour cycle* is the locale's. Locale fidelity has to stop
 * somewhere. CLDR renders Finnish time with a dot (`14.23`), and it is right
 * to: that is written Finnish. The language authority prescribes it
 * (Kielitoimiston ohjepankki: "tunnit ja minuutit erotetaan yleensä toisistaan
 * pisteellä"), and Kielikello attributes the colon to the international
 * standard SFS-EN 28601 while noting it is not generally followed in Finnish
 * prose. CLDR 49 keeps the dot for `fi` and `da`, colon for `sv` and `nb`.
 *
 * The colon stays anyway, for a reason internal to this line rather than
 * national style: `formatDuration` and the TPS figure already use `.` as a
 * decimal separator (`stall 0.1s×16`, `TPS 54.9 tok/s`), so a dotted clock in
 * the same sentence reads as a number — an argument that holds in every locale,
 * which is why it is the one we act on. What does stay with the locale is the
 * 12/24 choice, the leading zero, and the position and wording of the
 * day-period marker (CJK keeps its front position, `午後2:23`). ICU pads the marker
 * with a narrow no-break space (U+202F) in some versions, which reads as a
 * stray character when the line is copied — normalized to a plain space.
 * @internal Exported for testing only.
 */
export function formatClockTime(ms: number, clock: ClockFormat = {}): string {
  const options: Intl.DateTimeFormatOptions = { hour: 'numeric', minute: '2-digit' };
  if (clock.hour12 !== undefined) options.hour12 = clock.hour12;
  const parts = new Intl.DateTimeFormat(clock.locale, options).formatToParts(new Date(ms));

  let out = '';
  for (const part of parts) {
    if (part.type === 'hour') {
      out += part.value;
    } else if (part.type === 'minute') {
      out += `:${part.value}`; // replaces the locale separator: 14.23 → 14:23
    } else if (part.type === 'dayPeriod') {
      const marker = part.value.replace(/[\u00a0\u202f]/g, ' ').trim();
      if (marker) out += `${out ? ' ' : ''}${marker}`;
    }
    // 'literal' and 'timeZoneName' are dropped: the separator is replaced
    // above and a status line has no business naming a timezone.
  }
  return out;
}

/**
 * Compose the human-readable display string from structured telemetry.
 */
function composeDisplayString(t: TurnTelemetry): string {
  const parts: string[] = [];
  parts.push(t.tps !== null ? `TPS ${t.tps.toFixed(1)} tok/s` : 'TPS —');
  if (t.timing.ttftMs !== null) {
    parts.push(`TTFT ${formatDuration(t.timing.ttftMs / 1000)}`);
  }
  parts.push(formatDuration(t.timing.totalMs / 1000));
  parts.push(`in ${formatNumber(t.tokens.input)}`);
  parts.push(`out ${formatNumber(t.tokens.output)}`);
  if (t.timing.stallMs > 0) {
    const stallStr = formatDuration(t.timing.stallMs / 1000);
    parts.push(`stall ${stallStr}×${t.timing.stallCount}`);
  }
  if (t.rateUsdPerMTokens != null) {
    parts.push(`$${t.rateUsdPerMTokens.toFixed(2)}/M`);
  }
  return parts.join(' · ');
}

/**
 * Compose the per-exchange (agent run) summary line: totals since the run's
 * first turn, shown once when the agent settles and waits for user input.
 * Returns null only for a run with no turns: a single-turn run still gets the line, because the
 * aggregate and the last per-turn readout share one status slot rather than sitting side by side.
 *
 * Average TPS: Σ out / Σ active-stream-window over turns with a reliable
 * primary-branch measurement. Unmeasurable turns contribute neither tokens
 * nor time — the only unbiased pairing (their tokens lack a trustworthy
 * window, and fallback windows mix measurement bases). The measurable
 * subset must still carry ≥ EXCHANGE_TPS_MIN_COVERAGE of the exchange's
 * output tokens, or the "average" would describe only a minority of the
 * output and is reported as "TPS —".
 *
 * `finishedAtMs` is the epoch time the run stopped (the settle moment). It is
 * an argument rather than `Date.now()` inside, so the pure function stays
 * deterministic and testable. The trailing field says *when*, since the wall
 * duration alone goes stale the moment the user looks away: `finished at
 * 14:23` / `aborted at 14:23` — the verb follows the state, so an aborted run
 * never reads as having finished cleanly. `clock` is the caller's clock format;
 * `compaction` carries any compaction passes that ran inside the run.
 */
/**
 * What one finished exchange reports, as persisted (`customType: 'tps-exchange'`).
 *
 * The fold of its turns plus the run's own wall time and settle clock: exactly what
 * `composeExchangeFromAggregate` needs, and nothing more. This record exists because the summary
 * line was the one thing in this extension a restart erased. `ui.notify` writes into a chat
 * container the host **rebuilds from session entries**, so a line that is not an entry cannot
 * outlive a rebuild — which is why the aggregate is appended at settle and recomposed on resume.
 *
 * Scalars are stored rather than the composed string, so a resumed session renders the time in
 * *its* clock format (`clock` is a per-process setting, not a property of the past); and rather
 * than the turns array, because every turn already has an entry of its own — folding them in here
 * would put one fact in two places, and the two would part company the first time the fold changed.
 */
export interface ExchangeTelemetry {
  turnCount: number;
  wallMs: number;
  input: number;
  output: number;
  stallMs: number;
  stallCount: number;
  measurableOut: number;
  activeStreamMs: number;
  aborted: boolean;
  finishedAtMs: number;
  compaction: CompactionFold;
}

/**
 * Fold a run's turns into the aggregate its summary line is drawn from. Pure, and split from the
 * rendering so the same fold can be persisted at settle and re-read on resume without either side
 * recomputing the other's work.
 */
export function foldExchange(
  turns: TurnTelemetry[],
  opts: { wallMs: number; aborted: boolean; finishedAtMs: number; compaction?: CompactionFold }
): ExchangeTelemetry {
  let input = 0;
  let output = 0;
  let stallMs = 0;
  let stallCount = 0;
  let measurableOut = 0;
  let activeStreamMs = 0;

  for (const t of turns) {
    input += t.tokens.input;
    output += t.tokens.output;
    stallMs += t.timing.stallMs;
    stallCount += t.timing.stallCount;
    if (t.isPrimaryBranch && t.timing.streamMs !== null) {
      measurableOut += t.tokens.output;
      // Active generation window: streaming span minus stalls — the same
      // quantity the per-turn primary branch divides by. The cap logic may
      // have clamped t.tps afterwards; isPrimaryBranch is cap-invariant.
      activeStreamMs += Math.max(t.timing.streamMs - t.timing.stallMs, 0);
    }
  }
  return {
    turnCount: turns.length,
    wallMs: opts.wallMs,
    input,
    output,
    stallMs,
    stallCount,
    measurableOut,
    activeStreamMs,
    aborted: opts.aborted,
    finishedAtMs: opts.finishedAtMs,
    compaction: opts.compaction ?? { count: 0, input: 0, output: 0 },
  };
}

/** Render an exchange aggregate — fresh or rehydrated — as the summary line. Pure. */
export function composeExchangeFromAggregate(
  agg: ExchangeTelemetry,
  clock?: ClockFormat
): string | null {
  // Only a run with *no* turns composes to nothing. A one-turn exchange used to be suppressed on the
  // theory that its per-turn line already said the same thing — which misreads how the host draws.
  // `ui.notify(…, 'info')` reaches `showStatus()`, and showStatus **replaces the current status line
  // in place** while it is still the last thing in the chat container, appending only when something
  // has been drawn since. So the aggregate does not sit next to the final turn line; it overwrites
  // it, in the same slot — earlier turns keep their own lines precisely because new output landed
  // between them. Suppressing the line therefore did not avoid a duplicate, it removed the only
  // completion record a single-turn run has: no `finished at`, and on an Esc, no `aborted` either.
  if (agg.turnCount < 1) {
    // A run whose only turn was interrupted never reached `turn_end`, so there is no turn to count,
    // no tokens to sum and no streaming window to divide by. Emitting `exchange: 0 turns · in 0 ·
    // out 0 · TPS —` would report the shape of the record instead of what happened; those segments
    // have no referent and are dropped. What *did* happen is the abort and how long the wait was, so
    // the line keeps the wall time and the bare `at` clock — the same bare `at` the compaction line
    // uses, where there is likewise no run to call finished. The `exchange:` prefix stays so the line
    // is recognisable in scrollback beside its siblings.
    if (!agg.aborted) return null; // a settle with no turns and no abort has nothing to report
    return `exchange: aborted after ${formatDuration(agg.wallMs / 1000)} · at ${formatClockTime(agg.finishedAtMs, clock)}`;
  }
  const parts: string[] = [];
  parts.push(`exchange: ${agg.turnCount} ${agg.turnCount === 1 ? 'turn' : 'turns'}`);
  parts.push(formatDuration(agg.wallMs / 1000));
  parts.push(`in ${formatNumber(agg.input)}`);
  parts.push(`out ${formatNumber(agg.output)}`);

  // Compaction tokens, as their own labelled segment rather than folded into
  // in/out: the turn totals above are "what the conversation cost", and a
  // summarisation call that re-read the transcript is a different quantity —
  // one pass of a compaction can exceed the whole exchange's own output, so
  // blending them would hide the conversation behind bookkeeping. Kept next to
  // the other token fields because that is where "what did this cost" is read.
  // Wall time is deliberately absent: it is already inside `wallMs` (a mid-run
  // pass happens between turns of the run), unlike tokens, which no other field
  // counted. A compaction with no reported usage (extension-provided) adds no
  // segment at all rather than a misleading zero.
  if (
    agg.compaction &&
    agg.compaction.count > 0 &&
    (agg.compaction.input > 0 || agg.compaction.output > 0)
  ) {
    const times = agg.compaction.count > 1 ? `×${agg.compaction.count}` : '';
    parts.push(
      `+compact${times} in ${formatNumber(agg.compaction.input)} out ${formatNumber(agg.compaction.output)}`
    );
  }

  if (agg.stallMs > 0) {
    parts.push(`stall ${formatDuration(agg.stallMs / 1000)}×${agg.stallCount}`);
  }

  // No aggregate window floor needed: the per-turn primary gate already
  // requires a ≥200ms active window per measurable turn (MIN_GENERATION_MS).
  const coverageOk = agg.output > 0 && agg.measurableOut / agg.output >= EXCHANGE_TPS_MIN_COVERAGE;
  if (coverageOk) {
    const tps = Math.round((agg.measurableOut / (agg.activeStreamMs / 1000)) * 10) / 10;
    parts.push(`TPS ${tps.toFixed(1)} tok/s`);
  } else {
    parts.push('TPS —');
  }
  parts.push(
    agg.aborted
      ? `aborted at ${formatClockTime(agg.finishedAtMs, clock)}`
      : `finished at ${formatClockTime(agg.finishedAtMs, clock)}`
  );

  return parts.join(' · ');
}

/**
 * Live path and existing tests both come through here: fold, then render. Kept as the named entry
 * point so the (turns, opts) signature stays stable while the persisted shape is the aggregate.
 */
export function composeExchangeString(
  turns: TurnTelemetry[],
  opts: {
    wallMs: number;
    aborted: boolean;
    finishedAtMs: number;
    clock?: ClockFormat;
    compaction?: CompactionFold;
  }
): string | null {
  return composeExchangeFromAggregate(foldExchange(turns, opts), opts.clock);
}

/**
 * Build structured TurnTelemetry from accumulated turn timing.
 * Returns null if the turn had no meaningful LLM output.
 */
function buildTelemetry(
  timing: TurnTiming,
  turnEndMs: number,
  billedCost: number | null = null
): TurnTelemetry | null {
  let input = 0;
  let output = 0;
  let cacheRead = 0;
  let cacheWrite = 0;
  let totalTokens = 0;
  let costInput = 0;
  let costOutput = 0;
  let costCacheRead = 0;
  let costCacheWrite = 0;
  let costTotal = 0;
  let hasCost = false;
  let model: { provider: string; modelId: string } | null = null;

  for (const message of timing.assistantMessages) {
    input += message.usage.input || 0;
    output += message.usage.output || 0;
    cacheRead += message.usage.cacheRead || 0;
    cacheWrite += message.usage.cacheWrite || 0;
    totalTokens += message.usage.totalTokens || 0;
    if (message.usage.cost) {
      costInput += message.usage.cost.input || 0;
      costOutput += message.usage.cost.output || 0;
      costCacheRead += message.usage.cost.cacheRead || 0;
      costCacheWrite += message.usage.cost.cacheWrite || 0;
      costTotal += message.usage.cost.total || 0;
      hasCost = true;
    }
    if (!model && message.provider && message.model) {
      model = { provider: message.provider, modelId: message.model };
    }
  }

  if (output <= 0) return null;
  if (!timing.firstTokenMs) return null;
  if (!model) return null;

  const totalMs = turnEndMs - timing.turnStartMs;

  // Inter-update TPS: measures the streaming span between the first and
  // last non-TTFT message_update events.
  //
  // Three-branch gate:
  //   Primary:   ≥5 updates, avg inter-chunk gap ≥1ms → streamMs is genuine
  //              generation timing, not buffer-flush dispatch overhead.
  //   Fallback:  ≥2 updates, totalGenerationMs ≥50ms → conservative rate
  //              using the full generation window (includes TTFT, so it
  //              underestimates — by design, to avoid overshooting).
  //   Else:      null — structurally unidentifiable.
  //
  // The avg inter-chunk gap is the key signal: buffer flushes dispatch
  // chunks with ~0.3–0.5ms gaps (network overhead only), while genuine
  // streaming at 3000 TPS with 5-token chunks has ~1.7ms gaps. A 1ms
  // threshold cleanly separates the two regimes without capping TPS by
  // magnitude — a legitimate 5000 TPS provider with 10-token chunks
  // still passes (2ms gaps), and future faster hardware with larger
  // batches passes too.
  const MIN_STREAM_MS = 1;
  const MIN_STREAM_UPDATES = 5;
  const MIN_INTER_CHUNK_MS = 1;
  const MIN_GENERATION_MS = 200;
  const ACTIVE_TIME_THRESHOLD_MS = 200;
  const STALL_REDUCTION_DENOM = 2;
  const STALL_DOMINANCE_RATIO = 0.85;

  // Maximum plausible generation speed (tokens/second). Beyond this, the
  // measured TPS is almost certainly a measurement artifact — the effective
  // generation window is too short relative to the token volume to
  // distinguish genuine inference from a buffer-flush dispatch of
  // pre-generated tokens. At 10_000 TPS this is 5× the fastest known
  // commercial inference (Cerebras ~2_000 tok/s). The gate is phrased as
  // "extraordinary claims require extraordinary evidence": for X output
  // tokens, the minimum reliable measurement window is X / MAX_PLAUSIBLE_TPS
  // seconds. Below that, the volume of tokens cannot be reliably timed, and
  // TPS is set to null. This is mathematically equivalent to nulling out
  // TPS when computed TPS > MAX_PLAUSIBLE_TPS.
  const MAX_PLAUSIBLE_TPS = 10_000;

  const streamMs =
    timing.updateCount > 0 && timing.firstStreamUpdateMs !== null
      ? timing.lastStreamUpdateMs - timing.firstStreamUpdateMs
      : null;

  const avgInterChunkGap =
    streamMs !== null && timing.updateCount > 1 ? streamMs / (timing.updateCount - 1) : 0;

  // ── Generation TPS ────────────────────────────────────────────────────
  // Raw inference speed: output / (active streaming time / 1000).
  // Excludes BOTH TTFT and known stalls — this is the speed at which the
  // model was actually producing tokens during active generation.
  //
  // The stall-before-stream bug: when a stall occurs between TTFT and the
  // first stream update, firstStreamUpdateMs is set AFTER the stall, making
  // streamMs only cover the post-stall burst. Subtracting stallMs from
  // streamMs gives the "active generation" span, but when stallMs ≥ streamMs
  // the result is unreliable — the post-stall cluster could be a buffer-flush
  // dispatch of pre-generated tokens, not sustained inference.
  //
  // Three guard conditions prevent inflation:
  //  1. stallMs < streamMs: prevents stall-before-stream where
  //     firstStreamUpdateMs lands AFTER the stall.
  //  2. effectiveStreamMs >= 50ms: the active span must be long enough to
  //     distinguish genuine generation from a dispatch artifact.
  //  3. stallMs < effectiveStreamMs: when stalls exceed active generation
  //     time (e.g. 998ms stall, 53ms active), the "active" span is likely
  //     a buffer-flush burst of pre-generated tokens, not sustained
  //     inference. Requiring stall time < active time ensures the
  //     streaming window is dominated by generation, not stalls.
  //
  // Three-branch gate:
  //   Primary:   all 3 guards pass → output / (effectiveStreamMs / 1000)
  //   Fallback:  ≥2 updates, generationMs ≥50ms
  //              → output / (effectiveGenMs / 1000)
  //              Includes TTFT, underestimates, but never overshoots.
  //   Else:      null — structurally unidentifiable.
  let tps: number | null = null;
  let isPrimaryBranch = false;
  if (
    streamMs !== null &&
    streamMs >= MIN_STREAM_MS &&
    timing.updateCount >= MIN_STREAM_UPDATES &&
    avgInterChunkGap >= MIN_INTER_CHUNK_MS &&
    timing.stallMs < streamMs && // stalls must not dominate streaming span
    streamMs - timing.stallMs >= MIN_GENERATION_MS && // effective span must be measurable
    timing.stallMs < streamMs - timing.stallMs // stall time < active time
  ) {
    // Active generation time: streaming window minus known stalls.
    // streamMs already excludes TTFT; subtracting stallMs gives the
    // time the model was actually generating tokens.
    const effectiveStreamMs = streamMs - timing.stallMs;
    const raw = output / (effectiveStreamMs / 1000);
    tps = Math.round(raw * 10) / 10;
    isPrimaryBranch = true;
  } else if (timing.updateCount >= 2 && timing.totalGenerationMs >= MIN_GENERATION_MS) {
    // Fallback: use generationMs (message_start → message_end) minus
    // stalls. This includes TTFT, so it underestimates generation speed,
    // but it's safe — no inflation possible.
    let effectiveGenMs = timing.totalGenerationMs - timing.stallMs;
    const stallsDominate =
      effectiveGenMs < ACTIVE_TIME_THRESHOLD_MS ||
      timing.stallMs > timing.totalGenerationMs * STALL_DOMINANCE_RATIO;
    if (stallsDominate) {
      effectiveGenMs = Math.max(
        timing.totalGenerationMs - timing.stallMs / STALL_REDUCTION_DENOM,
        MIN_GENERATION_MS
      );
    } else {
      effectiveGenMs = Math.max(effectiveGenMs, MIN_GENERATION_MS);
    }
    const raw = output / (effectiveGenMs / 1000);
    tps = Math.round(raw * 10) / 10;
  } else {
    tps = null;
  }

  // Volume-based sanity gate: extraordinary TPS claims require
  // proportionally longer measurement windows. When a provider emits a
  // large volume of tokens in a short time window, the measured rate is
  // dominated by dispatch/buffer-flush timing rather than actual inference
  // speed. For X output tokens, the minimum reliable generation window is
  // X / MAX_PLAUSIBLE_TPS seconds — below that, the volume of tokens cannot
  // be reliably timed, and TPS is set to null.
  //
  // Mathematically equivalent to: computed TPS > MAX_PLAUSIBLE_TPS → null.
  // But phrased as a measurement-reliability principle: the evidence
  // (effective window duration) must be proportional to the claim (token
  // volume ÷ inferred rate).
  if (tps !== null && tps > MAX_PLAUSIBLE_TPS) {
    tps = null;
    isPrimaryBranch = false;
  }

  // Single blended $/M-tokens rate for the banner. Cost source: Neuralwatt's
  // billed cost when present (energy-based, what the user actually pays),
  // otherwise the list-price compute cost from message.usage.cost. Never both
  // — billedCost wins outright when present, so there's no double-counting.
  // Pi represents models without pricing with an all-zero cost block. Treat
  // that as unavailable rather than displaying a misleading $0.00/M rate. An
  // explicit billed cost remains valid even when it is zero.
  const listPriceCost = hasCost && Number.isFinite(costTotal) && costTotal > 0 ? costTotal : null;
  const effectiveCost = billedCost ?? listPriceCost;
  const rateUsdPerMTokens = computeRateUsdPerM(effectiveCost, totalTokens);

  return {
    model,
    tokens: { input, output, cacheRead, cacheWrite, total: totalTokens },
    timing: {
      ttftMs: timing.firstTokenMs - timing.turnStartMs,
      totalMs,
      generationMs: timing.totalGenerationMs,
      streamMs,
      stallMs: timing.stallMs,
      stallCount: timing.stallCount,
      messageCount: timing.messageCount,
    },
    tps,
    isPrimaryBranch,
    cost:
      listPriceCost !== null
        ? {
            input: costInput,
            output: costOutput,
            cacheRead: costCacheRead,
            cacheWrite: costCacheWrite,
            total: costTotal,
          }
        : null,
    rateUsdPerMTokens,
    timestamp: Date.now(),
  };
}

// ─── Extension ──────────────────────────────────────────────────────────────

export default function tpsExtension(pi: ExtensionAPI) {
  // Clock format for the summary lines, resolved once: PI_TPS_CLOCK overrides
  // the locale, and an unset/unknown value means "follow the locale".
  const clock = resolveClockFormat(process.env[CLOCK_FORMAT_ENV]);

  // Current turn timing state
  let currentTiming: TurnTiming | null = null;

  // Per-model TPS cap: highest reliable (primary-branch, non-tool-call) TPS observed.
  // Tool-call turns get clamped to this value. Only set by reliable streaming measurements.
  const tpsCaps = new Map<string, number>(); // "provider:modelId" → cap

  // Cached session entries for argument completion (captured on session_start / session_tree)
  let cachedEntries: Array<{ type?: string; customType?: string; data?: unknown }> = [];

  // pi-neuralwatt-provider emits billed cost during its turn_end handler. Keep
  // an early event only for the active turn; a late event corrects only the
  // turn that was just committed. turnIndex resets to zero on every agent run,
  // so billed costs must never survive beyond either of those scopes.
  let pendingNeuralwattBilledCost: { turnIndex: number; costUsd: number } | null = null;

  let lastCommittedTurn: {
    turnIndex: number;
    telemetry: TurnTelemetry;
    billedApplied: boolean;
    ctx: ExtensionContext;
  } | null = null;

  // Per-exchange (agent run) aggregate: totals shown once at agent_settled.
  // Created on the first turn_start of a run, cleared on settle and on
  // session-scope changes (new session, tree navigation).
  let exchange: ExchangeAccumulator | null = null;

  // Wall-clock anchor for the compaction stats notification.
  let compactStartMs: number | null = null;

  // Upstream's completion clock (0aa556c), kept exactly as written and coexisting with the
  // exchange aggregate handler below, which also fires at settle. So a settle today draws two
  // lines: this one's turn-level `done 14:03` and the aggregate's `finished at 14:03`. That is
  // deliberate pending the open question in the PR description — one affordance or two — and the
  // reason the formatter here is NOT switched to formatClockTime: swapping a maintainer's
  // `toLocaleTimeString` for ours inside the same change would settle that question by force.
  // A turn can end before tools, retries or queued continuations finish. Only
  // final settlement marks the assistant response as done.
  pi.on('before_agent_start', () => {
    lastCommittedTurn = null;
  });
  pi.on('agent_settled', (event, ctx) => {
    if (event.aborted || !ctx.hasUI) return;
    const clock = new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
    const done = `done ${clock}`;
    const message = lastCommittedTurn
      ? `${composeDisplayString(lastCommittedTurn.telemetry)} · ${done}`
      : done;
    ctx.ui.notify(message, 'info');
  });

  pi.events?.on(NEURALWATT_ENERGY_EVENT, (payload: unknown) => {
    if (!payload || typeof payload !== 'object') return;
    const p = payload as Record<string, unknown>;
    const turnIndex = typeof p.turnIndex === 'number' ? p.turnIndex : null;
    const costUsd = typeof p.costUsd === 'number' ? p.costUsd : null;
    if (turnIndex === null || costUsd === null || !Number.isFinite(costUsd) || costUsd < 0) {
      return;
    }

    // Provider loaded before pi-tps: turn_end has not reached us yet.
    if (currentTiming) {
      if (currentTiming.turnIndex === turnIndex) {
        pendingNeuralwattBilledCost = { turnIndex, costUsd };
      }
      return;
    }

    // Provider loaded after pi-tps: correct the turn we just committed. Do not
    // cache this event; the same turnIndex can belong to the next agent run.
    const committed = lastCommittedTurn;
    if (!committed || committed.billedApplied || committed.turnIndex !== turnIndex) return;

    committed.billedApplied = true;
    const correctedRate = computeRateUsdPerM(costUsd, committed.telemetry.tokens.total);
    if (correctedRate === null || correctedRate === committed.telemetry.rateUsdPerMTokens) return;

    const corrected = { ...committed.telemetry, rateUsdPerMTokens: correctedRate };
    committed.telemetry = corrected;
    pi.appendEntry('tps', corrected);
    pi.events?.emit('tps:telemetry', corrected);
    cachedEntries.push({ type: 'custom', customType: 'tps' });
    if (committed.ctx.hasUI) {
      committed.ctx.ui.notify(composeDisplayString(corrected), 'info');
    }
  });

  // ── Rehydration ─────────────────────────────────────────────────────────

  /**
   * Restore the most recent TPS notification on resume, from whichever record is newer:
   * an exchange aggregate (`tps-exchange`, which carries the settle clock) or a turn's
   * structured TurnTelemetry. Legacy `{ message, timestamp }` entries are still read so
   * older session files rehydrate too.
   * Deferred via setTimeout so it survives TUI clear+rebuild.
   */
  function restoreTPSNotification(ctx: ExtensionContext) {
    if (!ctx.hasUI) return;
    const entries = ctx.sessionManager.getBranch();
    for (let i = entries.length - 1; i >= 0; i--) {
      const entry = entries[i];
      // An exchange aggregate outranks a turn line when it is the more recent record, and it is the
      // one worth restoring: it ends with `finished at`, which is the field that stays readable after
      // the user looks away. A record that renders to nothing — a one-turn run, or fields written by
      // a future version we no longer recognise — must fall through to the turn line rather than
      // restore silence.
      if (entry.type === 'custom' && entry.customType === 'tps-exchange') {
        const agg = entry.data as ExchangeTelemetry | null;
        if (agg && typeof agg.turnCount === 'number' && typeof agg.finishedAtMs === 'number') {
          const message = composeExchangeFromAggregate(agg, clock);
          if (message) {
            setTimeout(() => {
              ctx.ui.notify(message, 'info');
            }, 0);
            break;
          }
        }
        continue;
      }
      if (entry.type === 'custom' && entry.customType === 'tps') {
        const data = entry.data as Record<string, unknown> | null;
        if (!data) continue;
        // Structured format (current): has model field
        if (data.model) {
          const message = composeDisplayString(data as unknown as TurnTelemetry);
          setTimeout(() => {
            ctx.ui.notify(message, 'info');
          }, 0);
          break;
        }
        // Legacy format: { message: string, timestamp: number }
        if (typeof data.message === 'string') {
          setTimeout(() => {
            ctx.ui.notify(data.message as string, 'info');
          }, 0);
          break;
        }
      }
    }
  }

  // Restore notification on session start/resume — skip only brand-new sessions
  pi.on('session_start', (_event, ctx) => {
    exchange = null;
    compactStartMs = null;
    cachedEntries = ctx.sessionManager.getEntries();
    restoreTPSNotification(ctx);
  });

  // Restore notification after /tree navigation (same session, different branch)
  pi.on('session_tree', (_event: SessionTreeEvent, ctx: ExtensionContext) => {
    pendingNeuralwattBilledCost = null;
    lastCommittedTurn = null;
    exchange = null;
    compactStartMs = null;
    cachedEntries = ctx.sessionManager.getEntries();
    restoreTPSNotification(ctx);
  });

  // ── Turn timing ─────────────────────────────────────────────────────────

  // Track when a turn starts (request sent to LLM)
  pi.on('turn_start', (_event: TurnStartEvent) => {
    pendingNeuralwattBilledCost = null;
    lastCommittedTurn = null;
    // Hoisted: the run wall clock shares this turn_start's timestamp, so
    // the handler's performance.now() call count is unchanged (timing
    // tests script one mocked clock reading per call slot).
    const turnStartMs = performance.now();
    // First turn of a new exchange: start the run wall clock.
    if (exchange === null) {
      exchange = {
        runStartMs: turnStartMs,
        turns: [],
        compaction: { count: 0, input: 0, output: 0 },
      };
    }
    currentTiming = {
      turnIndex: _event.turnIndex,
      turnStartMs,
      turnStartTimestamp: typeof _event.timestamp === 'number' ? _event.timestamp : Date.now(),
      lastUpdateMs: performance.now(),
      firstTokenMs: null,
      currentMessageStartMs: null,
      assistantMessages: [],
      totalGenerationMs: 0,
      updateCount: 0,
      firstStreamUpdateMs: null,
      lastStreamUpdateMs: 0,
      stallMs: 0,
      stallCount: 0,
      inStall: false,
      messageCount: 0,
      isToolCall: false,
      isPrimaryBranch: false,
    };
  });

  // Track when a message starts. In pi, message_start fires at stream
  // creation (before any tokens), so we defer TTFT to the first
  // message_update which carries the first real token.
  pi.on('message_start', (event: MessageStartEvent) => {
    if (!currentTiming) return;
    if (!isAssistantMessage(event.message)) return;

    const now = performance.now();

    // Track when THIS message started streaming (for generation TPS)
    currentTiming.currentMessageStartMs = now;
    currentTiming.messageCount++;

    // Reset stall-tracking clock so tool-execution gaps between
    // messages don't get counted as inference stalls.
    currentTiming.lastUpdateMs = now;
    currentTiming.inStall = false;
  });

  // Track token-by-token updates during streaming (real-time TPS & stall detection).
  // The first message_update is the effective first token (message_start fires
  // at stream creation, before any content arrives).
  pi.on('message_update', (event: MessageUpdateEvent) => {
    if (!currentTiming) return;
    if (!isAssistantMessage(event.message)) return;

    const now = performance.now();

    // First token: capture TTFT and seed stall timing, then bail.
    // No stall detection on this event — the gap from message_start to
    // first message_update is provider parsing overhead, not a stall.
    if (currentTiming.firstTokenMs === null) {
      currentTiming.firstTokenMs = now;
      currentTiming.lastUpdateMs = now;
      return;
    }

    // Track inter-update streaming span for TPS calculation
    currentTiming.updateCount++;
    if (currentTiming.firstStreamUpdateMs === null) {
      currentTiming.firstStreamUpdateMs = now;
    }
    currentTiming.lastStreamUpdateMs = now;

    const gap = now - currentTiming.lastUpdateMs;

    // Detect stall: gap exceeds threshold. The full gap counts as stall
    // time — the threshold is a detection gate, not a duration discount.
    if (gap >= STALL_THRESHOLD_MS) {
      if (!currentTiming.inStall) {
        currentTiming.stallCount++;
      }
      currentTiming.inStall = true;
      currentTiming.stallMs += gap;
    } else {
      currentTiming.inStall = false;
    }

    currentTiming.lastUpdateMs = now;
  });

  // Track when a tool starts executing — marks this turn as a tool call
  // for the dynamic TPS cap (tool-call turns only get capped, never set the cap).
  pi.on('tool_execution_start', (_event: ToolExecutionStartEvent) => {
    if (!currentTiming) return;
    currentTiming.isToolCall = true;
  });

  // Track when a message ends
  pi.on('message_end', (event: MessageEndEvent) => {
    if (!currentTiming) return;
    if (!isAssistantMessage(event.message)) return;

    const now = performance.now();

    // Accumulate ACTUAL streaming time for this message (true generation time)
    if (currentTiming.currentMessageStartMs) {
      const messageGenerationMs = now - currentTiming.currentMessageStartMs;
      currentTiming.totalGenerationMs += messageGenerationMs;
      currentTiming.currentMessageStartMs = null;
    }

    // Store this message to count its tokens later (only current turn's messages)
    currentTiming.assistantMessages.push(event.message);
    currentTiming.lastUpdateMs = now;
  });

  // ── Persist telemetry ───────────────────────────────────────────────────

  // Calculate, display, and persist telemetry at the end of each LLM turn.
  // The Neuralwatt listener stores an early billed cost only while this exact
  // turn is active, so the handoff remains synchronous and adds no latency.
  pi.on('turn_end', (event: TurnEndEvent, ctx: ExtensionContext) => {
    if (!currentTiming) return;

    const timing = currentTiming;
    currentTiming = null;

    const turnEndMs = performance.now();

    // Pick the effective cost for the blended $/M-tokens rate: Neuralwatt's
    // billed cost when present, otherwise the list-price compute cost from
    // message.usage.cost. The live event is the primary source; if it missed,
    // we read the persisted neuralwatt-energy session entry. Only if neither
    // energy source is available do we fall back to the compute rate.
    // Prefer the live energy event, fall back to the persisted energy entry,
    // and finally to the list-price compute cost.
    let billedCost =
      pendingNeuralwattBilledCost?.turnIndex === event.turnIndex
        ? pendingNeuralwattBilledCost.costUsd
        : null;
    pendingNeuralwattBilledCost = null;

    if (billedCost === null && timing.turnStartTimestamp) {
      billedCost = findEnergyCostFromSession(ctx, timing.turnStartTimestamp);
    }

    const telemetry = buildTelemetry(timing, turnEndMs, billedCost);
    if (!telemetry) return;

    // Accumulate for the per-exchange summary shown at agent_settled.
    // Pushed before the TPS-cap logic mutates t.tps — the aggregate gates
    // on isPrimaryBranch (set in buildTelemetry, cap-invariant) and the
    // raw streaming windows, not on the possibly-clamped tps value.
    if (exchange) exchange.turns.push(telemetry);

    // ── Dynamic TPS cap ────────────────────────────────────────────────
    // Only non-tool-call, primary-branch (reliable) measurements set the cap.
    // Tool-call turns get clamped to the cap to prevent inflation from
    // short outputs over tiny time windows.
    const modelKey = `${telemetry.model.provider}:${telemetry.model.modelId}`;

    if (telemetry.isPrimaryBranch && telemetry.tps !== null) {
      const currentCap = tpsCaps.get(modelKey);
      if (currentCap === undefined || telemetry.tps > currentCap) {
        tpsCaps.set(modelKey, telemetry.tps);
      }
    }

    if (timing.isToolCall && telemetry.tps !== null) {
      const cap = tpsCaps.get(modelKey);
      if (cap !== undefined) {
        telemetry.tps = Math.min(telemetry.tps, cap);
      } else {
        telemetry.tps = null;
      }
    }

    // Record this turn so a late-arriving neuralwatt:turn-energy event
    // (provider loaded after us) can retroactively correct the rate. Billed
    // cost wins when present, so a turn already billed at commit time is
    // never re-corrected.
    lastCommittedTurn = {
      turnIndex: event.turnIndex,
      telemetry,
      billedApplied: billedCost !== null,
      ctx,
    };

    // Persist structured telemetry to session for export and rehydration
    pi.appendEntry('tps', telemetry);

    // Emit event so other extensions can react to new telemetry
    pi.events.emit('tps:telemetry', telemetry);

    // Show notification only when UI is available
    if (ctx.hasUI) {
      const message = composeDisplayString(telemetry);
      ctx.ui.notify(message, 'info');
    }

    // Keep argument completion cache in sync with new entries
    cachedEntries.push({ type: 'custom', customType: 'tps' });
  });

  // ── Exchange aggregate ──────────────────────────────────────────────────

  // One summary line per exchange: totals since the run's first turn, shown
  // when the agent has fully settled (no retry/compaction/continuation left)
  // and is waiting for user input. Aborted runs report their partial totals
  // with an "aborted" marker.
  pi.on('agent_settled', (event: AgentSettledEvent, ctx: ExtensionContext) => {
    if (exchange === null) return;
    const aggregate = foldExchange(exchange.turns, {
      wallMs: performance.now() - exchange.runStartMs,
      aborted: event.aborted,
      finishedAtMs: Date.now(),
      compaction: exchange.compaction,
    });
    const line = composeExchangeFromAggregate(aggregate, clock);
    exchange = null;
    // The only settle that composes to nothing is one with **no turns and no abort** (`turnCount < 1`
    // and `!aborted`). An interrupted first turn does produce a line — and therefore a record — because
    // the abort and the wait are the event, and no turn entry exists to carry them. See the guard in
    // composeExchangeFromAggregate for why that case must not be silenced.
    if (line === null) return;

    // Persist first, then draw — the ordering *is* the invariant. The notification lives in a chat
    // container the host rebuilds from session entries, so the entry is the record and the line is a
    // rendering of it; drawing without recording is exactly how this line came to vanish on resume.
    pi.appendEntry('tps-exchange', aggregate);
    cachedEntries.push({ type: 'custom', customType: 'tps-exchange' });
    if (ctx.hasUI) {
      ctx.ui.notify(line, 'info');
    }
  });

  // ── Compaction stats ────────────────────────────────────────────────────

  // Compaction is a direct LLM call outside the agent loop — no turn or
  // message events fire — so it never produces turn telemetry. Time it from
  // the before/after session events and report the usage carried on the
  // resulting compaction entry. No TPS: a single non-streaming call has no
  // generation window to measure.
  //
  // Why the notify is deferred one macrotask (and why this line once looked
  // like it never fired at all): pi emits `session_compact` *before* its own
  // internal `compaction_end`, and the interactive-mode handler for that event
  // wipes and re-renders the whole chat (`chatContainer.clear()` →
  // `renderSessionEntries(...)` → its own "Compacted from N tokens" notice).
  // A `ctx.ui.notify('info')` is `showStatus()`, i.e. a line appended to that
  // same chat container — so a synchronous call here is erased in the same
  // task, milliseconds after it was drawn. Events fire, tokens arrive, the
  // line is simply eaten by the rebuild. A macrotask runs after the current
  // task's microtask chain (the rebuild is synchronous up to its trailing
  // await), so the line lands on the rebuilt chat. Same mechanism as
  // `restoreTPSNotification`, which defers for the same reason.
  //
  // Capture `hasUI`/`ui.notify` synchronously: both are getters that call
  // `assertActive()` and throw once the extension runtime is invalidated, and
  // the timer can fire after a session swap or reload.
  pi.on('session_before_compact', () => {
    compactStartMs = performance.now();
  });

  pi.on('session_compact', (event: SessionCompactEvent, ctx: ExtensionContext) => {
    if (compactStartMs === null) return;
    const wallMs = performance.now() - compactStartMs;
    compactStartMs = null;

    // Fold the pass into the running exchange, if there is one. Mid-run
    // compaction (threshold, or overflow recovery) fires after the last turn's
    // `turn_end` and before `agent_settled` — verified against a real host with
    // a small context window, since the whole fold depends on that order. A
    // manual /compact on an idle session has no exchange, so it reports only on
    // its own line.
    if (exchange !== null) {
      exchange.compaction.count++;
      exchange.compaction.input += event.compactionEntry.usage?.input ?? 0;
      exchange.compaction.output += event.compactionEntry.usage?.output ?? 0;
    }

    const parts: string[] = [`compacted: ${formatDuration(wallMs / 1000)}`];
    const usage = event.compactionEntry.usage;
    if (usage) {
      if (typeof usage.input === 'number') parts.push(`in ${formatNumber(usage.input)}`);
      if (typeof usage.output === 'number') parts.push(`out ${formatNumber(usage.output)}`);
    }
    parts.push(event.reason);
    parts.push(`at ${formatClockTime(Date.now(), clock)}`);
    const line = parts.join(' · ');

    const notify = ctx.hasUI ? ctx.ui.notify : null;
    if (notify) setTimeout(() => notify(line, 'info'), 0);
  });

  // Failed or cancelled compaction: drop the anchor, report nothing.
  //
  // The anchor must be cleared or a later compaction that somehow skips
  // `session_before_compact` would time from this abandoned start. No line of
  // our own on purpose: interactive-mode already surfaces the failure (a red
  // `Compaction failed: …` for /compact, an error line in the chat for the
  // automatic paths), so a second notice would state the same fact twice. The
  // asymmetry with the success path is deliberate — success is what pi leaves
  // unreported in a way pi-tps can improve on (wall time, summarization
  // tokens), failure is not.
  pi.on('session_compact_failed', (_event: SessionCompactFailedEvent) => {
    compactStartMs = null;
  });

  // ── Export commands ─────────────────────────────────────────────────────

  pi.registerCommand('tps-export', {
    description:
      'Export telemetry + session structure (model changes, branch points) as JSONL (--full for all branches, filter by customType)',
    getArgumentCompletions: (argumentPrefix: string) => {
      // Offer --full flag
      if ('--full'.startsWith(argumentPrefix)) {
        return [{ value: '--full', label: '--full (all branches, not just current)' }];
      }
      // Collect all unique customType values from cached session entries
      const customTypes = new Set<string>();
      for (const entry of cachedEntries) {
        if (entry.type === 'custom' && entry.customType) {
          customTypes.add(entry.customType);
        }
      }
      return Array.from(customTypes)
        .filter((ct) => ct.startsWith(argumentPrefix))
        .map((ct) => ({ value: ct, label: ct }));
    },
    handler: async (args: string, ctx: ExtensionCommandContext) => {
      // Default: current branch. --full: entire session.
      const tokens = args.trim().split(/\s+/).filter(Boolean);
      const full = tokens.includes('--full');
      const filterType = tokens.filter((t) => t !== '--full').join(' ') || null;

      // Collect entries: custom entries (+ optional customType filter) + structural entries
      // Structural entries (model_change, branch_summary) are always included so the
      // exported parentId tree is fully resolvable and the web inspector can show
      // model switches and branch points.
      const entries = full ? ctx.sessionManager.getEntries() : ctx.sessionManager.getBranch();
      const isStructural = (e: { type: string }) =>
        e.type === 'model_change' || e.type === 'branch_summary';

      const exportedEntries = entries.filter(
        (e) =>
          isStructural(e) || (e.type === 'custom' && (!filterType || e.customType === filterType))
      );

      if (exportedEntries.length === 0) {
        const scope = full ? 'all-entries' : 'current-branch';
        ctx.ui.notify(`No matching entries found in ${scope}`, 'warning');
        return;
      }

      // Re-chain parentIds so the exported entries form a valid tree.
      // Original parentIds often point to message entries (not in the export).
      // We walk up the full session tree until we find the nearest ancestor
      // that IS in the export, giving us a self-contained tree structure.
      const byId = new Map<string, (typeof entries)[number]>(entries.map((e) => [e.id, e]));
      const exportedIds = new Set(exportedEntries.map((e) => e.id));

      const rechainParentId = (entry: (typeof exportedEntries)[number]): string | null => {
        let current: string | null = entry.parentId;
        while (current) {
          if (exportedIds.has(current)) return current;
          const parent = byId.get(current);
          current = parent?.parentId ?? null;
        }
        return null;
      };

      const rechained = exportedEntries.map((e) => ({
        ...e,
        parentId: rechainParentId(e),
      }));

      // Write to tmp directory
      const cacheBase = process.env.XDG_CACHE_HOME || join(homedir(), '.cache');
      const dir = join(cacheBase, 'pi-telemetry');
      mkdirSync(dir, { recursive: true });

      const sessionId = ctx.sessionManager.getSessionId?.() ?? 'unknown';
      const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
      const scopeParts = [full ? 'full' : 'branch', filterType].filter(Boolean);
      const scope = scopeParts.join('-');
      const filename = `pi-telemetry-${scope}-${sessionId.slice(0, 8)}-${timestamp}.jsonl`;
      const filepath = join(dir, filename);

      const content = rechained.map((e) => JSON.stringify(e)).join('\n') + '\n';
      writeFileSync(filepath, content);

      const structuralCount = exportedEntries.filter((e) => isStructural(e)).length;
      const customCount = exportedEntries.length - structuralCount;
      const parts: string[] = [];
      if (customCount > 0) parts.push(`${customCount} telemetry`);
      if (structuralCount > 0) parts.push(`${structuralCount} structural`);
      const summary = parts.length > 0 ? parts.join(' + ') : `${exportedEntries.length} entries`;
      try {
        const opener = process.platform === 'darwin' ? 'open' : 'xdg-open';
        execSync(`${opener} ${JSON.stringify(dir)}`, { stdio: 'ignore' });
      } catch {
        // opener not available — ignore silently
      }

      ctx.ui.notify(`Exported ${summary} → ${filepath}`, 'info');
    },
  });

  // ── Session export command ─────────────────────────────────────────────────

  pi.registerCommand('session-export', {
    description:
      'Export full session JSONL (all entry types, current branch only; --full for all branches)',
    getArgumentCompletions: (argumentPrefix: string) => {
      if ('--full'.startsWith(argumentPrefix)) {
        return [{ value: '--full', label: '--full (all branches, not just current)' }];
      }
      return [];
    },
    handler: async (args: string, ctx: ExtensionCommandContext) => {
      const full = args.trim().split(/\s+/).includes('--full');

      const entries = full ? ctx.sessionManager.getEntries() : ctx.sessionManager.getBranch();

      if (entries.length === 0) {
        const scope = full ? 'all-entries' : 'current-branch';
        ctx.ui.notify(`No entries found in ${scope}`, 'warning');
        return;
      }

      // Write to tmp directory
      const cacheBase = process.env.XDG_CACHE_HOME || join(homedir(), '.cache');
      const dir = join(cacheBase, 'pi-sessions');
      mkdirSync(dir, { recursive: true });

      const sessionId = ctx.sessionManager.getSessionId?.() ?? 'unknown';
      const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
      const scope = full ? 'full' : 'branch';
      const filename = `pi-session-${scope}-${sessionId.slice(0, 8)}-${timestamp}.jsonl`;
      const filepath = join(dir, filename);

      const content = entries.map((e) => JSON.stringify(e)).join('\n') + '\n';
      writeFileSync(filepath, content);

      try {
        const opener = process.platform === 'darwin' ? 'open' : 'xdg-open';
        execSync(`${opener} ${JSON.stringify(dir)}`, { stdio: 'ignore' });
      } catch {
        // opener not available — ignore silently
      }

      ctx.ui.notify(`Exported ${entries.length} entries → ${filepath}`, 'info');
    },
  });
}
