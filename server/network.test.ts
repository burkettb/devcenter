import assert from "node:assert/strict";
import { test } from "node:test";
import { isAllowedHost, listenHost, viteAllowedHosts } from "./network";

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
  assert.equal(isAllowedHost("[fd00::1]:4173", "fd00::1"), true);
  assert.equal(isAllowedHost("[fd00::2]:4173", "fd00::1"), false);
});

test("Vite accepts the same hosts as the board", () => {
  assert.deepEqual(viteAllowedHosts(), []);
  assert.deepEqual(viteAllowedHosts("board.lan"), ["board.lan"]);
  assert.equal(viteAllowedHosts("0.0.0.0"), true);
});
