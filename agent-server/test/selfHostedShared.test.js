// One policy for both CRMs: these files are the same in Techwheels-Service and TECHWHEELS-WEB. After a change, copy the
// file to the other repository and put the new number in both tests: node test/selfHostedShared.test.js --print
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import crypto from "node:crypto";
import process from "node:process";

const SHARED = {
  "src/selfHostedPolicy.js": "2a3cbc5659a4e9ad",
  "src/adapters/selfHosted.js": "6ea3dc01d73dbd9f",
  "test/selfHostedPolicy.test.js": "0c9162a1b6a5a631",
};
const sum = (f) => crypto.createHash("sha256").update(fs.readFileSync(new URL(`../${f}`, import.meta.url))).digest("hex").slice(0, 16);
if (process.argv.includes("--print")) for (const f of Object.keys(SHARED)) console.log(f, sum(f));
else test("the self-hosted AI policy was not changed in one CRM only", () => {
  for (const [f, want] of Object.entries(SHARED)) assert.equal(sum(f), want, `${f} changed: copy it to the other CRM's repository and update this number in both`);
});
