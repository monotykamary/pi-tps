# Deferred TODOs — pi-tps

Fork of `@earendil-works/pi-coding-agent` (1.7.0) carrying the totals summary and compaction
reporting. Convention: see `~/.pi/agent/AGENTS.md` → "Deferred TODO lists".

---

## Open

### Compaction stats never appear: the reporter may be listening for an event that does not fire

**Symptom.** The exchange-level summary at the hand-back point works; the compaction line does not,
even in sessions that visibly compact. So the feature is implemented and silent, which is a wiring
question rather than a design gap.

**Three suspects, in the order worth testing** (pi 1.7.0 `docs/extensions.md`):

1. **Event name.** The pair is `session_compact` / `session_compact_failed`, fired after
   `session_before_compact`, and the payload carries `reason: "manual" | "threshold" | "overflow"`.
   There is no `compaction`-shaped event name; anything spelled that way subscribes to nothing, and
   an extension that subscribes to nothing fails silently by design.
2. **The failure path, which looks identical from outside.** A failed compaction appends nothing to
   the session file and retries identically, so only `session_compact_failed` ever fires. A reporter
   subscribed to success alone is then permanently silent while the actual story is the summarisation
   request running out of output tokens — thinking is charged against the same `max_tokens` cap as
   the summary text, so a high thinking level can eat the budget the summary needs. Cheap
   cross-check: such a session reports `STUCK` from `pi-ctx` (over threshold, no `compaction` entry
   newer than the round that crossed it, and idle).
3. **Boundary timing.** `agent_end` is not the final-idle signal — `agent_settled` is — and pi counts
   as busy through the compaction check. A totals reporter keyed on the earlier event can print
   *before* the pass runs, and so structurally never see the compaction's tokens.

**Cheapest diagnostic first:** log all three event names plus `reason` across one session that is
about to compact (`/compact` forces `reason: "manual"`, so the test does not depend on hitting the
threshold), and read which of them arrive. Ten minutes, no design decisions — and it distinguishes
all three, which reading the source does not, because 2 and 3 are runtime properties.

Filed 2026-12-02.
