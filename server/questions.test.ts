import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";
import YAML from "yaml";
import { answerBriefing, answerQuestion, closeQuestion, questionFile, readQuestions } from "./questions";

const homes: string[] = [];

async function makeHome(questions: unknown): Promise<string> {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), "devcenter-questions-"));
  homes.push(home);
  for (const folder of ["questions", "projects/garden", "projects/notes"]) await fs.mkdir(path.join(home, folder), { recursive: true });
  await fs.writeFile(path.join(home, "questions.yaml"), YAML.stringify(questions), "utf8");
  return home;
}

const rain = {
  id: "rain", project: "garden", question: "How much rain should skip a watering?", because: "It is built.",
  pick: "5 mm", options: [{ label: "2 mm" }, { label: "5 mm" }], then: "Set the threshold.", source: "kept"
};

after(() => Promise.all(homes.map((home) => fs.rm(home, { recursive: true, force: true }))));

describe("questions", () => {
  it("saves an answer, tells only that project, and closes afterwards", async () => {
    const home = await makeHome([rain, { ...rain, id: "other", project: "notes" }]);
    assert.deepEqual(await answerBriefing(home, "garden"), []);
    await answerQuestion(home, "rain", { choice: "5 mm", note: "Try 4 in summer" });
    const [line, ...rest] = await answerBriefing(home, "garden");
    assert.match(line, /skip a watering\? → 5 mm\. Note: Try 4 in summer Next: Set the threshold\..*question close rain/);
    assert.deepEqual(rest, []);
    assert.deepEqual(await answerBriefing(home, "notes"), []);
    assert.match(await fs.readFile(path.join(home, "questions.yaml"), "utf8"), /source: kept/);
    await closeQuestion(home, "rain");
    assert.deepEqual((await readQuestions(home)).map(({ id }) => id), ["other"]);
  });

  it("undoes an answer and refuses a choice that is not offered", async () => {
    const home = await makeHome([rain]);
    await answerQuestion(home, "rain", { choice: "2 mm" });
    await assert.rejects(answerQuestion(home, "rain", { choice: "9 mm" }), /no longer offered/);
    assert.equal((await readQuestions(home))[0].answer?.choice, "2 mm");
    await assert.rejects(answerQuestion(home, "rain", { choice: "None of these" }), /Add a note/);
    await answerQuestion(home, "rain", { choice: "None of these", note: "Use soil moisture" });
    assert.match((await answerBriefing(home, "garden"))[0], /None of these\. Note: Use soil moisture/);
    assert.equal((await answerQuestion(home, "rain"))[0].answer, undefined);
    await assert.rejects(closeQuestion(home, "rain"), /no answer/);
  });

  it("skips malformed questions with a warning and handles a missing file", async () => {
    const home = await makeHome([{ ...rain, pick: "7 mm" }, "text", { ...rain, options: [{ label: "Only" }] }, { ...rain, project: "gone" }, rain]);
    const warnings: string[] = [];
    assert.equal((await readQuestions(home, warnings)).length, 1);
    assert.equal(warnings.length, 4);
    await fs.rm(path.join(home, "questions.yaml"));
    assert.deepEqual(await readQuestions(home), []);
  });

  it("serves files only from the questions folder", async () => {
    const home = await makeHome([rain]);
    await fs.writeFile(path.join(home, "questions", "a.png"), "x");
    await fs.symlink(path.join(home, "questions.yaml"), path.join(home, "questions", "link.png"));
    assert.ok(await questionFile(home, "a.png"));
    assert.equal(await questionFile(home, "../questions.yaml"), undefined);
    assert.equal(await questionFile(home, "link.png"), undefined);
    assert.equal(await questionFile(home, ""), undefined);
  });
});
