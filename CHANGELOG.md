# Changelog

## Unreleased

- Add exchange-level summary: wall time, turn count, total tokens, stalls, and average TPS per completed agent run, shown when the agent settles and waits for user input.
- Add compaction stats notification: wall time, summarization token usage, and trigger reason. Compaction bypasses the agent loop, so it previously produced no telemetry.
- Add a completion clock to both summary lines (`finished at 14:23` / `aborted at 14:23`, and `at 14:23` on the compaction line), so a wall time read later still has a reference point for how long ago the run stopped.
- Fix: the compaction notification never reached the screen. `ui.notify` appends a status line to the TUI chat container, and pi clears and re-renders that container between the `session_compact` event and its own `compaction_end` — the line was drawn and erased in the same task. It is now deferred one macrotask, landing after the rebuild. Pinned by a new headless real-host check, `npm run test:tui` (`scripts/test-tui-compaction.mjs`), which drives the actual `InteractiveMode` over an injected terminal and asserts the line survives.

## 1.3.15

- Pin development SDKs to Pi 1.0.0 while retaining host-owned wildcard peers.
- Exercise actual SDK and bundled host lifecycle, identity, native nested validation/loadouts, reload and shutdown offline.
- Verify persisted telemetry for each actual fake-provider turn.

## 1.3.14

- Validate against Pi 0.99.0, including an offline real-host package-loading probe.
- Declare imported host packages as wildcard peers and pin development dependencies to Pi 0.99.0.
