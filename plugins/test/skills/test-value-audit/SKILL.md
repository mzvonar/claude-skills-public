---
name: test-value-audit
description: >
  Cut a slow CI pipeline down and clear out the tests that do not earn their CI minutes, across every
  tier at once. Measures where the pipeline's time goes (job and step timings, runner CPUs, worker
  counts) and ranks the structural levers before any pruning. Surveys the suite for low-value tests:
  pins of config values, flags and defaults ("not switched back" tests), dev-tooling tests in the
  default tiers, exact copy of non-critical text, one behaviour tested at two layers, and skips that
  can never run. Proposes each cut for the owner's ruling, applies it with before/after counts, and
  changes the repo's guidelines and reviewer prompts so the same tests do not creep back. Use when
  the user says "CI takes too long", "halve the pipeline", "find meaningless / low-value tests",
  "tests that only pin config", "clean up the test suite", or "stop agents adding pointless tests".
  For a deep per-tier duration audit use /test:test-unit-audit, /test:test-integration-audit or
  /test:test-e2e-audit.
---

# Test value audit: does each test earn its CI minutes?

A test earns its place by failing when something that ships breaks. Many suites carry a layer of
tests that cannot: they restate a value from the file they read, guard a developer's own tooling, or
check one thing twice. They cost minutes on every run and slow every change that touches the value
they pin.

This skill comes from one real cleanup: a 59-minute single-job pipeline went to 17 minutes for about
the same billed minutes, and about 300 tests were deleted, merged or moved out of the default runs.
**The order of the levers matters more than any single cut.** In that run, deleting every low-value
test saved about 2 minutes. Running the tests on both of the runner's CPUs and splitting the one job
into parallel jobs saved about 40. Measure first, so that pruning is sold for what it is worth:
cleaner signal and less friction, rarely the speed-up.

## Before you begin: is this session reading the CURRENT skill text?

```bash
bash "${CLAUDE_PLUGIN_ROOT}/scripts/plugin-freshness.sh" "${CLAUDE_PLUGIN_ROOT}"
```

Local, no network, and **silent** unless something is wrong. Exit **3**: this session is serving
an older cached copy of THIS plugin than the one installed; a session pins its version at the first
call and never moves. Put it to the user (`AskUserQuestion`): reload (`/reload-plugins`) and re-run,
or carry on knowingly. If you already put this question for this plugin in this session, just note
it and carry on; the check is stateless and will keep reporting. Exit **2**: could not determine,
which is not a pass. Exit **4**, or `No such file` / exit **127**: this call is wired wrong and
checked nothing; report it. Why: `docs/conventions.md` in `mzvonar/claude-skills-public`.

## The ground rules

- **Nothing is deleted on your own judgement.** You survey and propose; the owner rules per
  category, and their ruling is the scope. A test the owner asked for in the past may look
  pointless and still be wanted.
- **Every number you report comes from a tool**: CI's own timings, `nproc` printed in a CI step,
  the runner's test counts. An estimate is labelled as one, with what it was derived from.
- **Report wall time and billed minutes separately.** Parallel jobs cut the wait while each extra
  job pays its own checkout, install and per-minute rounding. A user who pays for minutes needs to
  see both.
- **A deletion is a sweep.** Grep the deleted file's path across docs, decision records, backlog
  notes and other tests' comments, and fix what referred to it in the same change.

## Phase 1: measure the pipeline

1. **Read the last few runs.** On GitHub: `gh run list --workflow <ci file> --limit 10`, then
   `gh run view <id> --json jobs` for each job's and step's start and end. On GitLab:
   `glab ci view` or the pipelines API. Tabulate per step: duration, and whether it can run beside
   the others.
