import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { createTestFixture, activateExtension, tick } from './helpers';

describe('pi-tps extension — rehydration', () => {
  let fixture: ReturnType<typeof createTestFixture>;

  beforeEach(async () => {
    fixture = createTestFixture();
    await activateExtension(fixture);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  /** Helper to make a structured TPS entry */
  function makeTpsEntry(
    data: {
      provider?: string;
      modelId?: string;
      input?: number;
      output?: number;
      cacheRead?: number;
      cacheWrite?: number;
      total?: number;
      ttftMs?: number;
      totalMs?: number;
      generationMs?: number;
      stallMs?: number;
      stallCount?: number;
      messageCount?: number;
      tps?: number;
    } = {}
  ) {
    return {
      type: 'custom' as const,
      customType: 'tps',
      data: {
        model: { provider: data.provider ?? 'openai', modelId: data.modelId ?? 'gpt-4' },
        tokens: {
          input: data.input ?? 10,
          output: data.output ?? 20,
          cacheRead: data.cacheRead ?? 0,
          cacheWrite: data.cacheWrite ?? 0,
          total: data.total ?? 30,
        },
        timing: {
          ttftMs: data.ttftMs ?? 1000,
          totalMs: data.totalMs ?? 3000,
          generationMs: data.generationMs ?? 2000,
          stallMs: data.stallMs ?? 0,
          stallCount: data.stallCount ?? 0,
          messageCount: data.messageCount ?? 1,
        },
        tps: data.tps ?? 10.0,
        timestamp: Date.now(),
      },
    };
  }

  it('should restore notification on session resume from structured telemetry', async () => {
    const { handlers, notifySpy, mockEntries } = fixture;

    mockEntries.push(
      makeTpsEntry({
        input: 50,
        output: 100,
        total: 150,
        ttftMs: 1200,
        totalMs: 5000,
        generationMs: 4000,
        tps: 25.0,
      })
    );

    handlers['session_start']?.({ reason: 'resume' }, fixture.mockCtx);
    await tick();

    expect(notifySpy).toHaveBeenCalledOnce();
    const msg = notifySpy.mock.calls[0][0] as string;
    expect(msg).toMatch(/TPS 25\.0 tok\/s/);
    expect(msg).toMatch(/TTFT 1\.2s/);
    expect(msg).toMatch(/out 100/);
    expect(msg).toMatch(/in 50/);
    expect(notifySpy).toHaveBeenCalledWith(msg, 'info');
  });

  /** A persisted exchange aggregate, as `agent_settled` writes it. */
  function makeExchangeEntry(over: Record<string, unknown> = {}) {
    return {
      type: 'custom' as const,
      customType: 'tps-exchange',
      data: {
        turnCount: 3,
        wallMs: 52000,
        input: 1200,
        output: 640,
        stallMs: 0,
        stallCount: 0,
        measurableOut: 640,
        activeStreamMs: 32000,
        aborted: false,
        finishedAtMs: Date.UTC(2026, 11, 4, 8, 12, 0),
        compaction: { count: 0, input: 0, output: 0 },
        ...over,
      },
    };
  }

  it('restores the exchange aggregate, settle clock included, in preference to a turn line', async () => {
    const { handlers, notifySpy, mockEntries } = fixture;
    mockEntries.push(makeTpsEntry({ output: 300, tps: 21.0 }), makeExchangeEntry());
    handlers['session_start']?.({ reason: 'resume' }, fixture.mockCtx);
    await tick();
    const msg = notifySpy.mock.calls.at(-1)![0] as string;
    expect(msg).toContain('exchange: 3 turns');
    expect(msg).toMatch(/finished at /);
  });

  it('falls through to the turn line when the aggregate renders to nothing', async () => {
    const { handlers, notifySpy, mockEntries } = fixture;
    // A record that composes to nothing — an empty run, or fields from some future writer — must not
    // restore silence while a turn record sits right underneath it. (turnCount 1 is *not* such a
    // case: single-turn runs draw, because the aggregate owns the status line's slot.)
    // turnCount 0 *with an abort* renders; turnCount 0 without one is the unrenderable case.
    mockEntries.push(
      makeTpsEntry({ output: 300, tps: 21.0 }),
      makeExchangeEntry({ turnCount: 0, aborted: false })
    );
    handlers['session_start']?.({ reason: 'resume' }, fixture.mockCtx);
    await tick();
    const msg = notifySpy.mock.calls.at(-1)![0] as string;
    expect(msg).toContain('TPS 21.0');
    expect(msg).not.toContain('exchange:');
  });

  it('prefers the most recent record when a run was interrupted mid-flight', async () => {
    const { handlers, notifySpy, mockEntries } = fixture;
    // The order a crash produces: a settled exchange, then a new run whose turn telemetry landed but
    // which never settled. The newer fact is the turn line.
    mockEntries.push(makeExchangeEntry(), makeTpsEntry({ output: 90, tps: 12.0 }));
    handlers['session_start']?.({ reason: 'resume' }, fixture.mockCtx);
    await tick();
    const msg = notifySpy.mock.calls.at(-1)![0] as string;
    expect(msg).toContain('TPS 12.0');
    expect(msg).not.toContain('exchange:');
  });

  it('should rehydrate legacy entries when no structured telemetry exists', async () => {
    const { handlers, notifySpy, mockEntries } = fixture;

    mockEntries.push({
      type: 'custom',
      customType: 'tps',
      data: {
        message: 'TPS 37.9 tok/s · TTFT 1s · 27s · out 998 · in 917',
        timestamp: Date.now() - 500,
      },
    });

    handlers['session_start']?.({ reason: 'resume' }, fixture.mockCtx);
    await tick();

    expect(notifySpy).toHaveBeenCalledOnce();
    const msg = notifySpy.mock.calls[0][0];
    expect(msg).toContain('TPS 37.9');
  });

  it('should prefer structured telemetry over legacy entries', async () => {
    const { handlers, notifySpy, mockEntries } = fixture;

    mockEntries.push(
      {
        type: 'custom',
        customType: 'tps',
        data: {
          message: 'TPS 37.9 tok/s · TTFT 1s · 27s · out 998 · in 917',
          timestamp: Date.now() - 1000,
        },
      },
      makeTpsEntry({
        input: 273,
        output: 51,
        total: 324,
        ttftMs: 1000,
        totalMs: 3800,
        generationMs: 2400,
        stallMs: 1400,
        stallCount: 1,
        tps: 18.0,
      })
    );

    handlers['session_start']?.({ reason: 'resume' }, fixture.mockCtx);
    await tick();

    expect(notifySpy).toHaveBeenCalledOnce();
    const msg = notifySpy.mock.calls[0][0];
    expect(msg).toContain('TPS 18.0');
    expect(msg).toContain('TTFT 1.0s');
    expect(msg).toContain('stall 1.4s×1');
    expect(msg).not.toContain('TPS 37.9');
  });

  it('should restore notification on session startup (continuing previous session)', async () => {
    const { handlers, notifySpy, mockEntries } = fixture;

    mockEntries.push(makeTpsEntry({ tps: 10.0 }));

    handlers['session_start']?.({ reason: 'startup' }, fixture.mockCtx);
    await tick();

    expect(notifySpy).toHaveBeenCalledOnce();
    expect(notifySpy.mock.calls[0][0]).toMatch(/TPS 10\.0 tok\/s/);
  });

  it('should restore notification on session reload', async () => {
    const { handlers, notifySpy, mockEntries } = fixture;

    mockEntries.push(makeTpsEntry({ tps: 10.0 }));

    handlers['session_start']?.({ reason: 'reload' }, fixture.mockCtx);
    await tick();

    expect(notifySpy).toHaveBeenCalledOnce();
  });

  it('should restore notification on tree navigation', async () => {
    const { handlers, notifySpy, mockEntries } = fixture;

    mockEntries.push(makeTpsEntry({ tps: 10.0 }));

    handlers['session_tree']?.({ newLeafId: 'abc123', oldLeafId: 'def456' }, fixture.mockCtx);
    await tick();

    expect(notifySpy).toHaveBeenCalledOnce();
  });

  it('should restore from the active branch instead of an abandoned branch', async () => {
    const { handlers, notifySpy, mockEntries, mockCtx } = fixture;
    const activeEntry = makeTpsEntry({ tps: 10.0 });
    const abandonedEntry = makeTpsEntry({ tps: 99.0 });
    mockEntries.push(activeEntry, abandonedEntry);
    (mockCtx.sessionManager.getBranch as ReturnType<typeof vi.fn>).mockReturnValue([activeEntry]);

    handlers['session_tree']?.({ newLeafId: 'active', oldLeafId: 'abandoned' }, mockCtx);
    await tick();

    expect(notifySpy).toHaveBeenCalledOnce();
    const msg = notifySpy.mock.calls[0][0] as string;
    expect(msg).toContain('TPS 10.0');
    expect(msg).not.toContain('TPS 99.0');
  });

  it('should rehydrate most recent entry, preferring structured over legacy', async () => {
    const { handlers, notifySpy, mockEntries } = fixture;

    mockEntries.push(
      {
        type: 'custom',
        customType: 'tps',
        data: {
          message: 'TPS 10.0 tok/s · TTFT 1s · 5s · out 100 · in 50',
          timestamp: Date.now() - 3000,
        },
      },
      makeTpsEntry({
        provider: 'a',
        modelId: 'a-1',
        input: 5,
        output: 10,
        total: 15,
        ttftMs: 5000,
        totalMs: 10000,
        generationMs: 8000,
        tps: 1.2,
      }),
      {
        type: 'custom',
        customType: 'tps',
        data: {
          message: 'TPS 15.0 tok/s · TTFT 2s · 10s · out 200 · in 100',
          timestamp: Date.now() - 1000,
        },
      },
      makeTpsEntry({
        provider: 'b',
        modelId: 'b-1',
        input: 50,
        output: 500,
        total: 550,
        ttftMs: 2000,
        totalMs: 8000,
        generationMs: 6000,
        stallMs: 500,
        stallCount: 1,
        messageCount: 2,
        tps: 83.3,
      })
    );

    handlers['session_start']?.({ reason: 'resume' }, fixture.mockCtx);
    await tick();

    expect(notifySpy).toHaveBeenCalledOnce();
    const msg = notifySpy.mock.calls[0][0];
    expect(msg).toContain('TPS 83.3');
    expect(msg).toContain('stall');
  });

  it('should rehydrate most recent legacy entry when no structured entry follows', async () => {
    const { handlers, notifySpy, mockEntries } = fixture;

    mockEntries.push(
      makeTpsEntry({
        provider: 'a',
        modelId: 'a-1',
        input: 5,
        output: 10,
        total: 15,
        ttftMs: 5000,
        totalMs: 10000,
        generationMs: 8000,
        tps: 1.2,
      }),
      {
        type: 'custom',
        customType: 'tps',
        data: {
          message: 'TPS 37.9 tok/s · TTFT 1s · 27s · out 998 · in 917',
          timestamp: Date.now() - 1000,
        },
      }
    );

    handlers['session_start']?.({ reason: 'resume' }, fixture.mockCtx);
    await tick();

    expect(notifySpy).toHaveBeenCalledOnce();
    const msg = notifySpy.mock.calls[0][0];
    expect(msg).toContain('TPS 37.9');
  });
});
