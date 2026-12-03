import { execFileSync } from "node:child_process";
import { chmodSync, copyFileSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";

// scripts/ci/supabase-isolate.sh: each CI runner gets its own Supabase project and ports,
// and skips a port block that something on the machine is already listening on.
const script = path.resolve(__dirname, "../../scripts/ci/supabase-isolate.sh");
const config = path.resolve(__dirname, "../../supabase/config.toml");

function run(runnerName: string, listening: number[], options: { ss?: boolean } = {}) {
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
  };
  const output = execFileSync("bash", [script], { env, encoding: "utf8" });
  const exported = Object.fromEntries(
    readFileSync(githubEnv, "utf8")
      .trim()
      .split("\n")
      .map((line) => line.split("=") as [string, string]),
  );
  return { output, exported, toml: readFileSync(configCopy, "utf8"), rerun: () => execFileSync("bash", [script], { env, encoding: "utf8" }) };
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
});
