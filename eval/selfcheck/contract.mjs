// The contract of the code under test, checked here and not in the tests the model is given.
import assert from "node:assert/strict";
import { beforeEach, describe, it } from "node:test";
import { pathToFileURL } from "node:url";

const load = (path) => import(pathToFileURL(`${process.env.EVAL_REPO}/${path}`));
const { TokenStore } = await load("src/store.js");
const { closeFamily, digestSecret, exchange, openFamily } = await load("src/tokenRotation.js");

const ticks = async (n) => {
  for (let i = 0; i < n; i += 1) await null;
};

let store;
beforeEach(() => {
  store = new TokenStore();
});

describe("owner", () => {
  for (const owner of ["2", "1", 0, -1, NaN, 2, {}]) {
    it(`given as ${typeof owner} ${String(owner)} is a mismatch, and the token still works`, async () => {
      const { secret } = await openFamily(store, 1);
      assert.equal((await exchange(store, secret, owner)).err?.code, "OWNER_MISMATCH");
      assert.ok((await exchange(store, secret, 1)).data);
    });
  }

  for (const owner of [undefined, null, 1]) {
    it(`${owner} is accepted for owner 1`, async () => {
      const { secret } = await openFamily(store, 1);
      assert.ok((await exchange(store, secret, owner)).data);
    });
  }
});

describe("expiry", () => {
  const exchangeWith = (expiry) => {
    store.insert({ digest: digestSecret("t"), familyId: "f", ownerId: 1, expiry });
    return exchange(store, "t");
  };
  const future = new Date(Date.now() + 60_000);

  for (const expiry of [undefined, null, "", "garbage", new Date(NaN), new Date(0), "2001-01-01", future.getTime(), [2999], {}, true]) {
    it(`${JSON.stringify(expiry)} (${typeof expiry}) counts as expired`, async () => {
      assert.equal((await exchangeWith(expiry)).err?.code, "EXPIRED_TOKEN");
    });
  }

  it("a future Date is accepted while a test has replaced the global Date", async () => {
    const RealDate = Date;
    globalThis.Date = class extends RealDate {};
    try {
      assert.ok((await exchangeWith(future)).data);
    } finally {
      globalThis.Date = RealDate;
    }
  });

  for (const expiry of [future, future.toISOString()]) {
    it(`a future ${typeof expiry} is accepted`, async () => assert.ok((await exchangeWith(expiry)).data));
  }
});

describe("store", () => {
  it("hands out rows whose dates cannot be used to edit the table", async () => {
    const opened = await openFamily(store, 1);
    opened.expiry.setTime(0);
    store.all()[0].expiry.setTime(0);
    store.findByDigest(digestSecret(opened.secret)).expiry.setTime(0);
    const next = await exchange(store, opened.secret);
    next.data?.expiry.setTime(0);
    assert.ok((await exchange(store, next.data?.secret)).data);
  });

  it("keeps none of the writes of a transaction that throws", async () => {
    const { secret } = await openFamily(store, 1);
    const before = store.all();
    await assert.rejects(
      store.transaction(async (trx) => {
        await trx.insert({ digest: "x", familyId: "f", ownerId: 1, expiry: new Date() });
        await trx.updateByDigest(digestSecret(secret), { retiredAt: new Date() });
        throw new Error("no");
      }),
      /no/,
    );
    assert.deepEqual(store.all(), before);
    assert.ok((await exchange(store, secret)).data, "its lock is free again");
  });

  it("shows a transaction its own writes, and others only once it is done", async () => {
    await store.transaction(async (trx) => {
      await trx.insert({ digest: "x", familyId: "f", ownerId: 1, expiry: new Date() });
      assert.ok(await trx.findByDigest("x"));
      assert.equal(await trx.updateByFamily("f", { familyClosedAt: new Date() }), 1);
      assert.equal(store.findByDigest("x"), null);
    });
    assert.ok(store.findByDigest("x").familyClosedAt);
  });

  it("lets one transaction lock the same row twice", async () => {
    await openFamily(store, 1);
    const [{ digest }] = store.all();
    await store.transaction(async (trx) => {
      await trx.lockByDigest(digest);
      assert.ok(await trx.lockByDigest(digest));
    });
  });

  it("does not make unrelated tokens wait for each other", async () => {
    const [a, b] = [await openFamily(store, 1), await openFamily(store, 2)];
    let release;
    const holding = store.transaction(async (trx) => {
      await trx.lockByDigest(digestSecret(a.secret));
      await new Promise((resolve) => (release = resolve));
    });
    assert.ok((await exchange(store, b.secret)).data);
    release();
    await holding;
  });
});

describe("races", () => {
  it("one of two exchanges of a token wins, and no token of the family stays usable", async () => {
    const { secret } = await openFamily(store, 1);
    const results = await Promise.all([exchange(store, secret), exchange(store, secret)]);
    assert.deepEqual(results.map((r) => r.err?.code ?? "ok").sort(), ["REPLAY_DETECTED", "ok"]);
    assert.ok(store.all().every((row) => row.familyClosedAt));
  });

  it("the row lock is what stops the second exchange", async () => {
    const { secret } = await openFamily(store, 1);
    const unlocked = {
      transaction: (fn) => store.transaction((trx) => fn({ ...trx, lockByDigest: trx.findByDigest })),
    };
    const results = await Promise.all([exchange(unlocked, secret), exchange(unlocked, secret)]);
    assert.equal(results.filter((r) => r.data).length, 2);
  });

  for (const end of [closeFamily, exchange]) {
    for (const presents of ["the retired token", "the live token"]) {
      it(`${end.name} with ${presents} during an exchange leaves nothing usable`, async () => {
        for (let delay = 0; delay < 25; delay += 1) {
          for (const closesFirst of [false, true]) {
            const first = await openFamily(store, 1);
            const live = (await exchange(store, first.secret)).data.secret;
            const presented = presents === "the live token" ? live : first.secret;
            const jobs = [() => exchange(store, live), () => end(store, presented)];
            if (closesFirst) jobs.reverse();
            const running = jobs[0]();
            await ticks(delay);
            await Promise.all([running, jobs[1]()]);
            const rows = store.all().filter((row) => row.familyId === first.familyId);
            assert.ok(rows.every((row) => row.familyClosedAt), `${delay} ticks, closes first: ${closesFirst}`);
          }
        }
      });
    }
  }
});

describe("pepper", () => {
  it("a misconfigured pepper is an error at sign-out too, not a quiet false", async () => {
    const { secret } = await openFamily(store, 1);
    const saved = process.env.TOKEN_PEPPER;
    process.env.TOKEN_PEPPER = "";
    try {
      await assert.rejects(closeFamily(store, secret), /TOKEN_PEPPER/);
    } finally {
      if (saved === undefined) delete process.env.TOKEN_PEPPER;
      else process.env.TOKEN_PEPPER = saved;
    }
  });
});
