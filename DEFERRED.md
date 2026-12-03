# Deferred TODOs — pi-tps

Fork of `@earendil-works/pi-tps` (upstream `monotykamary/pi-tps`) carrying the totals summary and
compaction reporting, validated against the Pi host. Convention: see `~/.pi/agent/AGENTS.md` →
"Deferred TODO lists".

---

## Open

_None._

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
