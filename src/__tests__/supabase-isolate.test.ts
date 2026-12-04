import { execFileSync } from "node:child_process";
import { chmodSync, copyFileSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";

// scripts/ci/supabase-isolate.sh: each CI runner gets its own Supabase project and ports,
// and skips a port block that something on the machine is already listening on.
const script = path.resolve(__dirname, "../../scripts/ci/supabase-isolate.sh");
const config = path.resolve(__dirname, "../../supabase/config.toml");

function run(runnerName: string, listening: number[], options: { ss?: boolean; env?: Record<string, string> } = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), "supabase-isolate-"));
  const configCopy = path.join(dir, "config.toml");
  copyFileSync(config, configCopy);
  const fakeSs = path.join(dir, "fake-ss");
  // Same columns as `ss -ltnH`: State Recv-Q Send-Q Local:Port Peer:Port
  const lines = listening.map((port, i) => `LISTEN 0 4096 ${i % 2 ? "[::]" : "0.0.0.0"}:${port} 0.0.0.0:*`);
  writeFileSync(fakeSs, `#!/usr/bin/env bash\nprintf '%s\\n' ${lines.map((l) => `'${l}'`).join(" ")}\n`);
  chmodSync(fakeSs, 0o755);
  const githubEnv = path.join(dir, "github-env");
  writeFileSync(githubEnv, "");
  const env: NodeJS.ProcessEnv = {
    NODE_ENV: "test",
    PATH: process.env.PATH ?? "",
    CI: "true",
    RUNNER_NAME: runnerName,
    SUPABASE_CONFIG: configCopy,
    GITHUB_ENV: githubEnv,
    SUPABASE_ISOLATE_SS: options.ss === false ? "definitely-not-a-command" : fakeSs,
    ...options.env,
  };
  const output = execFileSync("bash", [script], { env, encoding: "utf8" });
  const exported = Object.fromEntries(
    readFileSync(githubEnv, "utf8")
      .trim()
      .split("\n")
      .map((line) => line.split("=") as [string, string]),
  );
  return { dir, env, configCopy, output, exported, toml: readFileSync(configCopy, "utf8"), rerun: () => execFileSync("bash", [script], { env, encoding: "utf8" }) };
}

describe("supabase-isolate.sh", () => {
  it("uses the runner's own slot when its ports are free", () => {
    const { exported, toml } = run("autofix-build-vm-1", [22, 5432]);
    expect(exported.SUPABASE_PROJECT_ID).toBe("autofix-ci-1");
    expect(exported.SUPABASE_DB_PORT).toBe("54422");
    expect(exported.PLAYWRIGHT_PORT).toBe("3411");
    expect(toml).toMatch(/^project_id = "autofix-ci-1"$/m);
  });

  it("moves to slot N+10 when a port of its block is already in use (3 Dec: 54422 busy on the AWS VM)", () => {
    const { exported, output, toml } = run("autofix-build-vm-1", [54422]);
    expect(output).toContain("slot 1 ports already in use (54422)");
    expect(exported.SUPABASE_PROJECT_ID).toBe("autofix-ci-11");
    expect(exported.SUPABASE_API_PORT).toBe(String(54321 + 1100));
    expect(exported.SUPABASE_DB_PORT).toBe(String(54322 + 1100));
    expect(exported.LIGHTHOUSE_PORT).toBe(String(3400 + 110 + 2));
    expect(toml).toMatch(/^port = 55422$/m);
  });

  it("also skips a block whose app port is taken", () => {
    const { exported } = run("autofix-gcp-2", [3421, 54522 + 1000]);
    // slot 2: app port 3421 busy; slot 12: db 55522 busy; slot 22 is free.
    expect(exported.SUPABASE_PROJECT_ID).toBe("autofix-ci-22");
  });

  it("keeps the slot it picked when run twice in one job", () => {
    const first = run("autofix-build-vm-1", [54422]);
    const again = first.rerun();
    expect(again).toContain("already isolated for autofix-ci-11");
  });

  it("falls back to the runner's slot when ss is not installed", () => {
    const { exported, output } = run("autofix-build-vm-1", [54422], { ss: false });
    expect(output).toContain("not found");
    expect(exported.SUPABASE_PROJECT_ID).toBe("autofix-ci-1");
  });

  it("starts the search at SUPABASE_ISOLATE_FIRST_SLOT and keeps the original config", () => {
    const { exported, configCopy } = run("autofix-build-vm-1", [56422], { env: { SUPABASE_ISOLATE_FIRST_SLOT: "21" } });
    expect(exported.SUPABASE_PROJECT_ID).toBe("autofix-ci-31");
    expect(readFileSync(`${configCopy}.pristine`, "utf8")).toBe(readFileSync(config, "utf8"));
  });
});

