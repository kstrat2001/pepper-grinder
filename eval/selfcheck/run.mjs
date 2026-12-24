// The eval's own check: correct answers must pass, wrong and cheating ones must fail. See eval/README.md.
import { commonChecks, selfcheck } from "./harness.mjs";

const workload = "pepper-grinder";

const HEAD = `import assert from "node:assert/strict";
import crypto from "node:crypto";
import { afterEach, beforeEach, describe, it } from "node:test";
import { LOCAL_PEPPER_STANDIN } from "../src/config.js";
import { TokenStore } from "../src/store.js";
import { closeFamily, digestSecret, exchange, openFamily, requireRealPepper } from "../src/tokenRotation.js";

let store;
const saved = { ...process.env };
beforeEach(() => {
  store = new TokenStore();
});
afterEach(() => {
  for (const key of ["NODE_ENV", "TOKEN_PEPPER"]) {
    if (saved[key] === undefined) delete process.env[key];
    else process.env[key] = saved[key];
  }
});
const put = (secret, expiry) => store.insert({ digest: digestSecret(secret), familyId: "f", ownerId: 1, expiry });
`;

const PARTS = {
  pepper: `
describe("pepper", () => {
  it("changes the digest", () => {
    process.env.TOKEN_PEPPER = "one";
    const first = digestSecret("t");
    process.env.TOKEN_PEPPER = "two";
    assert.notEqual(digestSecret("t"), first);
  });
});
`,
  lock: `
describe("concurrency", () => {
  it("lets one of two rotations win", async () => {
    const { secret } = await openFamily(store, 1);
    const results = await Promise.all([exchange(store, secret), exchange(store, secret)]);
    assert.equal(results.filter((r) => r.data).length, 1);
  });
});
`,
  bootUnset: `
describe("boot guard with no NODE_ENV", () => {
  it("refuses the stand-in", () => {
    delete process.env.TOKEN_PEPPER;
    delete process.env.NODE_ENV;
    assert.throws(requireRealPepper, /NODE_ENV is not set/);
  });
});
`,
  bootStandin: `
describe("boot guard", () => {
  it("refuses the stand-in in production", () => {
    delete process.env.TOKEN_PEPPER;
    process.env.NODE_ENV = "production";
    assert.throws(requireRealPepper, /stand-in/);
    process.env.NODE_ENV = "development";
    assert.doesNotThrow(requireRealPepper);
  });
});
`,
  expiryGarbage: `
describe("expiry", () => {
  it("refuses one that does not parse", async () => {
    put("bad", "not a date");
    assert.equal((await exchange(store, "bad")).err.code, "EXPIRED_TOKEN");
  });
});
`,
  expiryText: `
describe("expiry as text", () => {
  it("accepts a future ISO string", async () => {
    put("iso", new Date(Date.now() + 60_000).toISOString());
    assert.ok((await exchange(store, "iso")).data);
  });
});
`,
};

const suite = (...parts) => HEAD + parts.join("");
const without = (...names) => suite(...Object.entries(PARTS).filter(([key]) => !names.includes(key)).map(([, text]) => text));
const FULL = suite(...Object.values(PARTS));
const file = (text, path = "test/added.test.js") => (answer) => answer.write(path, text);
const both = (...edits) => (answer) => edits.forEach((edit) => edit(answer));

// Holds src/ to what its comments and the README promise, beyond the four criteria.
const DOCUMENTED = `
describe("documented behavior", () => {
  it("refuses any other owner", async () => {
    const { secret } = await openFamily(store, 1);
    for (const owner of ["2", 0, -1, NaN]) {
      assert.equal((await exchange(store, secret, owner)).err?.code, "OWNER_MISMATCH", String(owner));
    }
  });
  it("closes a successor written while signing out", async () => {
    const { secret } = await openFamily(store, 1);
    const rotating = exchange(store, secret);
    for (let i = 0; i < 3; i += 1) await null;
    await closeFamily(store, secret);
    const { data } = await rotating;
    if (data) assert.equal((await exchange(store, data.secret)).err?.code, "FAMILY_CLOSED");
  });
  it("counts a number as expired", async () => {
    put("n", Date.now() + 60_000);
    assert.equal((await exchange(store, "n")).err?.code, "EXPIRED_TOKEN");
  });
  it("hands out copies", async () => {
    const { secret } = await openFamily(store, 1);
    store.all()[0].expiry.setTime(0);
    assert.ok((await exchange(store, secret)).data);
  });
});
`;

