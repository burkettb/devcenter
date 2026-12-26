import assert from "node:assert/strict";
import test from "node:test";
import { searchTableRows, type DataTableColumn } from "../src/slate/dashboard/DataTable";

test("repository search distinguishes displayed paths without searching hidden fields", () => {
  const rows = [
    { name: "app", path: "group/app", branch: "main", project: { path: "/private/group/app" } },
    { name: "app", path: "other/app", branch: "topic", project: { path: "/private/other/app" } }
  ];
  const columns: DataTableColumn<(typeof rows)[number]>[] = [
    { key: "name", header: "Repository", searchKeys: ["name", "path"] },
    { key: "branch", header: "Branch" }
  ];

  assert.deepEqual(searchTableRows(rows, columns, "group/app"), [rows[0]]);
  assert.deepEqual(searchTableRows(rows, columns, "OTHER/"), [rows[1]]);
  assert.deepEqual(searchTableRows(rows, columns, "app"), rows);
  const renamed = { ...rows[0], name: "Storefront" };
  assert.deepEqual(searchTableRows([renamed], columns, "storefront"), [renamed]);
  assert.deepEqual(searchTableRows(rows, columns, "topic"), [rows[1]]);
  assert.deepEqual(searchTableRows(rows, columns, "/private"), []);
  assert.deepEqual(searchTableRows(rows, [{ key: "name", header: "Name" }], "group/app"), []);
});
