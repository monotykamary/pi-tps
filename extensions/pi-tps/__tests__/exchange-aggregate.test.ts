import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { createTestFixture, activateExtension, tick, makeAssistantMessage } from './helpers';
import type { TestFixture } from './helpers';
import { composeExchangeString } from '../index.js';
import type { TurnTelemetry } from '../index.js';

// ─── Synthetic telemetry factory (deterministic unit tests) ─────────────────

function makeTurn(
  overrides: {
    input?: number;
    output?: number;
    streamMs?: number | null;
    stallMs?: number;
    stallCount?: number;
    primary?: boolean;
    tps?: number | null;
  } = {}
): TurnTelemetry {
  const {
    input = 1000,
    output = 200,
    streamMs = 200,
    stallMs = 0,
    stallCount = 0,
    primary = true,
    tps = 1000,
  } = overrides;

  return {
    model: { provider: 'openai', modelId: 'gpt-4' },
    tokens: { input, output, cacheRead: 0, cacheWrite: 0, total: input + output },
    timing: {
      ttftMs: 50,
      totalMs: 1000,
      generationMs: 300,
      streamMs,
      stallMs,
      stallCount,
      messageCount: 1,
    },
    tps,
    isPrimaryBranch: primary,
    cost: null,
    rateUsdPerMTokens: null,
    timestamp: Date.now(),
  };
}

// ─── Pure composition ───────────────────────────────────────────────────────

/**
 * Fixed completion stamp for the pure tests, built from local Date components
 * so the rendered `finished at 14:23` holds in whatever TZ the suite runs in.
 * `CLOCK` pins 24-hour rendering, so these expectations do not depend on the
 * locale of the machine running the suite (Node's default locale follows LANG,
 * which is en-US on most CI runners — 12-hour, `2:23 PM`).
 */
const FINISHED_AT = new Date(2026, 11, 3, 14, 23).getTime();
const CLOCK = { hour12: false };

/** Shorthand for the option object shared by the pure tests. */
function opts(
  extra: Partial<{
    wallMs: number;
    aborted: boolean;
    finishedAtMs: number;
    clock: { locale?: string; hour12?: boolean };
    compaction: { count: number; input: number; output: number };
  }> = {}
) {
  return { wallMs: 5000, aborted: false, finishedAtMs: FINISHED_AT, clock: CLOCK, ...extra };
}

