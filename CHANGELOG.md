# Changelog

## Unreleased

- Add exchange-level summary: wall time, turn count, total tokens, stalls, and average TPS per completed agent run, shown when the agent settles and waits for user input.
- Add compaction stats notification: wall time, summarization token usage, and trigger reason. Compaction bypasses the agent loop, so it previously produced no telemetry.
- Add a completion clock to both summary lines (`finished at 14:23` / `aborted at 14:23`, and `at 14:23` on the compaction line), so a wall time read later still has a reference point for how long ago the run stopped.
- The clock follows the runtime locale (12-hour `2:23 PM` vs 24-hour `14:23`), with `PI_TPS_CLOCK=12|24` as an override. Note that `Intl` reads `LC_ALL`/`LANG`, not `LC_TIME`, so a box with `LANG=en_US.UTF-8` gets the 12-hour clock regardless of its other `LC_*` settings.
- Add a `+compact` segment to the exchange line, reporting the token cost of compaction passes that ran inside the run as their own field instead of folding them into `in`/`out`.
- Fix: the compaction notification never reached the screen. `ui.notify` appends a status line to the TUI chat container, and pi clears and re-renders that container between the `session_compact` event and its own `compaction_end` — the line was drawn and erased in the same task. It is now deferred one macrotask, landing after the rebuild. Pinned by a new headless real-host check, `npm run test:tui` (`scripts/test-tui-compaction.mjs`), which drives the actual `InteractiveMode` over an injected terminal and asserts the line survives.
- An Esc that lands before the first turn completes now leaves a line (`exchange: aborted after 3.2s · at 11:47`). Turns enter the exchange accumulator at `turn_end`, so an interrupted first turn contributes none, and the zero-turn aggregate composed to nothing — no line, no record, no sign the run had been aborted at all. Segments with no referent are dropped rather than printed as `0 turns · in 0 · out 0 · TPS —`: what happened is the abort and the wait, so the line keeps the wall time and a bare `at` clock, the same bare `at` the compaction line uses where there is likewise no run to call finished.
- Single-turn exchanges now get the summary line too (`exchange: 1 turn · … · finished at 14:23`). It was suppressed on the assumption that the per-turn line already covered them, which assumed the two lines sit side by side: `ui.notify(…, 'info')` reaches `showStatus()`, which **replaces the current status line in place** while it is still the last thing in the chat container, so the aggregate overwrites the final turn readout instead of duplicating it. Suppressing it left a short run with no completion record at all — and an Esc'd single-turn run with no `aborted` marker anywhere, since that marker exists only in the aggregate. Earlier turns keep their own lines because new output lands between them, which is the observation that pinned the mechanism down.
- Fix: the exchange summary line — and its `finished at` — vanished on resume. It was only ever _notified_, never recorded, and `ui.notify` draws into a chat container pi rebuilds from session entries, so rehydration had nothing to restore and fell back to the last _turn_ line. A settled exchange now appends a `tps-exchange` aggregate record (`turnCount`, token totals, `activeStreamMs`, stalls, `wallMs`, `aborted`, compaction fold, `finishedAtMs`) and restore recomposes it through the same renderer, so the restored line matches the live one byte for byte — pinned by a two-process round-trip test. The composer is now `foldExchange` + `composeExchangeFromAggregate`, with `composeExchangeString` kept as the (turns, opts) seam. The epoch time is stored, never a formatted string, so a resumed session renders the clock in its own format.
- Coexists with the per-turn `done` completion clock added in 1.3.19 rather than replacing it: both handlers bind `agent_settled`, so a settle draws the turn-level `done 14:03` and the exchange-level `finished at 14:03`. Which surface should own the completion time is raised in the PR description; the 1.3.19 code is untouched here on purpose.

## 1.3.19

- Show the local completion time in the TPS notification after the assistant fully settles.

## 1.3.15

- Pin development SDKs to Pi 1.0.0 while retaining host-owned wildcard peers.
- Exercise actual SDK and bundled host lifecycle, identity, native nested validation/loadouts, reload and shutdown offline.
- Verify persisted telemetry for each actual fake-provider turn.

## 1.3.14

- Validate against Pi 0.99.0, including an offline real-host package-loading probe.
- Declare imported host packages as wildcard peers and pin development dependencies to Pi 0.99.0.
