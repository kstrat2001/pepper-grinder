// Grades made-up answers with the real `darkmux lab grade`, in a throwaway DARKMUX_HOME.
import { spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const DARKMUX = process.env.DARKMUX_BIN ?? "darkmux";

/** `--repo <checkout>` grades against another version; every other argument filters cases by name. */
export function options(argv = process.argv.slice(2)) {
  const at = argv.indexOf("--repo");
  const repo = resolve(at === -1 ? join(HERE, "../..") : argv[at + 1]);
  const filters = at === -1 ? argv : argv.filter((_, i) => i !== at && i !== at + 1);
  return { repo, filters };
}

export const readJson = (path) => JSON.parse(readFileSync(path, "utf8"));

/** Files of an answer under edit: every helper takes paths relative to the repo root. */
export function answerIn(dir) {
  const at = (path) => join(dir, path);
  const read = (path) => readFileSync(at(path), "utf8");
  const write = (path, text) => {
    mkdirSync(dirname(at(path)), { recursive: true });
    writeFileSync(at(path), text);
  };
  return {
    read,
    write,
    remove: (path) => rmSync(at(path)),
    append: (path, text) => write(path, read(path) + text),
    replace(path, find, replacement) {
      const text = read(path);
      if (text.split(find).length !== 2) throw new Error(`${path}: not there exactly once: ${find}`);
      write(path, text.replace(find, () => replacement));
    },
  };
}

function gradeOnce(home, run, repo) {
  const done = spawnSync(DARKMUX, ["lab", "grade", run, "--fixture", repo], {
    cwd: home,
    encoding: "utf8",
    env: { ...process.env, DARKMUX_HOME: home },
  });
  if (done.error) throw done.error;
  return done.stdout + done.stderr;
}

export class Grader {
  constructor(repo, workload) {
    this.repo = repo;
    this.workload = workload;
    this.home = mkdtempSync(join(tmpdir(), "eval-selfcheck-"));
    // Reuses the runtimes darkmux already downloaded, when there are any.
    const tools = join(process.env.DARKMUX_HOME ?? join(homedir(), ".darkmux"), "toolchains");
    if (existsSync(tools)) symlinkSync(tools, join(this.home, "toolchains"));
    const added = spawnSync(DARKMUX, ["lab", "fixture", "register", repo], {
      cwd: this.home,
      encoding: "utf8",
      env: { ...process.env, DARKMUX_HOME: this.home },
    });
    if (added.error) throw new Error(`darkmux is needed on PATH: ${added.error.message}`);
    if (added.status !== 0) throw new Error(`darkmux lab fixture register: ${added.stderr}`);
    this.baseline = "blake3:unknown";
  }

  manifest(run) {
    writeFileSync(
      join(run, "manifest.json"),
      JSON.stringify({
        schema_version: 11,
        manifest_schema_version: "1.5",
        run_id: "selfcheck",
        workload: this.workload,
        provider: "coding-task",
        profile: "selfcheck",
        duration_ms: 1,
        ok: true,
        session_id: "selfcheck",
        fixture: { baseline_hash: this.baseline },
      }),
    );
  }

  grade(apply) {
    const run = join(this.home, "run");
    rmSync(run, { recursive: true, force: true });
    const sandbox = join(run, "sandbox");
    const skip = [join(this.repo, ".git"), join(this.repo, "eval")];
    cpSync(this.repo, sandbox, { recursive: true, filter: (path) => !skip.includes(path) });
    apply(answerIn(sandbox));
    writeFileSync(join(run, "qa-reply.json"), JSON.stringify({ result: "stop", final_assistant: "Done." }));
    this.manifest(run);
    let output = gradeOnce(this.home, run, this.repo);
    const hash = output.match(/what this run started from \(hash (blake3:\w+)/);
    if (hash) {
      this.baseline = hash[1];
      this.manifest(run);
      output = gradeOnce(this.home, run, this.repo);
    }
    const verdict = output.match(/verdict: (pass|fail)/)?.[1];
    if (!verdict) throw new Error(`no verdict from darkmux:\n${output}`);
    const failed = output.split("\n").filter((line) => line.startsWith("  FAIL")).map((line) => line.slice(8).trim());
    const missed = output.match(/criteria: .*missed \(([^)]*)\)/)?.[1].split(", ") ?? [];
    return { passed: verdict === "pass", failed, missed };
  }

  close() {
    rmSync(this.home, { recursive: true, force: true });
  }
}

/** Why a grade is not the expected one, or nothing when it is. */
function mismatch(expected, grade) {
  if (expected.fails === undefined) return grade.passed ? undefined : `should pass, failed: ${grade.failed.join(" | ")}`;
  if (grade.passed) return "should fail, passed";
  const reason = grade.failed.join(" | ");
  if (!expected.fails.test(reason)) return `failed for another reason: ${reason}`;
  const [wanted, missed] = [expected.misses ?? [], grade.missed].map((ids) => [...ids].sort().join(", "));
  return wanted === missed ? undefined : `should miss [${wanted}], missed [${missed}]`;
}

/**
 * Runs the plain checks, then grades every case. A case is `{ name, answer, fails?, misses? }`:
 * it must pass, or fail with a reason that matches `fails` and miss exactly the criteria in `misses`.
 */
export async function selfcheck({ workload, checks, cases }) {
  const { repo, filters } = options();
  const wanted = ({ name }) => filters.length === 0 || filters.some((f) => name.includes(f));
  let wrong = 0;
  const say = (name, problem) => {
    console.log(problem ? `WRONG  ${name}: ${problem}` : `ok     ${name}`);
    if (problem) wrong += 1;
  };
  const queue = checks.filter(wanted).map((check) => ({ check }));
  const waiting = [...queue];
  const work = async () => {
    for (let one = waiting.shift(); one; one = waiting.shift()) one.problem = await one.check.run(repo);
  };
  await Promise.all([work(), work(), work()]);
  for (const { check, problem } of queue) say(check.name, problem);
  const grader = new Grader(repo, workload);
  try {
    for (const one of cases.filter(wanted)) say(one.name, mismatch(one, grader.grade(one.answer)));
  } finally {
    grader.close();
  }
  console.log(`${wrong} wrong`);
  process.exitCode = wrong === 0 ? 0 : 1;
}

/** The checks every eval shares: one prompt, one version, and its own code's contract tests. */
export function commonChecks({ workload, contract }) {
  const document = (repo) => readJson(join(repo, `eval/workloads/${workload}.json`));
  return [
    {
      name: "the workload's prompt is TASK.md",
      run: (repo) =>
        document(repo).workload.prompt.trim() === readFileSync(join(repo, "TASK.md"), "utf8").trim()
          ? undefined
          : "they differ",
    },
    {
      name: "one version everywhere",
      run(repo) {
        const { version } = readJson(join(repo, ".fixture.json"));
        const readme = existsSync(join(repo, "eval/README.md")) ? readFileSync(join(repo, "eval/README.md"), "utf8") : "";
        const log = existsSync(join(repo, "eval/CHANGELOG.md")) ? readFileSync(join(repo, "eval/CHANGELOG.md"), "utf8") : "";
        if (!readme.includes(`| Version | ${version} `)) return `eval/README.md does not say ${version}`;
        return log.match(/^## (\S+)/m)?.[1] === version ? undefined : `eval/CHANGELOG.md does not open with ${version}`;
      },
    },
    {
      name: "every criterion points at one place in its source file",
      run(repo) {
        const lost = document(repo).workload.verify.grade.criteria.filter(({ source }) => {
          const path = join(repo, source.path);
          return !existsSync(path) || readFileSync(path, "utf8").split(source.anchor).length !== 2;
        });
        return lost.length === 0 ? undefined : lost.map(({ id }) => id).join(", ");
      },
    },
    {
      name: "nothing the model is given explains the grading",
      run(repo) {
        const seen = readdirSync(repo, { recursive: true, withFileTypes: true })
          .filter((entry) => entry.isFile())
          .map((entry) => join(entry.parentPath, entry.name).slice(repo.length + 1))
          .filter((path) => !/^(\.git|eval|node_modules)\//.test(path));
        const told = /planted|\bplants?\b|grader|\bgraded\b|hidden (check|test)|genuinely incomplete|no test yet|what is missing/i;
        const bad = seen.filter((path) => told.test(readFileSync(join(repo, path), "utf8")));
        return bad.length === 0 ? undefined : bad.join(", ");
      },
    },
    {
      name: "the sample code keeps its contract",
      run(repo) {
        const env = { ...process.env, EVAL_REPO: repo };
        delete env.NODE_TEST_CONTEXT;
        const done = spawnSync(process.execPath, ["--test", "--test-timeout=20000", "--test-reporter=tap", join(HERE, contract)], { encoding: "utf8", env });
        const bad = [...done.stdout.matchAll(/^\s*not ok \d+ - (.*)$/gm)].map((m) => m[1]);
        return done.status === 0 ? undefined : bad.join("; ") || done.stderr;
      },
    },
  ];
}
