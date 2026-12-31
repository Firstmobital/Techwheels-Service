import test from "node:test";
import assert from "node:assert/strict";
import { isProviderLimitError, providerLimitRetryMs } from "../src/providerLimit.js";

test("isProviderLimitError recognises CLI quota messages", () => {
  assert.equal(isProviderLimitError("Claude Code: You've hit your weekly limit - resets 12pm (UTC)"), true);
  assert.equal(isProviderLimitError("Claude Code: rate limited"), true);
  assert.equal(isProviderLimitError("bad request"), false);
});

test("providerLimitRetryMs parses weekly reset time", () => {
  const ms = providerLimitRetryMs("You've hit your weekly limit - resets 12pm (UTC)");
  assert.ok(ms >= 60_000 && ms <= 8 * 24 * 3600_000);
});