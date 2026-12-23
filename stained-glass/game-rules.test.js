// Copyright (C) 2026 Pelagic Games
const test = require("node:test");
const assert = require("node:assert/strict");
const rules = require("./game-rules.js");
const answers = [{ id: "a-mona", name: "Mona Lisa", credit: "Artist", category: "art" },
  { id: "a-earth", name: "Earth", credit: "Photographer", category: "art" },
  { id: "a-decoy", name: "Decoy", category: "art" },
  { id: "a-object", name: "Object", category: "objects" }];
const bank = answers.slice(0, 2).map((answer, i) => ({ id: `q-${i}`, salt: `salt-${i}`,
  answerToken: rules.answerToken(answer.id, `salt-${i}`), src: `./assets/questions/${i}.jpg`, category: answer.category }));
const players = [{ id: "a", name: "Alice" }, { id: "b", name: "Bob" }, { id: "c", name: "Cara" }];
const settings = { ...rules.defaults, rounds: 2 };
function playing(solo = false) {
  const game = rules.createGame(solo ? players.slice(0, 1) : players, settings, bank, "game", solo, () => 0.5);
  return rules.begin(rules.nextRound(game, 42), 1000);
}
const answerFor = (game) => rules.revealAnswer(bank.find((image) => image.id === game.imageId), answers).id;
const guess = (game, id, answer, now, stage = game.stage, round = game.round) =>
  rules.guess(game, id, answer, round, stage, bank, answers, now);

test("category selections restrict the deck and snapshots, rejecting empty or malformed selections", () => {
  const mixed = [...bank, { ...bank[0], id: "object-image", category: "objects",
    salt: "object", answerToken: rules.answerToken("a-object", "object") }];
  const selected = { ...settings, rounds: 5, categories: ["objects"] };
  const game = rules.createGame(players, selected, mixed, "custom", false, () => 0.5);
  assert.deepEqual(game.deck, Array(5).fill("object-image"));
  const active = rules.nextRound(game, 42);
  const snapshot = rules.publicGame(active, mixed, answers);
  assert(rules.validPublicGame(snapshot, mixed, answers));
  assert(!rules.validPublicGame({ ...snapshot, settings: { ...selected, categories: ["art"] } }, mixed, answers));
  assert(!rules.validSettings({ ...settings, categories: [] }));
  assert(!rules.validSettings({ ...settings, categories: ["art", "art"] }));
  assert.throws(() => rules.createGame(players, { ...settings, categories: ["missing"] }, mixed, "empty"), /Missing image bank/);
});

test("linear level scoring and global reciprocal order include all ten panes and the original", () => {
  assert.equal(rules.points(0, 5, 1), 1000);
  assert.equal(rules.points(1, 5, 2), 400);
  assert.equal(rules.points(10, 11, 1), 90);
  assert.equal(rules.points(10, 11, 2), 45);
  assert.throws(() => rules.points(11, 11, 1));
  let game = playing();
  const answer = answerFor(game);
  game = guess(game, "a", answer, 1001).game;
  game = rules.advance(game, 16000);
  assert.equal(guess(game, "b", answer, 16001).points, 454);
});

test("wrong pool selections do not score; unknown IDs, duplicates and stale guesses are rejected", () => {
  const game = playing(), answer = answerFor(game);
  assert.equal(guess(game, "a", "a-decoy", 1001).game, game);
  assert.throws(() => guess(game, "a", "made-up", 1001), /shortlist/);
  assert.throws(() => guess(game, "a", "a-object", 1001), /current category/);
  assert.deepEqual(rules.choicesFor(bank[0], answers).map((answer) => answer.id), ["a-mona", "a-earth", "a-decoy"]);
  assert.throws(() => guess(game, "a", answer, 1001, 0, 0));
  assert.throws(() => guess(game, "a", answer, 16000));
  const solved = guess(game, "a", answer, 1001).game;
  assert.throws(() => guess(solved, "a", answer, 1002));
});