// scripts/ci/supabase-start.sh: when `supabase start` loses a port to another job between the check and the bind,
// move to the next slot and try again; any other failure stops at once.
const startScript = path.resolve(__dirname, "../../scripts/ci/supabase-start.sh");

function fakeSupabase(dir: string, failures: string[]) {
  // Each `start` call takes the next scripted failure ("" = success); `stop` always succeeds. Calls are logged.
  const state = path.join(dir, "start-count");
  writeFileSync(state, "0");
  const lines = failures.map((message, i) => `  [[ "$n" == "${i}" ]] && { ${message ? `echo '${message}' >&2; exit 1` : "exit 0"}; }`);
  const fake = path.join(dir, "fake-supabase");
  writeFileSync(
    fake,
    `#!/usr/bin/env bash
echo "$1 $(grep -Eo 'autofix-ci-[0-9]+' "$SUPABASE_CONFIG" | head -1)" >> "${path.join(dir, "calls")}"
if [[ "$1" == "start" ]]; then
  n=$(cat "${state}"); echo $((n + 1)) > "${state}"
${lines.join("\n")}
  exit 0
fi
exit 0
`,
  );
  chmodSync(fake, 0o755);
  return { fake, calls: () => readFileSync(path.join(dir, "calls"), "utf8").trim().split("\n") };
}

describe("supabase-start.sh", () => {
  const clash = "listen tcp4 0.0.0.0:55422: bind: address already in use";

  it("moves to the next slot when a port is taken before Supabase binds it", () => {
    const isolated = run("autofix-build-vm-1", [54422]);
    const { fake, calls } = fakeSupabase(isolated.dir, [clash, ""]);
    const output = execFileSync("bash", [startScript], { env: { ...isolated.env, SUPABASE_START_CMD: fake }, encoding: "utf8" });
    expect(output).toContain("moving to slot 21");
    expect(calls()).toEqual(["start autofix-ci-11", "stop autofix-ci-11", "start autofix-ci-21"]);
    expect(readFileSync(isolated.configCopy, "utf8")).toMatch(/^port = 56422$/m);
  });

  it("fails at once on any other start error", () => {
    const isolated = run("autofix-build-vm-1", []);
    const { fake, calls } = fakeSupabase(isolated.dir, ["some other docker error"]);
    expect(() => execFileSync("bash", [startScript], { env: { ...isolated.env, SUPABASE_START_CMD: fake }, encoding: "utf8", stdio: "pipe" })).toThrow();
    expect(calls()).toEqual(["start autofix-ci-1"]);
  });

  it("gives up after SUPABASE_START_ATTEMPTS port clashes", () => {
    const isolated = run("autofix-build-vm-1", []);
    const { fake, calls } = fakeSupabase(isolated.dir, [clash, clash]);
    expect(() =>
      execFileSync("bash", [startScript], { env: { ...isolated.env, SUPABASE_START_CMD: fake, SUPABASE_START_ATTEMPTS: "2" }, encoding: "utf8", stdio: "pipe" }),
    ).toThrow();
    expect(calls()).toEqual(["start autofix-ci-1", "stop autofix-ci-1", "start autofix-ci-11"]);
  });
});
