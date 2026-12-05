import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { createTestFixture, activateExtension, tick } from './helpers';
import type { TestFixture } from './helpers';

/**
 * Emit the two compaction session events, spaced apart for a measurable wall
 * time, then let the deferred notification run.
 *
 * The trailing tick is not slack: the extension defers its `ui.notify` one
 * macrotask on purpose, because in the TUI pi wipes and re-renders the chat
 * between `session_compact` and its own `compaction_end` — a synchronously
 * appended status line is erased there (pinned end-to-end by
 * `scripts/test-tui-compaction.mjs`). So assertions here must be made after
 * the timer has fired.
 */
async function runCompaction(
  fixture: TestFixture,
  opts: {
    withBefore?: boolean;
    usage?: { input?: number; output?: number };
    reason?: string;
    fail?: boolean;
  } = {}
): Promise<void> {
  const { withBefore = true, usage, reason = 'threshold', fail = false } = opts;
  if (withBefore) {
    fixture.handlers['session_before_compact']?.({}, fixture.mockCtx);
  }
  await tick(120);
  if (fail) {
    fixture.handlers['session_compact_failed']?.(
      {
        type: 'session_compact_failed',
        reason,
        aborted: false,
        willRetry: false,
        fromExtension: false,
      },
      fixture.mockCtx
    );
    await tick(10);
    return;
  }
  fixture.handlers['session_compact']?.(
    {
      type: 'session_compact',
      compactionEntry: { ...(usage !== undefined ? { usage } : {}) },
      reason,
    },
    fixture.mockCtx
  );
  await tick(10);
}

describe('pi-tps extension — compaction stats', () => {
  let fixture: TestFixture;
  let previousClockEnv: string | undefined;

  beforeEach(async () => {
    // The extension resolves its clock format from the environment at
    // activation, so pin it here: without this the expected `at 14:23` becomes
    // `at 2:23 PM` on an en-US machine — and this file also doubles as the
    // end-to-end check that PI_TPS_CLOCK actually reaches the rendered line.
    previousClockEnv = process.env.PI_TPS_CLOCK;
    process.env.PI_TPS_CLOCK = '24';
    fixture = createTestFixture();
    await activateExtension(fixture);
  });

  afterEach(() => {
    if (previousClockEnv === undefined) delete process.env.PI_TPS_CLOCK;
    else process.env.PI_TPS_CLOCK = previousClockEnv;
    vi.restoreAllMocks();
  });

  it('notifies wall time, tokens, and reason after compaction', async () => {
    await runCompaction(fixture, { usage: { input: 51000, output: 2100 }, reason: 'threshold' });

    expect(fixture.notifySpy).toHaveBeenCalledOnce();
    const line = fixture.notifySpy.mock.calls[0][0] as string;
    expect(line).toMatch(/^compacted: /);
    expect(line).toContain('in 51K');
    expect(line).toContain('out 2.1K');
    expect(line).toContain('threshold');
  });

  it('omits tokens when the compaction entry carries no usage', async () => {
    await runCompaction(fixture, { reason: 'manual' });

    expect(fixture.notifySpy).toHaveBeenCalledOnce();
    const line = fixture.notifySpy.mock.calls[0][0] as string;
    expect(line).toMatch(/^compacted: /);
    expect(line).toContain('manual');
    expect(line).not.toMatch(/\bin \d/);
    expect(line).not.toMatch(/\bout \d/);
  });

  it('does not notify when the before event never fired', async () => {
    await runCompaction(fixture, { withBefore: false, usage: { input: 100, output: 10 } });
    expect(fixture.notifySpy).not.toHaveBeenCalled();
  });

  it('resets the anchor after one compaction (no double reporting)', async () => {
    await runCompaction(fixture, { usage: { input: 100, output: 10 } });
    // Second compaction_end without a matching before → no line.
    fixture.handlers['session_compact']?.(
      {
        type: 'session_compact',
        compactionEntry: { usage: { input: 100, output: 10 } },
        reason: 'overflow',
      },
      fixture.mockCtx
    );
    expect(fixture.notifySpy).toHaveBeenCalledOnce();
  });

  it('clears the anchor on session_tree navigation', async () => {
    fixture.handlers['session_before_compact']?.({}, fixture.mockCtx);
    fixture.handlers['session_tree']?.(
      { type: 'session_tree', newLeafId: null, oldLeafId: null },
      fixture.mockCtx
    );
    await tick(10);
    fixture.handlers['session_compact']?.(
      { type: 'session_compact', compactionEntry: {}, reason: 'threshold' },
      fixture.mockCtx
    );
    expect(fixture.notifySpy).not.toHaveBeenCalled();
  });

  it('renders the overflow reason', async () => {
    await runCompaction(fixture, { usage: { input: 1000, output: 100 }, reason: 'overflow' });
    const line = fixture.notifySpy.mock.calls[0][0] as string;
    expect(line).toContain('overflow');
  });

  it('appends the completion clock, so "compacted 20s ago" is checkable later', async () => {
    await runCompaction(fixture, { usage: { input: 1000, output: 100 } });
    const line = fixture.notifySpy.mock.calls[0][0] as string;
    const now = new Date();
    const expected = `at ${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
    expect(line.endsWith(expected)).toBe(true);
  });

  it('honors PI_TPS_CLOCK=12 for the completion clock', async () => {
    process.env.PI_TPS_CLOCK = '12';
    const twelve = createTestFixture();
    await activateExtension(twelve);
    await runCompaction(twelve, { usage: { input: 1000, output: 100 } });
    const line = twelve.notifySpy.mock.calls[0][0] as string;
    // No 12/24 ambiguity left: the 12-hour rendering carries a day-period
    // marker and a non-zero-padded hour whenever the local hour is not 12.
    expect(line).toMatch(/at \d{1,2}:\d{2} \S+$/);
  });

  it('reports nothing on a failed compaction, but drops the timing anchor', async () => {
    // pi surfaces the failure itself (a red "Compaction failed: …"), so a line
    // from us would state the same fact twice. What must still happen is the
    // anchor reset — otherwise the next compaction times from this dead start.
    await runCompaction(fixture, { fail: true });
    expect(fixture.notifySpy).not.toHaveBeenCalled();

    await runCompaction(fixture, { usage: { input: 100, output: 10 } });
    expect(fixture.notifySpy).toHaveBeenCalledOnce();
  });
});
