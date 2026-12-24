# Changelog

This file is under `eval/` because the rest of the repository is copied into the
model's sandbox.

## 2.4

Needs darkmux 5.15.0 or later. Results from earlier versions cannot be regraded to 2.4: the
prompt, the sample code and the files the model is given all changed. New runs are needed.

**What was wrong**

- *The sample code had bugs we did not plant (wrongly failed).* A model that tested for one ended with a
  failing test and was marked as failing. `exchange` rotated the token when the owner
  given was a string, 0, negative or NaN instead of answering `OWNER_MISMATCH`.
  `closeFamily` took no lock, so a sign-out during a rotation returned `true` and left the
  new token usable. A number in the future was accepted as an expiry. The dates in the
  rows the store handed out, and in the values returned to a caller, were shared with the
  table. A transaction that threw kept its writes.
- *The prompt did not say what to do about a real bug (wrongly failed).* It never said that the suite must
  end green, though a red suite failed the run. Models that marked such a test `todo`,
  which keeps `npm test` green, were still marked as failing, because darkmux counted a
  failing `todo` test as a failure. The published run
  [qRGJ1g3IGpmg](https://evals.darkmux.com/runs/qRGJ1g3IGpmg) (Claude Haiku) was wrongly
  marked as failing this way: with those tests left out it meets all four criteria.
- *Extending an import line in the existing test file failed the run (wrongly failed).* The prompt only
  said not to modify existing tests. The runs we have that did this also missed a
  criterion, so no verdict is known to have changed.
- *The row lock did not matter (wrongly failed).* A store-wide lock already kept rotations apart, so a
  concurrency test stayed green with the row lock removed. The criterion promised that
  test would fail. The planted bug was a different one: reading the row before locking it.
- *The expiry criterion left out half of what it checked:* that a future ISO string is
  accepted.
- *The README, which the model is given, named three of the four gaps.* A model that
  opened it had help that others did not. This may have let runs pass that would not have
  otherwise; how many is not known.
- *Tests that compare the source text with its whitespace removed passed (wrongly passed).* No
  run is known to have done this.

**What changed**

- The sample code keeps its documented contract, and `eval/selfcheck/contract.mjs` tests it.
- Transactions overlap as they do in a database, and only the row lock keeps two rotations
  of one token apart. The planted bug now removes that lock.
- The suite must stay green on six edits that reword `src/` where the bugs are planted and
  change no behavior. Tests tied to the source text there fail; it cannot catch every one.
- The prompt says to leave the full suite passing, how to report a real bug, and to add
  tests in a new file and leave the existing test files alone.
- The descriptions of the row lock, boot guard and expiry criteria say what is checked.
- Notes about the task and its grading moved from `README.md` to `eval/README.md`, and a
  comment naming a missing test is gone from `test/tokenRotation.test.js`.
- `node eval/selfcheck/run.mjs` checks the eval itself.

**Still open**

- The suite is run once without a planted bug, so an unreliable test can pass.
