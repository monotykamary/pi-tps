# Changelog

## Unreleased

- Add exchange-level summary: wall time, turn count, total tokens, stalls, and average TPS per completed agent run, shown when the agent settles and waits for user input. Aborted runs report their partial totals with an `aborted` marker.
- Add compaction stats notification: wall time, summarization token usage, and trigger reason. Compaction bypasses the agent loop, so it previously produced no telemetry.

## 1.3.15

- Pin development SDKs to Pi 1.0.0 while retaining host-owned wildcard peers.
- Exercise actual SDK and bundled host lifecycle, identity, native nested validation/loadouts, reload and shutdown offline.
- Verify persisted telemetry for each actual fake-provider turn.

## 1.3.14

- Validate against Pi 0.99.0, including an offline real-host package-loading probe.
- Declare imported host packages as wildcard peers and pin development dependencies to Pi 0.99.0.
