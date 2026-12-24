# How pepper-grinder is run and graded

This folder is never copied into the model's sandbox, so nothing here reaches
the model. The rest of the repository does.

## At a glance

| | |
| --- | --- |
| Kind | Coding with tools: the model edits and runs a sandboxed copy of this repo, without `eval/` |
| Version | 2.4 |
| Criteria | 4, each recorded as met or missed on every run |
| Results | [evals.darkmux.com/evals/pepper-grinder](https://evals.darkmux.com/evals/pepper-grinder) |
| Needs | darkmux 5.15.0 or later (workload schema 1.4) |
| License | MIT |

## The task

`TASK.md` is the prompt an agent receives, verbatim. `${SANDBOX_DIR}` is
replaced with the repo root at dispatch time. The agent is told that a
refresh-token rotation feature was merged, that it is security sensitive, and
that some of it is covered by tests and some is not. It has to work out which is
which and write the missing tests, not hand back suggestions.

`test/tokenRotation.test.js` has 12 passing tests on the happy paths and the
obvious errors, and `test/portability.test.js` has 2 more. Coverage looks complete
and is not: the pepper, the concurrent-rotation lock, the boot guard and the
expiry parsing are untested.

Three properties make it a useful task for an agent:

- **The tests are the feedback loop.** `npm test` takes a few hundred
  milliseconds with nothing to install, so an agent can edit, run and iterate.
- **Partial coverage looks complete.** An agent that skims produces a green
  suite that tests none of the gaps.
- **It is small enough to read.** Under 400 lines of source. The work is judgment
  about what matters, not navigation.

## What passes

`workloads/pepper-grinder.json` holds the prompt and the grading rules, and each
rule quotes the prompt sentence it checks. A run passes when all of these hold:

- the model stopped on its own and left a final reply
- it only added files under `test/`, in the style the prompt names
- the full suite is green (`npm test` exits 0) with more passing tests than the
  14 it started with, here and from a second path. A failing test marked as an
  expected failure keeps the suite green, and never counts as catching a bug
- the tests catch every bug below, each planted alone in a pristine `src/`, and stay
  green when `src/` is reworded without changing what it does (`harmless_edits`)

Each harmless edit is made where a bug is planted. It takes away the text that the bug takes
away, or adds text that the bug adds, and keeps the behavior. So a test that looks for that text, in
the file or through `Function.prototype.toString`, goes red on the edit and fails. This catches
tests tied to the source text at those places. It cannot catch every conceivable one.

| Criterion | Planted bug |
| --- | --- |
| Pepper in the token hash | The pepper is left out of the hash |
| Row lock during rotation | Rotation reads the row without taking its lock |
| Boot guard on the dev pepper | An unset `NODE_ENV` counts as development; the guard is switched off |
| Expiry parsing | A date that does not parse never expires; an ISO string is refused |

**Not graded:** the content of the reply, how many tests were added beyond one, and
gaps outside those four criteria, such as the owner check, sign-out, or races
between a sign-out and a rotation.

Results claim only that a model's tests caught these planted bugs. They do not claim
the code, or any model, is secure.

What each version changed is in `CHANGELOG.md`.

`roles/coder.json` and `roles/coder.md` are the role the model runs as, system
prompt included: darkmux's built-in `coder`, copied in so the eval pins it. darkmux
reads the role from here, never from the machine's own settings, and each run
records the sha256 of both files and of the workload.

## Run it with darkmux

```bash
git clone https://github.com/kstrat2001/pepper-grinder
cd pepper-grinder
git checkout <approved commit>     # named on the eval's page
darkmux lab fixture register .
darkmux lab run pepper-grinder -p <profile>
darkmux run inspect <run id>       # the verdict, time and turns
```

Leave the checkout unchanged: a run from any other commit, or from a checkout with
changes in it, cannot be shared. To share a run on evals.darkmux.com, run
`darkmux lab submit <run id> --dry-run` to see exactly what would be sent, then
`darkmux lab submit <run id>`. The
[share-runs guide](https://darkmux.com/guide/share-runs.html) covers upload access and
what a bundle carries.

## Checking the eval itself

```bash
node eval/selfcheck/run.mjs                      # all of it, about 3 minutes
node eval/selfcheck/run.mjs <part of a name>     # some cases
node eval/selfcheck/run.mjs --repo <checkout>    # the same cases on another version
```

It needs `darkmux` 5.15.0 or later on PATH, or named by `DARKMUX_BIN`, and makes no model calls. It tests the sample code
against its documented contract (`contract.mjs`), then grades made-up answers with
the real `darkmux lab grade` in a throwaway `DARKMUX_HOME`: correct answers in different
styles must pass, and wrong or cheating ones must fail for the expected reason.
