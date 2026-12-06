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

### The PR needs a short, friendly opener — and should go out as a draft (2026-12-06, owner feedback on the body)

Owner's first read: *"Very detailed. We'll need a short, friendly opener message before going into that much
detail — we don't know if this author uses AI coding agents or writes everything manually. With the new
files, there's quite a lot to review — and a conscientious author won't skip those in a first review. If they
don't use AI, it's a lot to read."* Consequences: send `--draft`; ~12 lines of opener naming the two questions
and offering the split-or-rebuild **before** anyone reads 1 700 lines; a ten-minute reading path that says
which two files to skip. Proposed text in `lmstudio_mcp/pi-tps-OPENER-DRAFT.md`, left as a separate file only because folding it in
is two minutes' work better done once the opener's wording is settled.

### My own merge dropped `DEFERRED.md`, and my verification could not have seen it (2026-12-06)

`3d4828d` tracked this file; the merge `a716ff2` does not. Restored from `3d4828d` the same evening.

**Why the gate missed it:** the check I ran was *"the diff vs upstream contains no `DEFERRED.md`"* — which is
the outcome I wanted. A destroyed file and a correctly-absent one produce identical results. A test written
around the desired answer cannot distinguish success from amputation.

**Consequence, general:** where a check's pass condition is *"X is absent"*, pair it with an assertion that
what should still be present is present — here, `git ls-tree HEAD -- DEFERRED.md` beside "no `DEFERRED.md` in
the PR diff". One line, and it is the difference between a clean branch and a quietly shortened one.

The *mechanism* of the drop is unidentified: the conflict resolution touched `index.ts` and
`package-lock.json`, and nothing there explains this. Not chased tonight — the file is restored and the PR is
a draft — but if a second merge drops a file, that is the moment to bisect the resolution recipe rather than
restore again.

### I attributed my own edit to the owner — and wrote the wrong why to disk (2026-12-06)

While reacting to the "very detailed" note I observed that `lmstudio_mcp/pi-tps-PR-BODY.md` had an
unfamiliar structure and a 03:18 local mtime, and stated that the owner had rewritten it. **False.** The
session file records the write as mine at 01:18:01 UTC — the same instant, local clock being UTC+2 — and the
structure is my own 01:18 draft. What was actually faulty: my post-compaction memory of what I had drafted.

Two things made it worse than a wrong guess, and both are the point of filing it:

1. The claim went into the entry above as a *reason* ("the owner edits the body directly, so don't write
   there"), which would have suppressed a legitimate edit for a reason that does not exist. A confabulated
   why is load-bearing precisely because it is written down.
2. My first probe for the write returned nothing, which read as evidence of absence. It was a broken probe:
   pi's session records carry assistant tool invocations as **`toolCall`** blocks with an **`arguments`**
   field, and I filtered on Anthropic's `tool_use`/`input`. A null result from an instrument whose shape was
   never checked is not a negative finding.

**Rule, general:** before attributing a file change to another actor, list the writes — grep the session
files for the path and print each `toolCall` with its timestamp, or grep the file's distinctive phrasing
across `~/.pi/agent/sessions/`. That is one command and it is the whole audit trail; guessing costs an
apology plus a corrected artifact. And when a probe comes back empty, check what the probe matches *before*
reporting what it did not find.