test("automatic stages give all ten pane counts and the original a full interval", () => {
  const game = playing();
  assert.equal(rules.advance(game, 15999).stage, 0);
  const original = rules.advance(game, 151000);
  assert.equal(original.stage, 10);
  assert.equal(original.phase, "playing");
  assert.equal(original.deadline, 166000);
  assert.equal(guess(original, "a", answerFor(game), 151001).points, 90);
  const ended = rules.advance(game, 166000);
  assert.equal(ended.phase, "reveal");
  assert.equal(ended.deadline, null);
});

test("scheduled starts prevent early guesses and allow locally timed stage display", () => {
  const game = rules.begin(rules.nextRound(rules.createGame(players, settings, bank, "scheduled"), 10), 1000, 1000);
  assert.throws(() => guess(game, "a", answerFor(game), 1999));
  assert.equal(guess(game, "a", answerFor(game), 2000).points, 1000);
  assert.equal(rules.stageAt(game, 16999), 0);
  assert.equal(rules.stageAt(game, 17000), 1);
  assert.equal(rules.stageAt(game, 1000000), 10);
});

test("solo ends early, the final round ends the game and shuffled banks refill without adjacent repeats", () => {
  let game = playing(true);
  game = guess(game, "a", answerFor(game), 1001).game;
  assert.equal(game.phase, "reveal");
  game = rules.begin(rules.nextRound(game, 44), 2000);
  game = rules.advance(game, 1000000);
  assert.equal(game.phase, "over");
  assert.equal(game.players[0].score, 1000);
  const long = rules.createGame(players, { ...settings, rounds: 12 }, bank, "long", false, () => 0.5);
  assert.equal(new Set(long.deck.slice(0, bank.length)).size, bank.length);
  assert.ok(long.deck.every((id, i) => i === 0 || id !== long.deck[i - 1]));
});

test("disconnects retain seats and departures preserve previously awarded correct-answer order", () => {
  let game = playing(), answer = answerFor(game);
  game = guess(game, "a", answer, 1001).game;
  game = rules.updateRoster(game, [{ ...players[0], connected: false }, players[1], players[2]]);
  assert.equal(game.players[0].left, false);
  game = rules.updateRoster(game, players.slice(1));
  assert.equal(game.players[0].left, true);
  const next = guess(game, "b", answer, 1002);
  assert.equal(next.points, 500);
  assert.equal(rules.updateRoster(next.game, [players[1]]).cancelled, true);
});

test("settings enforce fixed point-sampled levels and active snapshots do not reveal answers", () => {
  assert.equal(rules.validSettings(settings), true);
  assert.equal(rules.validSettings({ ...settings, mode: "region" }), false);
  assert.equal(rules.validSettings({ ...settings, panes: settings.panes.slice(0, 9) }), false);
  assert.equal(rules.validSettings({ ...settings, panes: [8, ...settings.panes.slice(1)] }), false);
  let game = playing();
  const snapshot = rules.publicGame(game, bank, answers);
  assert.equal(rules.validPublicGame(snapshot, bank, answers), true);
  assert.equal(snapshot.answer, null);
  assert.equal("deck" in snapshot, false);
  assert.equal("ready" in snapshot, false);
  assert.equal(rules.validPublicGame({ ...snapshot, stage: 11 }, bank, answers), false);
  game = rules.advance(game, 1000000);
  assert.equal(rules.validPublicGame(rules.publicGame(game, bank, answers), bank, answers), true);
  const loading = rules.nextRound(rules.createGame(players, settings, bank, "failed"), 12);
  const failed = { ...loading, phase: "over", cancelled: true };
  assert.equal(rules.validPublicGame(rules.publicGame(failed, bank, answers), bank, answers), true);
  assert.deepEqual(rules.rankings([{ score: 20 }, { score: 20 }, { score: 10 }]).map((p) => p.rank), [1, 1, 3]);
});
