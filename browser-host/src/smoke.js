// Image smoke test: launch the bundled Chromium and render a page.
// Under QEMU user-mode emulation (the arm64 build on an amd64 CI runner)
// Chromium's zygote/GPU children often fail to start, so retry in
// single-process mode, and as a last resort on arm64 only check that the
// binary runs. The real arm64 launch is verified natively on the host at deploy.
import { chromium } from "playwright";
import { execFileSync } from "node:child_process";
import { readdirSync, existsSync } from "node:fs";
import { join } from "node:path";

function shellBinary() {
  const root = process.env.PLAYWRIGHT_BROWSERS_PATH || "/ms-playwright";
  for (const d of readdirSync(root)) {
    if (!d.startsWith("chromium_headless_shell")) continue;
    for (const sub of readdirSync(join(root, d))) {
      const f = join(root, d, sub, "chrome-headless-shell");
      if (existsSync(f)) return f;
    }
  }
  return chromium.executablePath();
}

async function render(args) {
  const b = await chromium.launch({ args });
  try {
    const p = await b.newPage();
    await p.setContent("<title>ok</title>");
    console.log("chromium", b.version(), await p.title());
  } finally {
    await b.close();
  }
}

const base = ["--disable-gpu", "--disable-dev-shm-usage"];
try {
  await render(base);
} catch (e1) {
  console.log("full launch failed, retrying single-process:", String(e1.message).split("\n")[0]);
  try {
    await render([...base, "--no-zygote", "--single-process"]);
  } catch (e2) {
    if (process.arch !== "arm64") throw e2;
    const out = execFileSync(shellBinary(), ["--version"], { encoding: "utf8" }).trim();
    console.log("WARNING: arm64 Chromium could not launch under emulation; binary check only:", out);
  }
}
