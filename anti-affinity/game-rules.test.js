// Copyright (C) 2026 Pelagic Games
const test = require("node:test");
const assert = require("node:assert/strict");
const rules = require("./game-rules.js");
const bank = require("./questions.js");
const players = (n, score = 100) => Array.from({ length: n }, (_, index) => ({
  id: `p${index}`, name: `Player ${index + 1}`, score
}));
const vote = (values) => Object.fromEntries(values.map((value, index) => [`p${index}`, value]));

test("matching losses and the conditional singleton bonus include unused options", () => {
  assert.deepEqual(rules.scoreRound(players(3), ["A", "B"], vote([0, 0, 1])).results.map((p) => p.delta), [-1, -1, 1]);
  assert.deepEqual(rules.scoreRound(players(4), ["A", "B", "C"], vote([0, 0, 1, 2])).results.map((p) => p.delta), [-1, -1, 0, 0]);
  assert.deepEqual(rules.scoreRound(players(4), ["A", "B", "C"], vote([0, 0, 0, 1])).results.map((p) => p.delta), [-2, -2, -2, 0]);
  assert.deepEqual(rules.scoreRound(players(3), ["A", "B"], vote([0, 0, 0])).counts, [3, 0]);
});

test("unselected timeouts lose more than the largest normal loss; selected answers still count", () => {
  const result = rules.scoreRound(players(5), ["A", "B", "C"], vote([0, 0, 0, 1, null]));
  assert.deepEqual(result.results.map((p) => p.delta), [-2, -2, -2, 0, -3]);
  assert.deepEqual(result.counts, [3, 1, 0]);
  assert.deepEqual(rules.scoreRound(players(3), ["A", "B"], {}).results.map((p) => p.delta), [-3, -3, -3]);
  assert.deepEqual(rules.scoreRound(players(3), ["A", "B"], vote([0, 1, null])).results.map((p) => p.delta), [0, 0, -1]);
});

test("scores are simultaneous, can be negative, and ranking preserves ties", () => {
  const result = rules.scoreRound(players(3, 1), ["A", "B"], vote([0, 0, 0]));
  assert.equal(result.gameOver, true);
  assert.deepEqual(result.results.map((p) => p.score), [-1, -1, -1]);
  const ranked = rules.rankings([{ id: "a", score: 0 }, { id: "b", score: 5 }, { id: "c", score: 5 }, { id: "d", score: -1 }]);
  assert.deepEqual(ranked.map((p) => [p.id, p.rank]), [["b", 1], ["c", 1], ["a", 3], ["d", 4]]);
});

test("the bank has around 200 valid original prompts and supports smaller option sets", () => {
  assert(bank.length >= 190 && bank.length <= 210);
  assert.equal(new Set(bank.map((q) => q.id)).size, bank.length);
  assert.equal(new Set(bank.map((q) => q.prompt)).size, bank.length);
  for (const question of bank) {
    assert(question.prompt && question.source);
    assert(question.options.length >= 2);
    assert.equal(new Set(question.options).size, question.options.length);
  }
  const small = bank.find((q) => q.options.length === 2);
  const drawn = rules.drawQuestion([small], [], 64, () => 0.2);
  assert.equal(drawn.question.options.length, 2);
  const larger = bank.find((q) => q.options.length >= 8);
  for (const [n, expected] of [[3, 2], [4, 2], [5, 3], [8, 3], [9, 4], [32, 5]]) {
    assert.equal(rules.drawQuestion([larger], [], n).question.options.length, expected);
  }
});

test("question draws never repeat before exhaustion and vary option subsets between games", () => {
  let used = [];
  const seen = new Set();
  for (let i = 0; i < bank.length; i += 1) {
    const drawn = rules.drawQuestion(bank, used, 5);
    assert(!seen.has(drawn.question.id));
    seen.add(drawn.question.id);
    used = drawn.usedIds;
    assert.equal(new Set(drawn.question.options).size, drawn.question.options.length);
  }
  const refilled = rules.drawQuestion(bank, used, 3);
  assert.equal(refilled.usedIds.length, 1);
  const question = bank.find((q) => q.options.length >= 8);
  assert.notDeepEqual(rules.drawQuestion([question], [], 3, () => 0).question.options,
    rules.drawQuestion([question], [], 3, () => 0.999).question.options);
});

test("rounds lock answers, reject stale/late/invalid actions and hide other choices", () => {
  const initial = { ...rules.startGame(players(3), 5), id: "game" };
  assert(initial.players.every((p) => p.score === 12));
  let game = rules.nextRound(initial, bank, 1000);
  game = rules.selectAnswer(game, "p0", 0, false, 1, 1001);
  game = rules.selectAnswer(game, "p1", 1, true, 1, 1002);
  const publicState = rules.publicGame(game, "p0");
  assert.equal(publicState.ownChoice, 0);
  assert(!("choices" in publicState));
  assert.equal(publicState.result, null);
  assert(rules.validPublicGame(publicState, bank));
  assert(!rules.validPublicGame({ ...publicState, choices: game.choices }, bank));
  assert(!rules.validPublicGame({ ...publicState, question: { ...publicState.question, options: ["Invalid", "Options"] } }, bank));
  assert.throws(() => rules.selectAnswer(game, "p1", 0, false, 1, 1003), /already locked/);
  assert.throws(() => rules.selectAnswer(game, "p2", 0, false, 0, 1003), /no longer/);
  assert.throws(() => rules.selectAnswer(game, "p2", 0, false, 1, 6000), /no longer/);
  assert.throws(() => rules.selectAnswer(game, "outsider", 0, true, 1, 1003), /not playing/);
  assert.throws(() => rules.selectAnswer(game, "p2", 8, true, 1, 1003), /displayed/);
  game = rules.finishRound(game);
  assert.equal(game.players[0].score, 12);
  assert.equal(game.players[1].score, 12);
  assert.equal(game.players[2].score, 11);
  assert(rules.validPublicGame(rules.publicGame(game, "p0"), bank));
  const restarted = rules.startGame(players(5), 15);
  assert(restarted.players.every((p) => p.score === 20));
  assert.deepEqual(restarted.usedIds, []);
});
