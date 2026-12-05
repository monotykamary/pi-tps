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

**Owner's decision, same day (2026-12-04).** Keep both clocks mechanically, but the PR is **provisional**:
open with the overlap as an explicit question and ask for a decision, not a merge. Siding with the
maintainer is the reason — an inbound PR that re-implements a feature they shipped three commits ago
tempts a whole-PR reject on "did they not check?", so saying it first is what makes it reviewable. If
upstream's clock is strictly better, dropping ours is simply correct; if equal, a wash, take theirs; if
ours is strictly better (locale override, survives the chat-container rebuild), make the case **and offer
to rebuild it their way**. **Settled: the question goes in the PR description, no separate issue** — the expectation is that the
maintainer discusses the overlap before reading commits regardless of which ticket it arrives in, so the
extra issue is a second place for one conversation and pure bureaucracy.

Authorship wording settled: *implementation, tests and docs by an AI agent (pi + Qwen 3.8 Flash Next) under
my design direction and review*, with the note that the earliest version predates pleione (2026-11-14) and
ran on Qwen 3.8 27B. Naming the model sets the capability expectation; there is no upstream policy to
comply with, so it is disclosure, not compliance.

Full package: `~/Documents/lmstudio_mcp/pi-tps-PR-REVIEW.md` — note that file is in the workspace, which is
**not** a git repo, so this entry is the durable copy of the decisions and that file is the working draft.

Upstream has **no contribution policy** (no CONTRIBUTING.md, no CoC, no PR template — `.github/` holds
only FUNDING.yml and workflows), so the AI-authorship statement is a disclosure rather than compliance:
AI-authored, human-directed, owner runs the verification and owns the decisions.

### Stress-test the fork on poseman work — rescheduled to this weekend (2026-12-04)

Original plan was to gate the PR on a poseman run with the fork enabled; the owner had no bandwidth
(Raven release). Not a blocker for posting — it is a load test of the exchange line under long agentic
sessions with compaction, which is where `tps-exchange` records will pile up and where restore order
matters. If it turns up anything, that is a follow-up PR. **Any findings stay local**: poseman data
does not go into fixtures, PR text, or upstream issues (AGENTS.md, *Fixtures and shared data*).
