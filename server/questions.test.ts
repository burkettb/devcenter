import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";
import YAML from "yaml";
import { answerBriefing, answerQuestion, applyAnswers, applyInstructions, questionFile, readQuestions } from "./questions";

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
  it("saves an answer and tells only that project what it was", async () => {
    const home = await makeHome([rain, { ...rain, id: "other", project: "notes" }]);
    assert.deepEqual(await answerBriefing(home, "garden"), []);
    await answerQuestion(home, "rain", { choice: "5 mm", note: "Try 4 in summer" });
    const [line, waiting] = await answerBriefing(home, "garden");
    assert.match(line, /skip a watering\? → 5 mm\. Note: Try 4 in summer .*don't start work/);
    assert.match(waiting, /1 board answer is waiting.*question apply/);
    assert.deepEqual(await answerBriefing(home, "notes"), [waiting]);
    assert.match(await fs.readFile(path.join(home, "questions.yaml"), "utf8"), /source: kept/);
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
  });

  it("notes every answer, clears only answered questions, and hands picks to their conversation once", async () => {
    const link = "t3-thread://v2/env/one";
    const home = await makeHome([
      { ...rain, link }, { ...rain, id: "soil", question: "Which soil?", link, then: "" },
      { ...rain, id: "shed", question: "Paint the shed?", link: "t3-thread://v2/env/two" },
      { ...rain, id: "hose", project: "notes", question: "New hose?" }, { ...rain, id: "open", question: "Still open?" }
    ]);
    const decisions = (project: string) => path.join(home, "projects", project, ".devcenter", "decisions.md");
    await fs.mkdir(path.dirname(decisions("garden")), { recursive: true });
    await fs.writeFile(decisions("garden"), "# Decisions\n\n## Older\n\nKept.\n");
    await answerQuestion(home, "rain", { choice: "5 mm" });
    await answerQuestion(home, "soil", { choice: "2 mm", note: "Sandy\n## not a heading" });
    await answerQuestion(home, "shed", { choice: "None of these", note: "Not ready" });
    await answerQuestion(home, "hose", { choice: "2 mm" });
    const before = await fs.readFile(path.join(home, "questions.yaml"), "utf8");

    const applied = await applyAnswers(home);
    assert.equal(applied.noted.length, 4);
    assert.deepEqual((await readQuestions(home)).map(({ id }) => id), ["open"]);
    const garden = await fs.readFile(decisions("garden"), "utf8");
    assert.match(garden, /Kept\.\n\n## \d{4}-\d\d-\d\d How much rain/);
    assert.match(garden, /> Sandy\n> ## not a heading/);
    assert.match(garden, /Paint the shed\?\n\nNot decided\..*\n\n> Not ready/);
    assert.match(await fs.readFile(decisions("notes"), "utf8"), /^# Decisions\n\n.*New hose\?\n\nAnswer: 2 mm\n$/);

    // The unready answer and the one without a conversation are notes only.
    assert.deepEqual(applied.handoffs.map((handoff) => handoff.link), [link]);
    assert.match(applied.handoffs[0].message, /Answer: 5 mm[^]*Set the threshold[^]*Which soil\?[^]*don't approve a push/);
    const printed = applyInstructions(applied).join("\n");
    assert.match(printed, /only if the conversation is still open/);
    assert.doesNotMatch(printed, /env\/two/);

    // A crash before the questions were cleared leaves them behind. Rerunning adds nothing.
    await fs.writeFile(path.join(home, "questions.yaml"), before);
    await applyAnswers(home);
    assert.equal(await fs.readFile(decisions("garden"), "utf8"), garden);
    assert.deepEqual(applyInstructions(await applyAnswers(home)), ["No answers are waiting."]);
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
