import assert from "node:assert/strict";
import test from "node:test";
import { nextTaskId } from "./taskIds";

test("task ids advance when project initials include digits", () => {
  const first = nextTaskId("api-2", []);
  assert.equal(first, "A2-001");
  assert.equal(nextTaskId("api-2", [first]), "A2-002");
  assert.equal(nextTaskId("2-api", ["2A-001"]), "2A-002");
  assert.equal(nextTaskId("2", ["2-001"]), "2-002");
});

test("task ids use the last valid prefix and the highest suffix across prefixes", () => {
  const ids = ["OLD-1000", "a2-003", "bad-id"];
  assert.equal(nextTaskId("renamed", ids), "A2-1001");
  assert.deepEqual(ids, ["OLD-1000", "a2-003", "bad-id"]);
});
