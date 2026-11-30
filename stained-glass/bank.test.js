// Copyright (C) 2026 Pelagic Games
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { createHash } = require("node:crypto");
const bank = require("./bank.js");
const provenance = require("./bank-provenance.json");
const rules = require("./game-rules.js");
const { search, normalize } = require("../shared/answer-input.js");

test("five curated categories each have 25 ready answers and 100 unique same-category decoys", () => {
  assert.equal(bank.answers.length, 625);
  assert.equal(new Set(bank.answers.map((a) => a.id)).size, 625);
  assert.deepEqual(bank.coverage.categories.map((c) => c.id), ["art", "landmarks", "animals", "food-drink", "objects"]);
  assert.equal(bank.coverage.selected, 125);
  assert.equal(bank.questions.length, 125);
  assert.equal(bank.coverage.ready, bank.questions.length);
  assert.equal(bank.coverage.pending, provenance.pending.length);
  assert.equal(bank.coverage.ready + bank.coverage.pending, 125);
  assert.equal(bank.coverage.pending, 0);
  assert.ok(bank.answers.every((a) => a.name.trim() && a.aliases.length && a.source.startsWith("https://")));
  for (const category of bank.coverage.categories) {
    const choices = bank.answers.filter((a) => a.category === category.id);
    const ready = bank.questions.filter((q) => q.category === category.id);
    const pending = provenance.pending.filter((q) => q.category === category.id);
    assert.equal(choices.length, 125);
    assert.equal(new Set(choices.map((a) => normalize(a.name))).size, 125);
    assert.equal(category.ready, ready.length);
    assert.equal(ready.length, 25);
    assert.equal(category.pending, pending.length);
    const selectedNames = new Set([...ready.map((q) => rules.revealAnswer(q, bank.answers).name),
      ...pending.map((q) => q.name)]);
    assert.equal(selectedNames.size, 25);
    assert.ok([...selectedNames].every((name) => choices.some((a) => a.name === name)));
    assert.equal(choices.filter((a) => !selectedNames.has(a.name)).length, 100);
  }
});

test("credit reference links resolve and repeated licence targets are defined once", () => {
  const markdown = fs.readFileSync(path.join(__dirname, "BANK-ATTRIBUTION.md"), "utf8");
  const definitions = [...markdown.matchAll(/^\[([^\]]+)\]: <([^>]+)>$/gm)];
  const targets = definitions.map((match) => match[2]);
  const urls = [...markdown.matchAll(/<([^>]+)>|\]\((https?:\/\/[^)]+)\)/g)]
    .map((match) => match[1] || match[2]);
  assert.equal(new Set(targets).size, targets.length);
  const references = new Map(definitions.map((match) => [match[1], match[2]]));
  for (const match of markdown.matchAll(/\[[^\]\n]+\]\[([^\]\n]+)\]/g)) {
    assert.ok(references.has(match[1]), `Undefined credit reference: ${match[1]}`);
  }
  for (const url of new Set(Object.values(provenance.sources).map((source) => source.licenseURL))) {
    assert.equal(targets.filter((target) => target === url).length, 1);
    assert.equal(urls.filter((target) => target === url).length, 1, `Repeated licence URL: ${url}`);
  }
});

test("archived album and poster proposals retain 25 selections and 100 decoys outside the bank", () => {
  const markdown = fs.readFileSync(path.join(__dirname, "PROPOSED-CATEGORIES.md"), "utf8");
  for (const name of ["Album covers", "Film / TV posters"]) {
    const section = markdown.split(/^## /m).find((part) => part.startsWith(`${name}\n`));
    assert.ok(section, `Missing archived category: ${name}`);
    const groups = section.split(/^### /m);
    const selected = groups.find((part) => part.startsWith("Selected question proposals (25)\n"));
    const decoys = groups.find((part) => part.startsWith("Decoys (100)\n"));
    assert.ok(selected && decoys, `Missing archived selections or decoys: ${name}`);
    const selectedNames = [...selected.matchAll(/^- (.+?) (?:-|\u2014) /gm)].map((match) => match[1]);
    const decoyNames = [...decoys.matchAll(/^- (.+?) (?:-|\u2014) /gm)].map((match) => match[1]);
    assert.equal(selectedNames.length, 25);
    assert.equal(decoyNames.length, 100);
    assert.equal(new Set([...selectedNames, ...decoyNames]).size, 125);
  }
  assert.ok(!bank.answers.some((answer) => ["albums", "film-tv"].includes(answer.category)));
});

test("ready images have one matching answer, selectable only from their own category", () => {
  assert.equal(new Set(bank.questions.map((q) => q.id)).size, bank.questions.length);
  for (const question of bank.questions) {
    const matches = bank.answers.filter((answer) => rules.correct(answer.id, question));
    assert.equal(matches.length, 1, `${question.id} must have one unambiguous pool answer`);
    assert.equal(matches[0].category, question.category);
    const choices = rules.choicesFor(question, bank.answers);
    assert.equal(choices.length, 125);
    assert.ok(choices.every((answer) => answer.category === question.category));
    assert.ok(search(choices, matches[0].name).some((match) => match.item.id === matches[0].id),
      `${question.id}'s answer must be selectable by its full title`);
  }
});

test("questions have opaque assets, pinned bytes and documented reusable image rights", () => {
  for (const question of bank.questions) {
    assert.deepEqual(Object.keys(question).sort(), ["answerToken", "category", "id", "salt", "src"]);
    assert.match(question.src, /^\.\/assets\/questions\/[a-f0-9]{64}\.(jpg|png|webp)$/);
    assert.match(question.answerToken, /^[0-9a-f]{8}$/);
    const image = fs.readFileSync(path.join(__dirname, question.src));
    const answer = rules.revealAnswer(question, bank.answers);
    const source = provenance.sources[`${answer.category}:${answer.name}`];
    assert.equal(source.localAsset, question.src);
    assert.equal(source.sha256, createHash("sha256").update(image).digest("hex"));
    assert.match(source.license, /^(Public domain|CC0|CC BY(?:-SA)? \d(?:\.\d)?(?: [a-z]{2})?)$/);
    assert.ok(source.licenseURL.startsWith("https://") && source.rightsEvidence);
    if (question.src.endsWith(".jpg")) assert.equal(image.subarray(0, 2).toString("hex"), "ffd8");
    else if (question.src.endsWith(".png")) assert.equal(image.subarray(0, 8).toString("hex"), "89504e470d0a1a0a");
    else assert.equal(image.subarray(8, 12).toString(), "WEBP");
    assert.ok(image.length > 1024, `${question.id} must contain a real image`);
  }
});

test("all five original comparison subjects are present in the shared question bank", () => {
  for (const name of ["Mona Lisa", "The Starry Night", "The Great Wave off Kanagawa",
    "Earth (The Blue Marble)", "Statue of Liberty"]) {
    const answer = bank.answers.find((a) => a.name === name || a.aliases.includes(name));
    assert.ok(answer, `${name} must remain selectable`);
    assert.equal(bank.questions.filter((q) => rules.correct(answer.id, q)).length, 1);
  }
});

test("the direct-access comparison has no incoming links from other HTML pages", () => {
  function check(directory) {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      if (entry.name.startsWith(".") || entry.name === "node_modules") continue;
      const filename = path.join(directory, entry.name);
      if (entry.isDirectory()) check(filename);
      else if (entry.name.endsWith(".html") && filename !== path.join(__dirname, "compare.html")) {
        assert.doesNotMatch(fs.readFileSync(filename, "utf8"), /href=["'][^"']*compare\.html/i, filename);
      }
    }
  }
  check(path.join(__dirname, ".."));
});
