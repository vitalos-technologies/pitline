// Opens pages of the local site in Chromium, saves a picture of each in output/look/ (gitignored) and fails on an error
// page, an error in the console, a missing file or a page that scrolls sideways.
//   node .claude/skills/verify/look.cjs / /contact                       the main host, a phone 390 wide
//   node .claude/skills/verify/look.cjs hartley-road/ demo-b/            a garage's own booking pages
//   node .claude/skills/verify/look.cjs /app/diary --as owner@hartley-road.example --wide      signed in, a desktop
// BASE is the main host's address (default http://localhost:3000). Local only: it signs in with the seed's demo password.
const fs = require("node:fs");
const path = require("node:path");

const load = () => { try { return require("playwright"); } catch { return require("@playwright/test"); } };
const seed = fs.readFileSync("scripts/seed-demo.mjs", "utf8");  // names the demo staff and their password
const base = new URL(process.env.BASE || "http://localhost:3000");
const args = process.argv.slice(2);
const as = args.includes("--as") ? args[args.indexOf("--as") + 1] : "";
const wide = args.includes("--wide");
const pages = args.filter((a) => a.includes("/"));
const address = (page) => page.startsWith("/") ? base.origin + page : `${base.protocol}//${page.replace("/", `.${base.host}/`)}`;

(async () => {
  if (!/^(localhost|127\.0\.0\.1)$/.test(base.hostname)) throw new Error(`only a local site: ${base.origin}`);
  if (!pages.length || (args.includes("--as") && !(as && seed.includes(`"${as}"`)))) throw new Error("usage: look.cjs /page garage/page … [--as one of the seed's staff emails] [--wide]");
  const out = path.join("output", "look");
  fs.mkdirSync(out, { recursive: true });
  const browser = await load().chromium.launch({ args: ["--host-resolver-rules=MAP *.localhost 127.0.0.1"] });
  const context = await browser.newContext({ viewport: wide ? { width: 1440, height: 900 } : { width: 390, height: 844 } });
  const who = as && `-${as.replace(/\.example$/, "").replace(/\W+/g, "-")}`;
  if (as) {  // sign-in is rate limited, so one session per person is kept and used again
    const kept = path.join(out, `session${who}.json`);
    if (fs.existsSync(kept)) await context.addCookies(JSON.parse(fs.readFileSync(kept, "utf8")));
    const page = await context.newPage();
    await page.goto(`${base.origin}/app`);
    if (page.url().includes("/app/login")) {
      await page.getByLabel("Email").fill(as);
      await page.getByLabel("Password").fill(process.env.SEED_STAFF_PASSWORD || seed.match(/DEFAULT_STAFF_PASSWORD = "([^"]+)"/)[1]);
      await page.getByRole("button", { name: "Sign in" }).click();
      await page.waitForURL((u) => !u.pathname.startsWith("/app/login"), { timeout: 60_000 });
      fs.writeFileSync(kept, JSON.stringify(await context.cookies()));
    }
    await page.close();
  }
  let bad = 0;
  for (const name of pages) {
    const url = address(name);
    const page = await context.newPage();
    const wrong = [];
    page.on("console", (m) => m.type() === "error" && wrong.push(`console: ${m.text().slice(0, 200)}`));
    page.on("pageerror", (e) => wrong.push(`page error: ${e.message.slice(0, 200)}`));
    page.on("response", (r) => r.status() >= 400 && r.url() !== url && wrong.push(`${r.status()} ${r.url().slice(0, 160)}`));
    const answer = await page.goto(url, { waitUntil: "load", timeout: 90_000 });
    if (!answer || answer.status() >= 400) wrong.push(`the page answered ${answer && answer.status()}`);
    await page.waitForLoadState("networkidle", { timeout: 8_000 }).catch(() => {});
    const [at, wanted] = [new URL(page.url()).pathname, new URL(url).pathname];
    if (as && at !== wanted) wrong.push(`it went on to ${at}: is this person allowed here, or still to give a code?`);
    const over = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    if (over > 1) wrong.push(`scrolls sideways by ${over}px`);
    // down the page and up again: pictures that only load when they are reached
    await page.evaluate(async () => {
      for (let y = 0; y < document.documentElement.scrollHeight; y += 400) { window.scrollTo({ top: y, behavior: "instant" }); await new Promise((r) => setTimeout(r, 80)); }
      window.scrollTo({ top: 0, behavior: "instant" });
    });
    await page.waitForLoadState("networkidle", { timeout: 8_000 }).catch(() => {});
    const file = path.join(out, `${name.replace(/[^a-z0-9]+/gi, "-").replace(/^-|-$/g, "") || "home"}${who}${wide ? "-wide" : ""}.png`);
    await page.screenshot({ path: file, fullPage: true });
    console.log(`${wrong.length ? "WRONG" : "fine "} ${name}${at === wanted ? "" : ` -> ${at}`} "${await page.title()}" ${file}`, wrong.length ? `\n  ${wrong.join("\n  ")}` : "");
    bad += wrong.length ? 1 : 0;
    await page.close();
  }
  await browser.close();
  process.exitCode = bad ? 1 : 0;
})().catch((e) => { console.error(e.message); process.exit(1); });
