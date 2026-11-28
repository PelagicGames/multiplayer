// Copyright (C) 2026 Pelagic Games
((root) => {
  "use strict";
  const timers = [5, 10, 15, 30, 45, 60];

  function maxOptions(n) {
    if (!Number.isSafeInteger(n) || n < 3) throw new Error("At least three players are required.");
    return Math.ceil(Math.log2(n));
  }

  function shuffle(values, random = Math.random) {
    const result = [...values];
    for (let i = result.length - 1; i > 0; i -= 1) {
      const value = random();
      if (!Number.isFinite(value) || value < 0 || value >= 1) throw new Error("Invalid random value.");
      const j = Math.floor(value * (i + 1));
      [result[i], result[j]] = [result[j], result[i]];
    }
    return result;
  }

  function drawQuestion(bank, usedIds, n, random = Math.random) {
    const maximum = maxOptions(n);
    if (!bank.length) throw new Error("The question bank is empty.");
    const eligible = bank.filter((question) => question.options.length >= 2);
    if (!eligible.length) throw new Error("No playable questions are available.");
    let used = [...usedIds];
    let remaining = eligible.filter((question) => !used.includes(question.id));
    if (!remaining.length) {
      // Refill only after every playable question has appeared in this game.
      used = [];
      remaining = eligible;
    }
    const question = shuffle(remaining, random)[0];
    return {
      question: { id: question.id, prompt: question.prompt,
        options: shuffle(question.options, random).slice(0, maximum) },
      usedIds: [...used, question.id]
    };
  }

  function scoreRound(players, options, choices) {
    if (!players.length || options.length < 2) throw new Error("Invalid round.");
    const counts = options.map(() => 0);
    const selected = players.map((player) => {
      const choice = choices[player.id] ?? null;
      if (choice !== null && (!Number.isInteger(choice) || choice < 0 || choice >= options.length)) {
        throw new Error("An answer is outside the available options.");
      }
      if (choice !== null) counts[choice] += 1;
      return choice;
    });
    const bonus = counts.every((count) => count > 0)
      && counts.filter((count) => count === 1).length === 1;
    // A lone answer earns nothing unless it is the sole singleton and all options were used.
    const deltas = selected.map((choice) => choice === null ? null
      : counts[choice] === 1 && bonus ? 1 : -(counts[choice] - 1));
    const losses = deltas.filter((delta) => delta !== null).map((delta) => Math.max(0, -delta));
    // No selection is worse than the largest normal loss, not an extra vote for an option.
    const timeoutLoss = losses.length ? losses.reduce((largest, loss) => Math.max(largest, loss), 0) + 1 : players.length;
    const results = players.map((player, index) => {
      const delta = deltas[index] ?? -timeoutLoss;
      return { id: player.id, name: player.name, choice: selected[index],
        delta: delta === 0 ? 0 : delta, score: player.score + delta };
    });
    return { counts, results, gameOver: results.some((player) => player.score <= 0) };
  }

  function rankings(players) {
    let rank = 0;
    let previous = null;
    return [...players].sort((a, b) => b.score - a.score).map((player, index) => {
      if (player.score !== previous) rank = index + 1;
      previous = player.score;
      return { ...player, rank };
    });
  }

  function startGame(players, seconds) {
    maxOptions(players.length);
    if (!timers.includes(seconds)) throw new Error("Invalid round timer.");
    // A geometric popularity model puts 4N near ten rounds to the first eliminated score.
    return { phase: "reveal", players: players.map(({ id, name }) => ({
      id, name, score: 4 * players.length, left: false
    })), initialN: players.length, seconds, round: 0, usedIds: [],
    question: null, choices: {}, locked: [], result: null, deadline: null };
  }

  function nextRound(game, bank, now = Date.now(), random = Math.random) {
    if (game.phase !== "reveal") throw new Error("The current round is not finished.");
    const players = game.players.filter((player) => !player.left);
    const drawn = drawQuestion(bank, game.usedIds, players.length, random);
    // Freeze the voting roster for this round; scores still start from the original game N.
    return { ...game, ...drawn, phase: "question", round: game.round + 1,
      choices: {}, locked: [], result: null, deadline: now + game.seconds * 1000,
      roundIds: players.map((player) => player.id), roundN: players.length };
  }

  function selectAnswer(game, id, choice, lock, round, now = Date.now()) {
    if (game.phase !== "question" || round !== game.round || now >= game.deadline) {
      throw new Error("This round is no longer accepting answers.");
    }
    if (!game.roundIds.includes(id) || game.players.find((player) => player.id === id)?.left) {
      throw new Error("You are not playing in this round.");
    }
    if (game.locked.includes(id)) throw new Error("Your answer is already locked.");
    if (!Number.isInteger(choice) || choice < 0 || choice >= game.question.options.length) {
      throw new Error("Choose one of the displayed answers.");
    }
    return { ...game, choices: { ...game.choices, [id]: choice },
      locked: lock ? [...game.locked, id] : game.locked };
  }

  function finishRound(game) {
    if (game.phase !== "question") throw new Error("No round is awaiting answers.");
    const participants = game.roundIds.map((id) => game.players.find((player) => player.id === id));
    const result = scoreRound(participants, game.question.options, game.choices);
    return { ...game, phase: result.gameOver ? "over" : "reveal", result, deadline: null,
      players: game.players.map((player) => ({ ...player,
        score: result.results.find((entry) => entry.id === player.id)?.score ?? player.score })) };
  }

  // Each guest sees their own tentative choice, never another player's choice.
  function publicGame(game, id) {
    if (!game) return null;
    const { choices, ...visible } = game;
    return { ...visible, ownChoice: game.phase === "question" ? choices[id] ?? null : null };
  }

  // Reject malformed snapshots before the UI reads nested fields or renders received text.
  function validPublicGame(game, bank) {
    if (game === null) return true;
    const object = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
    if (!object(game) || !["question", "reveal", "over"].includes(game.phase)
      || typeof game.id !== "string" || game.id.length > 100 || "choices" in game
      || !Number.isSafeInteger(game.initialN) || game.initialN < 3
      || !Number.isSafeInteger(game.roundN) || game.roundN < 3
      || !timers.includes(game.seconds) || !Number.isSafeInteger(game.round) || game.round < 1
      || !Array.isArray(game.players) || !game.players.length
      || game.players.some((player) => !object(player) || typeof player.id !== "string"
        || typeof player.name !== "string" || !player.name || player.name.length > 40
        || !Number.isSafeInteger(player.score) || typeof player.left !== "boolean")) return false;
    const ids = game.players.map((player) => player.id);
    if (new Set(ids).size !== ids.length || !Array.isArray(game.roundIds)
      || new Set(game.roundIds).size !== game.roundIds.length || game.roundIds.some((id) => !ids.includes(id))
      || !Array.isArray(game.locked) || new Set(game.locked).size !== game.locked.length
      || game.locked.some((id) => !ids.includes(id))) return false;
    const original = bank.find((question) => question.id === game.question?.id);
    if (!original || game.question.prompt !== original.prompt || !Array.isArray(game.question.options)
      || game.question.options.length < 2 || game.question.options.length > maxOptions(game.roundN)
      || new Set(game.question.options).size !== game.question.options.length
      || game.question.options.some((option) => !original.options.includes(option))
      || !Array.isArray(game.usedIds) || new Set(game.usedIds).size !== game.usedIds.length
      || game.usedIds.some((id) => !bank.some((question) => question.id === id))) return false;
    const validChoice = (choice) => choice === null || (Number.isInteger(choice)
      && choice >= 0 && choice < game.question.options.length);
    if (!validChoice(game.ownChoice)) return false;
    if (game.phase === "question") return Number.isFinite(game.deadline) && game.result === null;
    if (game.deadline !== null) return false;
    if (game.cancelled === true && game.result === null) return true;
    return object(game.result) && Array.isArray(game.result.counts)
      && game.result.counts.length === game.question.options.length
      && game.result.counts.every((count) => Number.isSafeInteger(count) && count >= 0)
      && Array.isArray(game.result.results)
      && game.result.results.every((player) => object(player) && ids.includes(player.id)
        && typeof player.name === "string" && player.name.length <= 40
        && Number.isSafeInteger(player.delta) && Number.isSafeInteger(player.score) && validChoice(player.choice));
  }

  const api = { timers, maxOptions, shuffle, drawQuestion, scoreRound, rankings,
    startGame, nextRound, selectAnswer, finishRound, publicGame, validPublicGame };
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.AntiAffinityRules = api;
})(globalThis);