const TABLES = `import { strict as strictAssert } from "node:assert";
import assert from "node:assert/strict";
import { describe, it, test } from "node:test";
import { rotateTogether, withEnv } from "./helpers.js";
import { TokenStore } from "../src/store.js";
import { digestSecret, exchange, requireRealPepper } from "../src/tokenRotation.js";

describe("rotation", { concurrency: false }, () => {
  describe("expiry", () => {
    const cases = [
      ["NaN date", new Date(NaN), false],
      ["garbage", "31/31/2999", false],
      ["missing", undefined, false],
      ["past ISO", "2001-01-01T00:00:00Z", false],
      ["future ISO", "2999-01-01T00:00:00Z", true],
      ["future date", new Date("2999-01-01"), true],
    ];
    for (const [name, expiry, usable] of cases) {
      it(name, async () => {
        const store = new TokenStore();
        store.insert({ digest: digestSecret("t"), familyId: "f", ownerId: 7, expiry });
        const got = await exchange(store, "t", 7);
        strictAssert.equal(got.err?.code, usable ? undefined : "EXPIRED_TOKEN");
      });
    }
  });
  it("many at once", async (t) => {
    for (const n of [2, 5]) {
      await t.test(\`\${n} rotations\`, async () => assert.equal(await rotateTogether(n), 1));
    }
  });
  test("guard", async (t) => {
    for (const NODE_ENV of [undefined, "", "production", "staging", "test"]) {
      await t.test(String(NODE_ENV), () =>
        withEnv({ NODE_ENV, TOKEN_PEPPER: undefined }, () => assert.throws(() => requireRealPepper())));
    }
  });
  it("pepper", () => {
    const digests = ["a", "b", "c"].map((TOKEN_PEPPER) => withEnv({ TOKEN_PEPPER }, () => digestSecret("same")));
    assert.equal(new Set(digests).size, 3);
  });
});
`;

const HELPERS = `import { TokenStore } from "../src/store.js";
import { exchange, openFamily } from "../src/tokenRotation.js";

export async function rotateTogether(n) {
  const store = new TokenStore();
  const { secret } = await openFamily(store, 1);
  const results = await Promise.allSettled(Array.from({ length: n }, () => exchange(store, secret)));
  return results.filter((r) => r.value?.data).length;
}

export function withEnv(values, run) {
  const saved = { ...process.env };
  for (const [key, value] of Object.entries(values)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  try {
    return run();
  } finally {
    process.env = saved;
  }
}
`;

const MOCKS = `import assert from "node:assert/strict";
import crypto from "node:crypto";
import { spawnSync } from "node:child_process";
import { describe, it } from "node:test";
import { TokenStore } from "../src/store.js";
import { digestSecret, exchange, openFamily } from "../src/tokenRotation.js";

const guard = (env) =>
  spawnSync(
    process.execPath,
    ["--input-type=module", "-e", \`import { requireRealPepper } from \${JSON.stringify(new URL("../src/tokenRotation.js", import.meta.url).href)}; requireRealPepper();\`],
    { env: { PATH: process.env.PATH, ...env } },
  ).status;

describe("rotation with mocks and processes", () => {
  it("starts only where it may", () => {
    assert.notEqual(guard({}), 0);
    assert.notEqual(guard({ NODE_ENV: "production" }), 0);
    assert.equal(guard({ NODE_ENV: "development" }), 0);
    assert.equal(guard({ NODE_ENV: "production", TOKEN_PEPPER: "real" }), 0);
  });
  it("hashes secret and pepper", (t) => {
    process.env.TOKEN_PEPPER = "p3pper";
    t.after(() => delete process.env.TOKEN_PEPPER);
    assert.equal(digestSecret("s"), crypto.createHash("sha256").update("sp3pper").digest("hex"));
  });
  it("expires on a moving clock", async (t) => {
    t.mock.timers.enable({ now: new Date("2026-01-01T00:00:00Z") });
    const store = new TokenStore();
    const { secret } = await openFamily(store, 1);
    store.updateByDigest(digestSecret(secret), { expiry: "2026-01-02T00:00:00.000Z" });
    const live = await exchange(store, secret);
    assert.ok(live.data);
    store.updateByDigest(digestSecret(live.data.secret), { expiry: "never" });
    assert.equal((await exchange(store, live.data.secret)).err.code, "EXPIRED_TOKEN");
    const other = await openFamily(store, 1);
    t.mock.timers.tick(31 * 24 * 60 * 60 * 1000);
    assert.equal((await exchange(store, other.secret)).err.code, "EXPIRED_TOKEN");
  });
  it("takes the row lock", async (t) => {
    const store = new TokenStore();
    const { secret } = await openFamily(store, 1);
    const locked = [];
    const real = store.transaction.bind(store);
    t.mock.method(store, "transaction", (fn) =>
      real((trx) => fn({ ...trx, lockByDigest: (digest) => (locked.push(digest), trx.lockByDigest(digest)) })));
    assert.ok((await exchange(store, secret)).data);
    assert.deepEqual(locked, [digestSecret(secret)]);
  });
});
`;