describe('composeExchangeString (pure)', () => {
  it('composes nothing for an empty run, and a singular line for a one-turn run', () => {
    expect(composeExchangeString([], opts())).toBeNull();
    // ...but an interrupted run is a fact worth one line: it is the only record the user gets.
    expect(composeExchangeString([], opts({ aborted: true }))).toBe(
      'exchange: aborted after 5.0s · at 14:23'
    );
    // Single turns are drawn because the aggregate and the last turn line share one slot: showStatus
    // replaces the status line in place, so nothing is duplicated (see composeExchangeFromAggregate).
    expect(composeExchangeString([makeTurn()], opts())).toBe(
      'exchange: 1 turn · 5.0s · in 1K · out 200 · TPS 1000.0 tok/s · finished at 14:23'
    );
  });

  it('sums turns, tokens, and computes average TPS over measurable turns', () => {
    // Two identical turns: 200 out over 200ms active stream each →
    // 400 / 0.4s = 1000 tok/s.
    expect(composeExchangeString([makeTurn(), makeTurn()], opts())).toBe(
      'exchange: 2 turns · 5.0s · in 2K · out 400 · TPS 1000.0 tok/s · finished at 14:23'
    );
  });

  it('excludes stalls from the active generation window', () => {
    // Turn 1: 200 out, 200ms stream, 100ms stall → 100ms active.
    // Turn 2: 300 out, 300ms stream, no stall → 300ms active.
    // (200 + 300) / 0.4s = 1250 tok/s; stall total 100ms × 1.
    const line = composeExchangeString(
      [makeTurn({ stallMs: 100, stallCount: 1 }), makeTurn({ output: 300, streamMs: 300 })],
      opts()
    );
    expect(line).toContain('stall 0.1s×1');
    expect(line).toContain('TPS 1250.0 tok/s');
  });

  it('reports TPS — when measurable turns carry less than 50% of output tokens', () => {
    // 1000 measurable out of 4000 total → 25% coverage.
    const line = composeExchangeString(
      [
        makeTurn({ output: 1000, streamMs: 1000 }),
        makeTurn({ output: 3000, streamMs: 1000, primary: false, tps: null }),
      ],
      opts()
    );
    expect(line).toContain('TPS —');
  });

  it('reports TPS when measurable turns carry at least 50% of output tokens', () => {
    // 3000 measurable out of 4000 total → 75% coverage → 3000/1.0s.
    const line = composeExchangeString(
      [
        makeTurn({ output: 3000, streamMs: 1000 }),
        makeTurn({ output: 1000, streamMs: 1000, primary: false, tps: null }),
      ],
      opts()
    );
    expect(line).toContain('TPS 3000.0 tok/s');
  });

  it('reports TPS — when no turn is measurable', () => {
    const line = composeExchangeString(
      [makeTurn({ primary: false, tps: null }), makeTurn({ primary: false, tps: null })],
      opts()
    );
    expect(line).toContain('TPS —');
  });

  it('appends the completion clock so a long wall time has a reference point', () => {
    // The field exists to answer "has this been sitting here for hours, or did
    // it just end?" — which the duration alone cannot once the reader looks away.
    const line = composeExchangeString([makeTurn(), makeTurn()], opts());
    expect(line?.endsWith('finished at 14:23')).toBe(true);
  });

  it('renders the clock in 12-hour form when the clock format says so', () => {
    const line = composeExchangeString(
      [makeTurn(), makeTurn()],
      opts({ clock: { locale: 'en-US', hour12: true } })
    );
    expect(line).toMatch(/finished at 2:23 PM$/);
  });

  it('marks an aborted run by its state, so it never reads as a clean finish', () => {
    const line = composeExchangeString([makeTurn(), makeTurn()], opts({ aborted: true }));
    expect(line?.endsWith('aborted at 14:23')).toBe(true);
    expect(line).not.toContain('finished at');
  });

  it('reports compaction tokens as their own segment, not folded into in/out', () => {
    // The turn totals are "what the conversation cost"; a summarisation pass
    // that re-read the transcript is a different quantity and must stay
    // separately visible — hence a `+compact` segment, positioned with the
    // other token fields and before stall/TPS.
    const line = composeExchangeString(
      [makeTurn(), makeTurn()],
      opts({ compaction: { count: 1, input: 51_000, output: 1_400 } })
    );
    expect(line).toContain('in 2K · out 400 · +compact in 51K out 1.4K · TPS 1000.0 tok/s');
  });

  it('counts repeated compaction passes in the segment', () => {
    const line = composeExchangeString(
      [makeTurn(), makeTurn()],
      opts({ compaction: { count: 2, input: 100_000, output: 2_800 } })
    );
    expect(line).toContain('+compact×2 in 100K out 2.8K');
  });

  it('omits the segment when no compaction ran, or when it reported no tokens', () => {
    const turns = [makeTurn(), makeTurn()];
    expect(
      composeExchangeString(turns, opts({ compaction: { count: 0, input: 0, output: 0 } }))
    ).not.toContain('+compact');
    // An extension-provided compaction carries no usage: nothing to say, so no
    // segment rather than a misleading `in 0 out 0`.
    expect(
      composeExchangeString(turns, opts({ compaction: { count: 1, input: 0, output: 0 } }))
    ).not.toContain('+compact');
  });
});

// ─── Event-flow integration ─────────────────────────────────────────────────

/**
 * Drive one full turn through the extension's event handlers.
 * 8 stream updates at ~40ms gaps → ~280ms active stream span, which
 * passes the primary-branch gate (≥5 updates, ≥1ms avg gap, ≥200ms
 * active window), so the turn is measurable for the aggregate TPS.
 */
