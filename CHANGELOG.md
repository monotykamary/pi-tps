# Changelog

## Unreleased

- Add exchange-level summary: wall time, turns, tokens, stalls and average TPS when the agent settles.
- Add compaction stats notification: wall time, summarization tokens and trigger reason.
- Add a completion clock to the summary lines (`finished at 14:23`, `aborted at 14:23`, `at 14:23`).
- Follow the runtime locale for the clock, with `PI_TPS_CLOCK=12|24` as an override.
- Add a `+compact` segment: compaction cost as its own field instead of folded into `in`/`out`.
- Fix: the compaction notification never reached the screen; draw it one macrotask after pi's rebuild.
- Fix: an Esc before the first turn completes left no line; the aggregate now composes an abort line.
- Show the summary line for single-turn exchanges too; the two lines share one status slot.

## 1.3.19

- Show the local completion time in the TPS notification after the assistant fully settles.

## 1.3.15

- Pin development SDKs to Pi 1.0.0 while retaining host-owned wildcard peers.
- Exercise actual SDK and bundled host lifecycle, identity, native nested validation/loadouts, reload and shutdown offline.
- Verify persisted telemetry for each actual fake-provider turn.

## 1.3.14

- Validate against Pi 0.99.0, including an offline real-host package-loading probe.
- Declare imported host packages as wildcard peers and pin development dependencies to Pi 0.99.0.