2. **Find the CPU count the runner really has.** Do not reason about it from a plan name: print it
   (`nproc` in a step, or read it from a step's log if one already prints it). A private
   repository's standard GitHub runner had 2 CPUs where public repositories get 4.
3. **Check each test runner's worker count against those CPUs.** Vitest defaults to
   `availableParallelism() - 1` workers and Jest to cores minus one, so on 2 CPUs they run **one**
   file at a time. The tell: the runner's reported wall time is close to the sum of its phases
   (Vitest prints `Duration` with `import`, `tests`, `environment` beside it). Playwright's
   `workers` and the e2e server's own CPU share are the same question.
4. **Look for work done twice, or for nothing, on the slowest path.** Read the full logs of the
   slowest job, not only the step timings:
   - **A build that repeats a check an earlier step ran.** `next build` runs its own TypeScript
     check (`Running TypeScript … Finished TypeScript in 43s`) after a typecheck step already did;
     other frameworks lint or typecheck inside the build the same way. Turn the repeat off in CI only,
     after checking the earlier step covers every file the build's check does.
   - **A cache step that never hits.** A cache restore and save costs seconds on every run; read
     whether the tool behind it reads that directory at all (a bundler whose build cache sits behind a
     flag that is off, a key that changes on every commit). Fix the key or flag, or drop the step.
   - **Retries.** Count them per test from the reporter (Playwright's `flaky` count and its retry
     lines). A serial block (`describe.configure({ mode: "serial" })`) re-runs every test in it when
     one flakes, so one unstable test can be most of a run's retries. Name the test; fixing or
     isolating it is cheaper than the retries.
5. **Rank the levers by measured or derived minutes**, most first. The usual ones:

   | Lever | What it buys | What it costs |
   | --- | --- | --- |
   | Workers matched to the runner (`--maxWorkers=<cpus>` on the CI command line only) | often a third off each Vitest/Jest step | nothing, when tests are isolated; a flake that depended on running alone shows up |
   | One job split into parallel jobs (static + unit, integration, build + e2e) | wall time becomes the slowest job instead of the sum | each job's setup (about 1.5–3 min) is billed again, and **fail-fast is lost**: in one job a red unit test stops integration and e2e before they are paid for, in parallel jobs they run to the end. A `needs:` on the cheap static job keeps that much |
   | A long step sharded across jobs (`--shard=i/n`) | the step's wall time divided by n | the setup again per shard, and a check that every file runs exactly once |
   | A tier that runs only when its paths change (the dev tooling's tests) | that tier's minutes on most runs | a source change can break the tier unseen until its paths change |
   | Work done twice or for nothing (step 4) | seconds to a minute each, often on the slowest path | a check that the remaining step still covers what the removed one did |
   | Pruning low-value tests | per test file, the runner's fixed per-file cost (import, environment) | the review time to rule on each |

6. **Bring this to the user before changing anything:** the timing table, the cause of the slowest
   steps, and the ranked levers with their estimated saving. Ask which to do. Caching or warm-up jobs
   that spend minutes to save minutes are the user's call. Propose them, never add them unasked.

## Phase 2: survey the suite for low-value tests

Fan the survey out to read-only subagents (one per category below, or one per top-level test
directory on a big suite). Give each the category definitions and the keep list verbatim, and ask
for `file:line`, the category, what the test asserts in one line, the proposed action
(delete / move / merge / keep) and why. A subagent's "this pins a default" is a claim: open the test
and the file it reads before you list it.

### The five categories

1. **Pins of a config value, flag or default the owner set.** A test whose only assertion restates
   a literal from the file it reads: an env schema default, a timeout in a workflow file, a version
   string, a flag that must stay off. The worst kind is the "not switched back" pin, written when
   the owner asked for a value to be changed. It protects nothing and blocks the owner's next change.
   - **Keep, as behaviour, not a pin:** a **boot refusal** (the app refuses to start on a bad
     value); a default that **moves money, touches security or changes production builds**, kept
     with a comment saying why; and a **fail-open CI gate**, meaning a gate whose mistake silently
     skips tests while CI stays green (a job gated on the wrong condition, a job missing from the
     final check's dependencies, a shard split that drops or doubles files).
   - Drilling a hardcoded value out into config is behaviour too: that test stays, with a value the
     old hardcoded version would have got wrong.
2. **Development tooling in the default tiers.** Tests that can fail only when a developer's own
   tooling breaks: editor or agent hooks, machine locks, dev-box provisioning, local scripts,
   generators of files nobody ships. Move them to a separate tier (`*.tooling.test.*` with its own
   runner config and script) that runs when the tooling's paths change, not on every run.
   - **Not tooling:** a script whose output ships (a generator of committed assets is tested against
     the source it draws from), and a ratchet that reads app source to enforce a project rule.
     Those stay in the default tiers.
3. **Exact copy of non-critical text.** Assertions on a label, a heading or a button's words, so a
   copy edit breaks a test. Assert instead that the translation key resolves, or select by
   `data-testid`. **Keep exact:** legal text, prices, consent wording, structured data for search
   engines.
4. **One behaviour at two layers.** Most often an e2e test looping one check over many pages that a
   unit test already covers (the same 404 handling, the same header link, the same meta tags on
   every page). Test at the lowest layer that can see it. E2E keeps one representative page per
   layout, for what needs a real browser.
5. **Tests that cannot fail.** A committed `skip`, a suite gated on a mode no CI run sets, a "test"
   that is really a dump script. A skipped test rots against the schema while passing type checks.
   Fix it or delete it; one skip is kept only with a backlog item saying when it runs again.

Also note **many tiny files of one kind** (fourteen files each checking one set of translation
keys): every file pays the runner's fixed cost, so merge them into one, keeping every assertion.

**Slow but valuable is not low value.** A test that guards real behaviour and is merely slow (a real
PDF rendered in every case, a module graph reloaded to flip one flag, a real sleep, every case run
twice) is made faster, never proposed for deletion. List it apart, with its measured time, and
hand the work to the per-tier audits (/test:test-unit-audit, /test:test-integration-audit,
/test:test-e2e-audit), which measure before and after.

### The keep list

Never propose deleting a ratchet that guards a real project rule (tenant isolation, a banned
pattern, the single writer of a table, an error-reporting contract), a regression test named after
an incident, or a security test, even when it reads like a pin. If one looks redundant, list it
under "ask" with the reason.

### The proposal

Bring the survey to the user grouped by category: a count, the CI minutes it saves (usually small;
say so), three or four named examples, and the exceptions you kept. The slow-but-valuable list
goes beside it as a follow-up, not a ruling. Ask for a ruling per category
(`AskUserQuestion` takes up to four at once): delete, move or merge as proposed; keep; or decide
item by item.

## Phase 3: apply the rulings

Work on a branch, in commits a reviewer can follow: structure first, then each category.

- **CI structure.**
  - A final aggregate job needs every work job and fails when any failed or was cancelled. A job
    skipped by its gate counts as passed.
  - Gates read the changed files once in a first job and pass flags on as outputs.
  - **Test the gates that fail open**, the way you would test production code: each job is gated on
    the right flag, every work job is in the aggregate's needs, and the shards together run every
    file exactly once. A gate that skips silently is the one bug CI cannot report.
- **The tooling tier.** A runner config that includes only `*.tooling.test.*`, excluded from the
  default configs; a script to run it; a CI job gated on the tooling's paths. List the paths in one
  place, and have the gate's test read that list.
- **Deletions and merges.** Keep every assertion a merge carries. Before deleting a skipped suite,
  check whether any other test covers what it was written for; if nothing does, say so in the
  proposal rather than after.
- **Counts before and after, from the tools:** test files and tests per tier from the runner's
  summary, e2e tests from `--list`. They go in the PR description.
- **The sweep.** Grep every deleted or renamed path across the repo. Decision records, wiki pages,
  backlog notes and other tests' headers that cite a removed test now point at nothing.
- **Decision record.** A pipeline restructure is a significant decision: write the repo's decision
  record (ADR or equivalent) with the measured before, the expected after, and the trade-offs
  (billed minutes, the tooling tier's blind spot).

## Phase 4: measure after

The first CI run on the new pipeline is the measurement. Report its wall time and billed minutes
beside the before, per job, and any test that newly flaked under parallel workers. A flake that
appears only now ran alone before: fix it if the cause is clear, otherwise record it, and do not
re-run it green and call it fixed.

## Phase 5: stop the creep

The tests you just removed were written by someone following the repo's rules, often an agent
following them literally. Find the rule that produced each category and narrow it, or the next
change brings them back.

1. **Find the guideline files:** `CLAUDE.md`, `AGENTS.md`, the test-writing guide or skill, the e2e
   guide, the reviewer agent prompts, the review checklist. Grep them for the rules that ask for
   tests: "name the test that would fail if reverted", "every change needs a test", "invert a guard
   test, never delete it".
2. **Narrow those rules to behaviour.** A config value, flag or default the owner set needs no test,
   with the three exceptions from category 1 written **in the same sentence as the rule**. A rule
   whose exception lives elsewhere gets applied without it. In the real cleanup, the first draft
   banned every test of CI structure and so contradicted the fail-open gate test kept the same day.
   The owner ruled the gate tests stay; the wording was then fixed in five places.
3. **Add a "What not to test" table** to the test-writing guide: the five categories, each with
   what to do instead and its exceptions.
4. **Tell the reviewers:** never ask for a test that pins a config value, a default, non-critical
   copy or a workflow's structure (fail-open gates aside), and flag such a test in a diff as Low,
   "low-value test", the way they flag a missing one.
5. If the repo has a guideline-update workflow (`/workflow:update-guidelines`), use it: it keeps an
   index file inside its budget and finds the other skills that write tests.

## Report

End with one short message: before and after wall time and billed minutes, test counts per tier,
what each category came to, what the owner kept and why, the guideline files changed, and anything
left open (a flake not fixed, a cache job declined, a backlog item filed).

## Configuration

Optional, in `.claude/claude-skills.json` under `test-value-audit`. Every key has a working default.

| Key | Default | Meaning |
| --- | --- | --- |
| `ciWorkflow` | the workflow that runs on pull requests (`.github/workflows/*.yml`, `.gitlab-ci.yml`) | The pipeline file to measure and restructure. |
| `keep` | `[]` | Globs of tests never proposed for deletion, beside the built-in keep list. |
| `guidelineFiles` | `CLAUDE.md`, `AGENTS.md`, and the skills and agent prompts that mention writing or reviewing tests | Where Phase 5 looks for the rules that produce low-value tests. |
