import test from "node:test";
import assert from "node:assert/strict";
import { appendDictation, buildAssistRequest, speechRecognitionClass, stripSecrets, tidyDictation } from "./instructionsAssist.js";

test("tidyDictation converts spoken punctuation and capitalises sentences", () => {
  assert.equal(
    tidyDictation("download the stock from tata dms comma then update the crm full stop check every row"),
    "Download the stock from Tata DMS, then update the CRM. Check every row.",
  );
});

test("tidyDictation handles new lines, bullets and question marks", () => {
  assert.equal(tidyDictation("steps new line bullet open d m s bullet export stock"), "Steps\n- Open DMS\n- Export stock");
  assert.equal(tidyDictation("what if the row is missing question mark"), "What if the row is missing?");
});

test("tidyDictation leaves empty input empty", () => {
  assert.equal(tidyDictation("   "), "");
  assert.equal(tidyDictation(null), "");
});

test("appendDictation adds a space between chunks and respects the limit", () => {
  assert.equal(appendDictation("Check stock.", "then escalate"), "Check stock. Then escalate.");
  assert.equal(appendDictation("", "hello"), "Hello.");
  assert.equal(appendDictation("abc", "defgh", 6).length, 6);
});

test("stripSecrets removes passwords, OTPs and keys but keeps ordinary words", () => {
  const r = stripSecrets("Log in with password: Tata@123 and otp 4455. Key sk-abcdefghijklmnop1234. Use the password manager.");
  assert.ok(!r.text.includes("Tata@123"));
  assert.ok(!r.text.includes("4455"));
  assert.ok(!r.text.includes("sk-abcdefghijklmnop1234"));
  assert.ok(r.text.includes("password manager"));
  assert.equal(r.removed, 3);
});

test("buildAssistRequest clips fields and strips secrets", () => {
  const body = buildAssistRequest("write", { name: "Raw Stock Update", department: "Stock", role: "x".repeat(500), instructions: "pwd = abc123" });
  assert.equal(body.mode, "write");
  assert.equal(body.role.length, 200);
  assert.equal(body.instructions, "pwd = [removed]");
  assert.equal(buildAssistRequest("tidy", {}).mode, "tidy");
  assert.equal(buildAssistRequest("anything", {}).mode, "write");
});

test("speechRecognitionClass finds the prefixed constructor", () => {
  function W() {}
  assert.equal(speechRecognitionClass({ webkitSpeechRecognition: W }), W);
  assert.equal(speechRecognitionClass({}), null);
});
