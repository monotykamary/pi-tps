# Deferred TODOs — pi-tps

Fork of `@earendil-works/pi-tps` (upstream `monotykamary/pi-tps`) carrying the totals summary and
compaction reporting, validated against the Pi host. Convention: see `~/.pi/agent/AGENTS.md` →
"Deferred TODO lists".

---

## Open

### Post the pi-tps PR upstream at ~15:00 today (filed 2026-12-04)

Three commits sit on `feat/exchange-stats`, all correctness, all verified live on host 1.8.0 today:
`fc1726c` persist the aggregate so its `finished at` survives a restart; `6b87cc3` draw the line for
single-turn exchanges too (the two lines share one `showStatus` slot, so nothing duplicates); `0958b97`
report a run interrupted before its first turn ended (`exchange: aborted after 3.2s · at 11:47`).
Live results: one-turn line renders singular with the clock; a restart restored the newest record
byte-for-byte; Esc mid-thinking produced the abort line alongside pi's own "Operation aborted". and is being exercised by real use through this afternoon.
**Gate:** the exchange line behaves, and a restart brings it back with its clock. Then draft and post
the PR against `monotykamary/pi-tps`. Name in the description that it adds a **second custom entry
type** to session files — `'tps-exchange'` — so anything enumerating custom types sees it (pi-tps's own
export command, pi-xray's readers); both handle unknown types generically today. If the turn-line clock
is added too (see chat, 2026-12-04), it ships as its **own commit** so upstream can take or drop the
cosmetic change without unwinding the fix. Remove this item once posted.

---

## Resolved findings (kept because the next reader may re-open the question)

**"The compaction line never appears" — closed 2026-12-03.** The item filed 2026-12-02 listed three
suspects (event name, silent failure path, boundary timing). All three are wrong. A real-host probe
showed `session_before_compact` → `session_compact` both fire, `usage` present on the entry, no
handler error; the extension produced the line every time. The cause was display lifecycle:
`ctx.ui.notify(msg, 'info')` is `showStatus()`, a line appended to the TUI chat container, and pi
clears and re-renders that container between `session_compact` and its own `compaction_end`. Drawing
and erasure happened in one task. Fixed by deferring the notification one macrotask; pinned by
`npm run test:tui`; the full mechanism is written into that script's header comment, which is
where it stays maintainable — a comment that has to be re-verified every release is worth more than
prose about one.
