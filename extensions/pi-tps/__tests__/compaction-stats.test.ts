import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { createTestFixture, activateExtension, tick } from './helpers';
import type { TestFixture } from './helpers';

/** Emit the two compaction session events, spaced apart for a measurable wall time. */
async function runCompaction(
  fixture: TestFixture,
  opts: { withBefore?: boolean; usage?: { input?: number; output?: number }; reason?: string } = {}
): Promise<void> {
  const { withBefore = true, usage, reason = 'threshold' } = opts;
  if (withBefore) {
    fixture.handlers['session_before_compact']?.({}, fixture.mockCtx);
  }
  await tick(120);
  fixture.handlers['session_compact']?.(
    {
      type: 'session_compact',
      compactionEntry: { ...(usage !== undefined ? { usage } : {}) },
      reason,
    },
    fixture.mockCtx
  );
}

describe('pi-tps extension — compaction stats', () => {
  let fixture: TestFixture;

  beforeEach(async () => {
    fixture = createTestFixture();
    await activateExtension(fixture);
  });

  afterEach(() => {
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
});