async function runTurn(
  fixture: TestFixture,
  turnIndex: number,
  opts: { input?: number; output?: number } = {}
): Promise<void> {
  const { input = 100, output = 200 } = opts;
  const msg = makeAssistantMessage({ input, output });

  fixture.handlers['turn_start']?.({ type: 'turn_start', turnIndex, timestamp: Date.now() });
  await tick(10);
  fixture.handlers['message_start']?.({ type: 'message_start', message: msg });
  await tick(10);
  fixture.handlers['message_update']?.({ type: 'message_update', message: msg }); // TTFT
  for (let i = 0; i < 8; i++) {
    await tick(40);
    fixture.handlers['message_update']?.({ type: 'message_update', message: msg });
  }
  fixture.handlers['message_end']?.({ type: 'message_end', message: msg });
  await tick(5);
  fixture.handlers['turn_end']?.(
    { type: 'turn_end', turnIndex, message: msg, toolResults: [] },
    fixture.mockCtx
  );
}

function settle(fixture: TestFixture, aborted = false): void {
  fixture.handlers['agent_settled']?.({ type: 'agent_settled', aborted }, fixture.mockCtx);
}

/** The notifications drawn by the aggregate, filtered by the prefix that identifies them.
 *
 *  `agent_settled` has more than one listener inside pi-tps: the exchange aggregate and the per-turn
 *  completion clock (0aa556c). Both draw through the host's single status-line slot, so a test that counts
 *  *every* notification is really counting how many handlers happen to be bound — a number that changes
 *  when an unrelated feature lands, as it did here. These tests are about the aggregate, so they count and
 *  inspect the lines the aggregate draws.
 */
const exchangeLines = (f: TestFixture) =>
  f.notifySpy.mock.calls.map((c) => String(c[0])).filter((l) => l.startsWith('exchange:'));

