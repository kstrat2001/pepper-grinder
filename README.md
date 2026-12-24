# pepper-grinder

Refresh-token rotation with reuse detection: a small token module that hands
out single-use tokens and closes a whole chain when a used one comes back.

It is a sample, not a library: do not use it for production authentication. No
database, no network, no build step and no dependencies.

## What the code does

- Tokens are stored as `SHA-256(secret + pepper)`. The pepper is a
  per-environment secret kept out of the store, so checking a guessed token
  against a copy of the token table also requires the pepper.
- Rotation issues a successor, marks the predecessor revoked, and links them
  by hash within one `familyId` chain.
- Presenting an already-rotated token is treated as reuse and revokes the
  entire chain: the presenter is either the real client replaying or an
  attacker with a stolen copy, and there is no way to tell which.
- Rotation takes a write lock on the token's row, so two concurrent rotations
  of the same token run one after the other rather than both writing a
  successor. The lock covers the rest of the row's chain, and a sign-out takes
  it too.
- When the caller names an owner, a token that belongs to anyone else is
  refused.
- A boot guard refuses to start outside development while the committed
  placeholder pepper is still in effect. It fails closed on an unset
  `NODE_ENV`.
- An expiry that is absent, null, unparseable or not a date is treated as
  expired. A `Date` and a date string are both dates; a number is not.

These are the standard behaviors of the OAuth refresh-token rotation pattern
(see the IETF OAuth 2.0 Security Best Current Practice, RFC 9700).

## Layout

```
src/config.js           pepper + lifetime configuration
src/store.js            in-memory rows, transactions, per-row locks
src/tokenRotation.js    opening, exchanging and closing token families
test/                   the suite
```

`src/store.js` is not a database. It models the two behaviors the module
depends on: transactions, and a write lock on a row.

## Running

```bash
npm test          # Node 18 or newer, no install step
```

`test/portability.test.js` checks the other test files for absolute paths and
for spawning a bare `node`, so the suite runs the same on any machine.

## Used as an eval

This repository is also a darkmux eval for coding agents: `TASK.md` is the
prompt, and `eval/README.md` says how to run it. Results are on
[evals.darkmux.com](https://evals.darkmux.com/evals/pepper-grinder).

## License

MIT. See `LICENSE`.
