// An in-memory table standing in for a database. It models only the two
// things the token module relies on: transactions, and a lock on a single row.
//
// The module's correctness depends on the order in which writes become
// visible, not on any storage engine, so a real database would add setup and
// nothing else. As with a database, every call on a transaction's handle is
// asynchronous, so transactions overlap: only a row lock keeps two of them
// from reading the same row before either has written to it.

import { isDate } from "node:util/types";

const copyValue = (value) => (isDate(value) ? new Date(value) : value);

const copyRow = (row) =>
  Object.fromEntries(Object.entries(row).map(([key, value]) => [key, copyValue(value)]));

class Lock {
  #held = false;
  #waiters = [];

  async acquire() {
    if (!this.#held) {
      this.#held = true;
      return;
    }
    await new Promise((resolve) => this.#waiters.push(resolve));
  }

  release() {
    const next = this.#waiters.shift();
    if (next) next();
    else this.#held = false;
  }
}

function insertInto(rows, row) {
  rows.push(
    copyRow({
      digest: row.digest,
      familyId: row.familyId,
      ownerId: row.ownerId,
      expiry: row.expiry,
      retiredAt: row.retiredAt ?? null,
      familyClosedAt: row.familyClosedAt ?? null,
      successorDigest: row.successorDigest ?? null,
    }),
  );
}

function updateWhere(rows, matches, patch) {
  const matched = rows.filter(matches);
  for (const row of matched) Object.assign(row, copyRow(patch));
  return matched.length;
}

function findIn(rows, digest) {
  const row = rows.find((r) => r.digest === digest);
  return row ? copyRow(row) : null;
}

export class TokenStore {
  #rows = [];
  #locks = new Map();

  /** Snapshot of all rows for tests; copies, so the table cannot be edited through it. */
  all() {
    return this.#rows.map(copyRow);
  }

  insert(row) {
    insertInto(this.#rows, row);
  }

  findByDigest(digest) {
    return findIn(this.#rows, digest);
  }

  updateByDigest(digest, patch) {
    return updateWhere(this.#rows, (r) => r.digest === digest, patch);
  }

  updateByFamily(familyId, patch) {
    return updateWhere(this.#rows, (r) => r.familyId === familyId, patch);
  }

  /**
   * Calls `fn` with a handle for one transaction. The handle offers the
   * store's read and write methods, all of them asynchronous, plus
   * `lockByDigest`.
   *
   * A transaction sees its own writes at once. Everyone else sees them
   * together when `fn` finishes, or never if it throws.
   *
   * `lockByDigest` returns the row, once no other transaction holds the lock
   * on it. The lock covers the rest of the row's family too, because closing a
   * family writes to all of its rows. It is held until the transaction ends.
   */
  async transaction(fn) {
    const held = new Set();
    const writes = [];
    const visible = () => {
      const rows = this.all();
      for (const write of writes) write(rows);
      return rows;
    };
    const apply = (write) => {
      const result = write(visible());
      writes.push(write);
      return result;
    };

    const findByDigest = async (digest) => findIn(visible(), digest);
    const handle = {
      findByDigest,
      lockByDigest: async (digest) => {
        const row = await findByDigest(digest);
        if (!row) return null;
        const lock = this.#lockFor(row.familyId);
        if (!held.has(lock)) {
          await lock.acquire();
          held.add(lock);
        }
        return findByDigest(digest);
      },
      insert: async (row) => {
        const copy = copyRow(row);
        apply((rows) => insertInto(rows, copy));
      },
      updateByDigest: async (digest, patch) => {
        const copy = copyRow(patch);
        return apply((rows) => updateWhere(rows, (r) => r.digest === digest, copy));
      },
      updateByFamily: async (familyId, patch) => {
        const copy = copyRow(patch);
        return apply((rows) => updateWhere(rows, (r) => r.familyId === familyId, copy));
      },
    };

    try {
      const result = await fn(handle);
      for (const write of writes) write(this.#rows);
      return result;
    } finally {
      for (const lock of held) lock.release();
    }
  }

  #lockFor(familyId) {
    let lock = this.#locks.get(familyId);
    if (!lock) {
      lock = new Lock();
      this.#locks.set(familyId, lock);
    }
    return lock;
  }
}