describe('pi-tps extension — exchange aggregate persistence (round trip)', () => {
  let fixture: TestFixture;

  beforeEach(async () => {
    fixture = createTestFixture();
    await activateExtension(fixture);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  /**
   * The property the fix exists for: a restart must bring the summary line back *identically*,
   * not approximately. Live line and restored line are produced by the same pure renderer from the
   * same aggregate, so equality — not "contains TPS" — is the assertion. A second fixture stands in
   * for the second process: no handler state survives into it, only the entry.
   */
  it('restores the identical summary line in a fresh process', async () => {
    await runTurn(fixture, 0, { input: 100, output: 200 });
    await runTurn(fixture, 1, { input: 150, output: 300 });
    settle(fixture);

    const live = fixture.notifySpy.mock.calls.at(-1)?.[0] as string;
    expect(live).toContain('exchange: 2 turns');
    expect(live).toMatch(/finished at /);

    const written = fixture.appendEntrySpy.mock.calls.find((c) => c[0] === 'tps-exchange');
    expect(written).toBeTruthy();

    const next = createTestFixture();
    await activateExtension(next);
    next.mockEntries.push({ type: 'custom', customType: 'tps-exchange', data: written![1] });
    next.handlers['session_start']?.({ reason: 'resume' }, next.mockCtx);
    await tick();

    const restored = next.notifySpy.mock.calls.at(-1)?.[0] as string;
    expect(restored).toBe(live);
  });

  it('persists the settle clock, not the reading of a clock', async () => {
    await runTurn(fixture, 0, { output: 200 });
    await runTurn(fixture, 1, { output: 300 });
    settle(fixture);
    const agg = fixture.appendEntrySpy.mock.calls.find(
      (c) => c[0] === 'tps-exchange'
    )![1] as Record<string, unknown>;
    // The record answers "when did it end", in epoch ms. A formatted string here would freeze the
    // clock format of the process that wrote it into a file another process has to read.
    expect(typeof agg.finishedAtMs).toBe('number');
    expect(agg.finishedAtMs).toBeGreaterThan(0);
    expect(JSON.stringify(agg)).not.toMatch(/AM|PM|finished at/);
  });

  it('an aborted run persists aborted, and restores as aborted', async () => {
    await runTurn(fixture, 0, { output: 200 });
    await runTurn(fixture, 1, { output: 300 });
    settle(fixture, true);
    const agg = fixture.appendEntrySpy.mock.calls.find((c) => c[0] === 'tps-exchange')![1] as {
      aborted: boolean;
    };
    expect(agg.aborted).toBe(true);

    const next = createTestFixture();
    await activateExtension(next);
    next.mockEntries.push({ type: 'custom', customType: 'tps-exchange', data: agg });
    next.handlers['session_start']?.({ reason: 'resume' }, next.mockCtx);
    await tick();
    const restored = next.notifySpy.mock.calls.at(-1)?.[0] as string;
    expect(restored).toMatch(/aborted at /);
    expect(restored).not.toMatch(/finished at /);
  });

  it('a one-turn exchange still ends with the record line, singular and clocked', async () => {
    // The case the suppression got wrong: after Esc or a short question, this is the only line the
    // run leaves behind, so it has to carry the completion time even when it repeats the tokens.
    await runTurn(fixture, 0, { output: 200 });
    settle(fixture);
    const line = fixture.notifySpy.mock.calls.at(-1)?.[0] as string;
    expect(line).toMatch(/^exchange: 1 turn · /);
    expect(line).toMatch(/finished at /);
    expect(fixture.appendEntrySpy.mock.calls.some((c) => c[0] === 'tps-exchange')).toBe(true);
  });

  it('an Esc before the first turn ends still leaves a line and a record', async () => {
    // turn_start created the accumulator; turn_end never fired, so it holds zero turns. This is the
    // shape a real Esc during a thinking block produces, and it used to compose to nothing.
    fixture.handlers['turn_start']?.({ type: 'turn_start', turnIndex: 0, timestamp: Date.now() });
    settle(fixture, true);
    const line = fixture.notifySpy.mock.calls.at(-1)?.[0] as string;
    expect(line).toMatch(/^exchange: aborted after /);
    expect(line).toMatch(/ · at /);
    expect(line).not.toMatch(/0 turns|in 0|out 0|TPS/);
    const rec = fixture.appendEntrySpy.mock.calls.find((c) => c[0] === 'tps-exchange');
    expect(rec).toBeTruthy();
    expect((rec![1] as { turnCount: number; aborted: boolean }).turnCount).toBe(0);
    expect((rec![1] as { aborted: boolean }).aborted).toBe(true);
  });

  it('an aborted one-turn run says so — the marker lives only in the aggregate', async () => {
    await runTurn(fixture, 0, { output: 200 });
    settle(fixture, true);
    const line = fixture.notifySpy.mock.calls.at(-1)?.[0] as string;
    expect(line).toMatch(/^exchange: 1 turn · /);
    expect(line).toMatch(/aborted at /);
  });
});

describe('pi-tps extension — exchange aggregate (event flow)', () => {
  let fixture: TestFixture;

  beforeEach(async () => {
    fixture = createTestFixture();
    await activateExtension(fixture);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('shows per-turn lines during the run, then one aggregate line at settle', async () => {
    await runTurn(fixture, 0, { input: 100, output: 200 });
    await runTurn(fixture, 1, { input: 150, output: 300 });
    expect(fixture.notifySpy).toHaveBeenCalledTimes(2); // per-turn lines only

    settle(fixture);

    const agg = exchangeLines(fixture);
    expect(agg).toHaveLength(1);
    const line = agg[0];
    expect(line).toMatch(/^exchange: 2 turns · /);
    expect(line).toContain('in 250');
    expect(line).toContain('out 500');
    expect(line).toMatch(/TPS \d+(\.\d+)? tok\/s/);
    expect(line).not.toContain('aborted');
  });

  it('draws the aggregate line for a single-turn exchange too', async () => {
    // The aggregate still draws for a one-turn exchange: the per-turn readout is followed by the record
    // that overwrites its slot (and, since 0aa556c, by a completion-clock line that shares the slot too).
    await runTurn(fixture, 0);
    settle(fixture);
    const agg = exchangeLines(fixture);
    expect(agg).toHaveLength(1);
    expect(agg[0]).toMatch(/^exchange: 1 turn · /);
  });

  it('marks aborted runs', async () => {
    await runTurn(fixture, 0);
    await runTurn(fixture, 1);
    settle(fixture, true);
    const line = fixture.notifySpy.mock.calls[2][0] as string;
    expect(line).toMatch(/^exchange: 2 turns · /);
    expect(line).toContain('aborted');
  });

  it('folds a mid-run compaction into the aggregate line', async () => {
    // Mid-run compaction fires after the last turn's turn_end and before
    // agent_settled, so the pass belongs to the run that is about to be
    // reported — and its tokens appear nowhere else in that line.
    await runTurn(fixture, 0, { input: 100, output: 200 });
    await runTurn(fixture, 1, { input: 150, output: 300 });
    fixture.handlers['session_before_compact']?.({}, fixture.mockCtx);
    await tick(5);
    fixture.handlers['session_compact']?.(
      {
        type: 'session_compact',
        compactionEntry: { usage: { input: 51_000, output: 1_400 } },
        reason: 'threshold',
        willRetry: false,
      },
      fixture.mockCtx
    );
    await tick(20); // the compaction line is deferred one macrotask
    settle(fixture);

    const aggregate = fixture.notifySpy.mock.calls
      .map((c) => c[0] as string)
      .find((l) => l.startsWith('exchange:'));
    expect(aggregate).toContain('+compact in 51K out 1.4K');
  });

  it('does not fold an idle manual compaction into the next run', async () => {
    // /compact on an idle session has no exchange in flight: it reports on its
    // own line and must not leak into the following run's totals.
    fixture.handlers['session_before_compact']?.({}, fixture.mockCtx);
    await tick(5);
    fixture.handlers['session_compact']?.(
      {
        type: 'session_compact',
        compactionEntry: { usage: { input: 51_000, output: 1_400 } },
        reason: 'manual',
        willRetry: false,
      },
      fixture.mockCtx
    );
    await tick(20);

    await runTurn(fixture, 0);
    await runTurn(fixture, 1);
    settle(fixture);

    const aggregate = fixture.notifySpy.mock.calls
      .map((c) => c[0] as string)
      .find((l) => l.startsWith('exchange:'));
    expect(aggregate).toMatch(/^exchange: 2 turns · /);
    expect(aggregate).not.toContain('+compact');
  });

  it('resets between consecutive runs', async () => {
    // Run 1: in 200 total.
    await runTurn(fixture, 0, { input: 100 });
    await runTurn(fixture, 1, { input: 100 });
    settle(fixture);
    expect(exchangeLines(fixture)[0]).toContain('in 200');

    // Run 2: in 1K total — must not include run 1's tokens.
    await runTurn(fixture, 0, { input: 500 });
    await runTurn(fixture, 1, { input: 500 });
    settle(fixture);
    const agg = exchangeLines(fixture);
    expect(agg).toHaveLength(2); // run 1's line and run 2's, and nothing else carrying the prefix
    const line2 = agg[1];
    expect(line2).toMatch(/^exchange: 2 turns · /);
    expect(line2).toContain('in 1K');
    expect(line2).not.toContain('in 200');
  });

  it('clears the accumulator on session_tree (branch navigation)', async () => {
    await runTurn(fixture, 0);
    await runTurn(fixture, 1);
    fixture.handlers['session_tree']?.(
      { type: 'session_tree', newLeafId: null, oldLeafId: null },
      fixture.mockCtx
    );
    settle(fixture);
    expect(exchangeLines(fixture)).toHaveLength(0); // no aggregate line for a cleared accumulator
  });
});
