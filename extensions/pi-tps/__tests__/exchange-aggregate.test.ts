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
 */
const FINISHED_AT = new Date(2026, 11, 3, 14, 23).getTime();

describe('composeExchangeString (pure)', () => {
  it('returns null for zero or one turn (single-turn exchanges are covered by the per-turn line)', () => {
    expect(composeExchangeString([], 5000, false, FINISHED_AT)).toBeNull();
    expect(composeExchangeString([makeTurn()], 5000, false, FINISHED_AT)).toBeNull();
  });

  it('sums turns, tokens, and computes average TPS over measurable turns', () => {
    // Two identical turns: 200 out over 200ms active stream each →
    // 400 / 0.4s = 1000 tok/s.
    const line = composeExchangeString([makeTurn(), makeTurn()], 5000, false, FINISHED_AT);
    expect(line).toBe(
      'exchange: 2 turns · 5.0s · in 2K · out 400 · TPS 1000.0 tok/s · finished at 14:23'
    );
  });

  it('excludes stalls from the active generation window', () => {
    // Turn 1: 200 out, 200ms stream, 100ms stall → 100ms active.
    // Turn 2: 300 out, 300ms stream, no stall → 300ms active.
    // (200 + 300) / 0.4s = 1250 tok/s; stall total 100ms × 1.
    const line = composeExchangeString(
      [makeTurn({ stallMs: 100, stallCount: 1 }), makeTurn({ output: 300, streamMs: 300 })],
      5000,
      false,
      FINISHED_AT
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
      5000,
      false,
      FINISHED_AT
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
      5000,
      false,
      FINISHED_AT
    );
    expect(line).toContain('TPS 3000.0 tok/s');
  });

  it('reports TPS — when no turn is measurable', () => {
    const line = composeExchangeString(
      [makeTurn({ primary: false, tps: null }), makeTurn({ primary: false, tps: null })],
      5000,
      false,
      FINISHED_AT
    );
    expect(line).toContain('TPS —');
  });

  it('appends the completion clock so a long wall time has a reference point', () => {
    // The field exists to answer "has this been sitting here for hours, or did
    // it just end?" — which the duration alone cannot once the reader looks away.
    const line = composeExchangeString([makeTurn(), makeTurn()], 5000, false, FINISHED_AT);
    expect(line?.endsWith('finished at 14:23')).toBe(true);
  });

  it('marks an aborted run by its state, so it never reads as a clean finish', () => {
    const line = composeExchangeString([makeTurn(), makeTurn()], 5000, true, FINISHED_AT);
    expect(line?.endsWith('aborted at 14:23')).toBe(true);
    expect(line).not.toContain('finished at');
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

    expect(fixture.notifySpy).toHaveBeenCalledTimes(3);
    const line = fixture.notifySpy.mock.calls[2][0] as string;
    expect(line).toMatch(/^exchange: 2 turns · /);
    expect(line).toContain('in 250');
    expect(line).toContain('out 500');
    expect(line).toMatch(/TPS \d+(\.\d+)? tok\/s/);
    expect(line).not.toContain('aborted');
  });

  it('skips the aggregate line for single-turn exchanges', async () => {
    await runTurn(fixture, 0);
    settle(fixture);
    expect(fixture.notifySpy).toHaveBeenCalledTimes(1); // per-turn line only
  });

  it('marks aborted runs', async () => {
    await runTurn(fixture, 0);
    await runTurn(fixture, 1);
    settle(fixture, true);
    const line = fixture.notifySpy.mock.calls[2][0] as string;
    expect(line).toMatch(/^exchange: 2 turns · /);
    expect(line).toContain('aborted');
  });

  it('resets between consecutive runs', async () => {
    // Run 1: in 200 total.
    await runTurn(fixture, 0, { input: 100 });
    await runTurn(fixture, 1, { input: 100 });
    settle(fixture);
    expect(fixture.notifySpy.mock.calls[2][0] as string).toContain('in 200');

    // Run 2: in 1K total — must not include run 1's tokens.
    await runTurn(fixture, 0, { input: 500 });
    await runTurn(fixture, 1, { input: 500 });
    settle(fixture);
    const line2 = fixture.notifySpy.mock.calls[5][0] as string;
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
    expect(fixture.notifySpy).toHaveBeenCalledTimes(2); // no aggregate line
  });
});
