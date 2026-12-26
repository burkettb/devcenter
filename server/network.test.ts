import assert from "node:assert/strict";
import { test } from "node:test";
import { isAllowedHost, listenHost } from "./network";

test("the board listens on this machine unless told otherwise", () => {
  assert.equal(listenHost(), "127.0.0.1");
  assert.equal(listenHost(" "), "127.0.0.1");
  assert.equal(listenHost("192.0.2.10"), "192.0.2.10");
});

test("only expected Host headers are answered", () => {
  for (const host of ["localhost:4173", "127.0.0.1:4173", "[::1]:4173", "LOCALHOST"]) {
    assert.equal(isAllowedHost(host), true, host);
  }
  for (const host of ["evil.example", "evil.example:4173", "localhost.evil.example", "192.0.2.10:4173", "", undefined]) {
    assert.equal(isAllowedHost(host), false, String(host));
  }
  assert.equal(isAllowedHost("192.0.2.10:4173", "192.0.2.10"), true);
  assert.equal(isAllowedHost("evil.example", "192.0.2.10"), false);
  assert.equal(isAllowedHost("board.lan", "0.0.0.0"), true);
});
