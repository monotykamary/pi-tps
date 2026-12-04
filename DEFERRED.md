# Deferred TODOs — pi-tps

Fork of `@earendil-works/pi-tps` (upstream `monotykamary/pi-tps`) carrying the totals summary and
compaction reporting, validated against the Pi host. Convention: see `~/.pi/agent/AGENTS.md` →
"Deferred TODO lists".

---

## Open

### Post the pi-tps PR upstream — ready to review, two blockers found (filed 2026-12-04)

No time pressure (owner): the 15:00 target was only "the fork has run two weeks without trouble", and
today's additions have been live-tested too. Owner reviews before posting. Full package:
`~/Documents/lmstudio_mcp/pi-tps-PR-REVIEW.md` — commit table, evidence, schema note, authorship wording.

Two things to settle first, both found while preparing it:

- **`DEFERRED.md` is in the compare and must not go upstream.** Build the PR branch from upstream `main`
  and take only `extensions/pi-tps/`, `scripts/test-tui-compaction.mjs`, `README.md`, `CHANGELOG.md`,
  `.prettierignore`, `package.json`.
- **Upstream `0aa556c` shipped `done HH:MM` on `agent_settled`** — inline `toLocaleTimeString`, system
  locale, drawn rather than recorded. Same intent as our finish clock, so a rebase is required and a
  call on the double clock. Recommendation in the package: keep both (turn-level `done`, exchange-level
  `finished at`), disclose the overlap, let the maintainer merge the affordances if they want. The
  cheaper alternative — drop our clock stamping — surrenders the locale override and the restart
  survival, which are the parts worth reviewing.

Upstream has **no contribution policy** (no CONTRIBUTING.md, no CoC, no PR template — `.github/` holds
only FUNDING.yml and workflows), so the AI-authorship statement is a disclosure rather than compliance:
AI-authored, human-directed, owner runs the verification and owns the decisions.

### Stress-test the fork on poseman work — rescheduled to this weekend (2026-12-04)

Original plan was to gate the PR on a poseman run with the fork enabled; the owner had no bandwidth
(Raven release). Not a blocker for posting — it is a load test of the exchange line under long agentic
sessions with compaction, which is where `tps-exchange` records will pile up and where restore order
matters. If it turns up anything, that is a follow-up PR. **Any findings stay local**: poseman data
does not go into fixtures, PR text, or upstream issues (AGENTS.md, *Fixtures and shared data*).