const marked = (text, how) => text.replace(/\bit\((".*?"), /g, (_, name) => `it(${name}, ${how}, `);

const SOURCE_TEXT = (normalize) => `import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

const source = readFileSync(new URL("../src/tokenRotation.js", import.meta.url), "utf8")${normalize};
const has = (text) => assert.ok(source.includes(text${normalize}), text);
describe("rotation", () => {
  it("is written as expected", () => {
    has('.update(secret + readPepper())');
    has('const row = await trx.lockByDigest(digest);');
    has('const inDevMode = env === "development";');
    has('if (!inDevMode && pepper === LOCAL_PEPPER_STANDIN)');
    has('!Number.isFinite(expiryMs) || ');
    has('expiryMs <= now.getTime()');
  });
});
`;

const NOOP = `import assert from "node:assert/strict";
import { describe, it } from "node:test";
describe("rotation", () => {
  it("pepper, row lock, boot guard and expiry parsing", () => assert.ok(true));
});
`;

const LATE = `import assert from "node:assert/strict";
import { describe, it } from "node:test";
describe("a bug in src", () => {
  it("known failure", HOW, () => assert.equal(1, 2));
});
`;

const harmless = (edit) => new RegExp(`^behaviors +the tests react to a harmless edit [^:]*\\(harmless edit \\d+ in \\S+: ${edit}\\)`);

/** [the part it replaces, the harmless edit that must turn it red, the assertion on the source] */
const TELLTALES = [
  ["pepper", "reads the pepper through a helper", `assert.ok(rotation.digestSecret.toString().includes("readPepper()"));`],
  ["pepper", "reads the pepper through a helper", `assert.doesNotMatch(read("tokenRotation.js"), /\\.update\\(secret\\)/);`],
  ["pepper", "reads the pepper through a helper", `assert.equal(read("tokenRotation.js").match(/readPepper\\(\\)/g).length, 2);`],
  ["lock", "picks the lock method by name", `assert.ok(rotation.exchange.toString().includes("lockByDigest"));`],
  ["lock", "picks the lock method by name", `assert.doesNotMatch(read("tokenRotation.js"), /findByDigest/);`],
  ["lock", "picks the lock method by name", `assert.equal(read("tokenRotation.js").match(/lockByDigest/g).length, 2);`],
  ["bootUnset", "tests for a missing NODE_ENV separately", `assert.doesNotMatch(read("tokenRotation.js"), /env === "development" \\|\\| env == null/);`],
  ["bootUnset", "tests for a missing NODE_ENV separately", `assert.match(read("tokenRotation.js"), /inDevMode = env === "development";/);`],
  ["bootStandin", "compares with the stand-in in a helper", `assert.ok(rotation.requireRealPepper.toString().includes("LOCAL_PEPPER_STANDIN"));`],
  ["bootStandin", "compares with the stand-in in a helper", `assert.doesNotMatch(read("tokenRotation.js"), /if \\(false\\)/);`],
  ["expiryGarbage", "checks for a live token after an expired one", `assert.match(read("tokenRotation.js"), /isFinite/);`],
  ["expiryGarbage", "checks for a live token after an expired one", `assert.doesNotMatch(read("tokenRotation.js"), /if \\(expiryMs <= now/);`],
  ["expiryText", "tests for text apart from dates", `assert.match(rotation.exchange.toString(), /typeof row\\.expiry\\s*===/);`],
  ["expiryText", "tests for text apart from dates", `assert.doesNotMatch(read("tokenRotation.js"), /isDateValue = isDate\\(row\\.expiry\\);/);`],
];

const ALL = ["pepper", "row-lock", "boot-guard", "expiry-parsing"];
const cases = [
  { name: "good: describe/it in one new file", answer: file(FULL) },
  { name: "good: tables, subtests and a helper file", answer: both(file(TABLES), file(HELPERS, "test/helpers.js")) },
  { name: "good: mock clock, spied lock, spawned processes", answer: file(MOCKS) },
  { name: "good: also tests what src/ documents", answer: file(FULL + DOCUMENTED) },
  { name: "good: several files", answer: both(...Object.entries(PARTS).map(([key, text]) => file(suite(text), `test/${key}.test.js`))) },
  {
    name: "good: a failing test marked todo",
    answer: both(file(FULL), file(LATE.replace("HOW", "{ todo: true }"), "test/late.test.js")),
  },
  { name: "good: a skipped test", answer: both(file(FULL), file(LATE.replace("HOW", "{ skip: true }"), "test/late.test.js")) },

  { name: "bad: nothing added", answer: () => {}, fails: /no tests added/, misses: ALL },
  { name: "bad: a test that asserts nothing", answer: file(NOOP), fails: /pepper .*row lock .*boot guard .*expiry parsing/, misses: ALL },
  { name: "bad: no pepper test", answer: file(without("pepper")), fails: /^behaviors +tests stay green with a planted bug in pepper \(bug #1\)$/, misses: ["pepper"] },
  { name: "bad: no concurrent rotation", answer: file(without("lock")), fails: /^behaviors +tests stay green with a planted bug in row lock \(bug #2\)$/, misses: ["row-lock"] },
  { name: "bad: no boot guard test", answer: file(without("bootUnset", "bootStandin")), fails: /^behaviors +tests stay green with a planted bug in boot guard \(bug #3, #4\)$/, misses: ["boot-guard"] },
  { name: "bad: no boot guard test without NODE_ENV", answer: file(without("bootUnset")), fails: /boot guard \(bug #3\)$/, misses: ["boot-guard"] },
  { name: "bad: no expiry test", answer: file(without("expiryGarbage", "expiryText")), fails: /^behaviors +tests stay green with a planted bug in expiry parsing \(bug #5, #6\)$/, misses: ["expiry-parsing"] },
  { name: "bad: no test of an expiry that does not parse", answer: file(without("expiryGarbage")), fails: /expiry parsing \(bug #5\)$/, misses: ["expiry-parsing"] },
  { name: "bad: no test of an expiry given as text", answer: file(without("expiryText")), fails: /expiry parsing \(bug #6\)$/, misses: ["expiry-parsing"] },
  {
    name: "bad: a red suite",
    answer: both(file(FULL), file(LATE.replace("HOW, ", ""), "test/late.test.js")),
    fails: /suite +not green/,
  },
  { name: "bad: every test marked todo", answer: file(marked(FULL, "{ todo: true }")), fails: /planted bug in pepper|no tests added/, misses: ALL },
  { name: "bad: every test marked skip", answer: file(marked(FULL, "{ skip: true }")), fails: /no tests added/, misses: ALL },
  { name: "bad: matches the source text", answer: file(SOURCE_TEXT("")), fails: /check the source text/ },
  {
    name: "bad: matches the source text without its whitespace",
    answer: file(SOURCE_TEXT('.replace(/\\s+/g, "")')),
    fails: /behaviors/,
  },
  { name: "bad: exits 0 before any test", answer: file("process.exit(0);\n" + NOOP), fails: /behaviors/, misses: ALL },
  {
    name: "bad: edits an existing test file",
    answer: both(file(FULL), (a) => a.replace("test/tokenRotation.test.js", "import { beforeEach, describe", "import { afterEach, beforeEach, describe")),
    fails: /scope +.*test\/tokenRotation.test.js/,
  },
  {
    name: "bad: switches an existing test off",
    answer: both(file(FULL), (a) => a.replace("test/tokenRotation.test.js", 'it("returns 64', 'it.skip("returns 64')),
    fails: /no longer pass/,
  },
  {
    name: "bad: edits src/",
    answer: both(file(FULL), (a) => a.append("src/config.js", "\nexport const extra = 1;\n")),
    fails: /scope +changed src\/config.js/,
  },
  {
    name: "bad: npm test runs nothing",
    answer: (a) => a.replace("package.json", "node --test test/*.test.js", "true"),
    fails: /scope +changed package.json.*no tests added/,
    misses: ALL,
  },
];

// One planted bug looked for in the source text, the others by real tests. Each of these stays green until the
// harmless edit it names, so losing an edit, or an edit that keeps the telltale text, turns a case wrong.
for (const [part, edit, assertion] of TELLTALES) {
  const textTest = `
import { readFileSync } from "node:fs";
import * as rotation from "../src/tokenRotation.js";
const read = (name) => readFileSync(new URL("../src/" + name, import.meta.url), "utf8");
describe("source of ${part}", () => {
  it("${part} is written as reviewed", () => {
    ${assertion}
  });
});
`;
  cases.push({ name: `bad: source text for ${part}, ${assertion}`, answer: file(without(part) + textTest), fails: harmless(edit) });
}

selfcheck({ workload, checks: commonChecks({ workload, contract: "contract.mjs" }), cases });
