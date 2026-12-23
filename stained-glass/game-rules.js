// Copyright (C) 2026 Pelagic Games
((root) => {
  "use strict";
  const modes = ["point", "region", "boundary"];
  const paneCounts = [16, 24, 40, 64, 100, 160, 256, 512, 1024, 2048];
  const defaults = { rounds: 4, seconds: 15, panes: [...paneCounts], mode: "point" };
  const integer = (value, min, max) => Number.isSafeInteger(value) && value >= min && value <= max;
  const object = (value) => value !== null && typeof value === "object" && !Array.isArray(value);

  function validSettings(settings) {
    return object(settings) && integer(settings.rounds, 1, 50) && integer(settings.seconds, 2, 120)
      && settings.mode === "point" && Array.isArray(settings.panes)
      && settings.panes.length === paneCounts.length
      && settings.panes.every((count, i) => count === paneCounts[i])
      && (settings.categories === undefined || (Array.isArray(settings.categories)
        && settings.categories.length > 0 && settings.categories.length <= 500
        && new Set(settings.categories).size === settings.categories.length
        && settings.categories.every((id) => typeof id === "string" && id.length > 0 && id.length <= 80)));
  }

  function points(stage, levels, order) {
    if (!integer(levels, 2, 11) || !integer(stage, 0, levels - 1) || !integer(order, 1, Number.MAX_SAFE_INTEGER)) {
      throw new Error("Invalid scoring stage or correct-answer order.");
    }
    return Math.floor(1000 * (levels - stage) / (levels * order));
  }

  function answerToken(answerId, salt) {
    let hash = 0x811c9dc5;
    const value = `${salt}:${answerId}`;
    for (let i = 0; i < value.length; i += 1) hash = Math.imul(hash ^ value.charCodeAt(i), 0x01000193);
    return (hash >>> 0).toString(16).padStart(8, "0");
  }

  function correct(answerId, image) {
    return answerToken(answerId, image.salt) === image.answerToken;
  }

  function choicesFor(image, answers) {
    return answers.filter((answer) => answer.category === image.category);
  }

  function revealAnswer(image, answers) {
    const matches = choicesFor(image, answers).filter((answer) => correct(answer.id, image));
    if (matches.length !== 1) throw new Error("The image must have exactly one answer in the answer pool.");
    return matches[0];
  }

  function shuffle(values, random) {
    const result = [...values];
    for (let i = result.length - 1; i > 0; i -= 1) {
      const value = random();
      if (!Number.isFinite(value) || value < 0 || value >= 1) throw new Error("Invalid random value.");
      const j = Math.floor(value * (i + 1));
      [result[i], result[j]] = [result[j], result[i]];
    }
    return result;
  }

  function createGame(players, settings, bank, id, solo = false, random = Math.random) {
    if (!validSettings(settings)) throw new Error("Check the round count and interval. Detail levels and point colouring are fixed.");
    if (settings.categories) bank = bank.filter((image) => settings.categories.includes(image.category));
    if (!Array.isArray(players) || players.length < (solo ? 1 : 2) || (solo && players.length !== 1)
      || new Set(players.map((p) => p.id)).size !== players.length
      || !players.every((p) => typeof p.id === "string" && typeof p.name === "string" && p.name.trim())) {
      throw new Error("Connect at least two players, or choose solo.");
    }
    if (!bank.length || typeof id !== "string") throw new Error("Missing image bank or game identity.");
    const deck = [];
    while (deck.length < settings.rounds) {
      const batch = shuffle(bank.map((image) => image.id), random);
      if (batch.length > 1 && batch[0] === deck.at(-1)) [batch[0], batch[1]] = [batch[1], batch[0]];
      deck.push(...batch);
    }
    return { id, solo, settings: { ...settings, panes: [...settings.panes] }, deck: deck.slice(0, settings.rounds),
      phase: "reveal", round: 0, imageId: null, stage: 0, seed: 0, deadline: null, startsAt: null,
      players: players.map(({ id: playerId, name }) => ({ id: playerId, name, score: 0, left: false })),
      solved: [], ready: [], cancelled: false };
  }

  function nextRound(game, seed) {
    if (game.phase !== "reveal" || game.round >= game.settings.rounds || !integer(seed, 0, 0xffffffff)) {
      throw new Error("The next round is not available.");
    }
    return { ...game, phase: "loading", round: game.round + 1, imageId: game.deck[game.round],
      seed, stage: 0, deadline: null, startsAt: null, solved: [], ready: [] };
  }

  function ready(game, id, round) {
    if (game.phase !== "loading" || round !== game.round || !game.players.some((p) => p.id === id && !p.left)) {
      throw new Error("This ready message does not belong to the current round.");
    }
    return { ...game, ready: [...new Set([...game.ready, id])] };
  }

  function begin(game, now, leadMilliseconds = 0) {
    if (game.phase !== "loading" || !Number.isFinite(now) || !integer(leadMilliseconds, 0, 10000)) {
      throw new Error("The round cannot start.");
    }
    const startsAt = now + leadMilliseconds;
    return { ...game, phase: "playing", startsAt, deadline: startsAt + game.settings.seconds * 1000 };
  }

  function stageAt(game, now) {
    if (game.phase !== "playing" || !Number.isFinite(now)) throw new Error("No timed round is active.");
    return Math.max(0, Math.min(game.settings.panes.length, Math.floor((now - game.startsAt) / (game.settings.seconds * 1000))));
  }

  function finish(game) {
    return { ...game, phase: game.round === game.settings.rounds ? "over" : "reveal", deadline: null };
  }

  function advance(game, now) {
    let result = game;
    while (result.phase === "playing" && now >= result.deadline) {
      result = result.stage === result.settings.panes.length ? finish(result)
        : { ...result, stage: result.stage + 1, deadline: result.deadline + result.settings.seconds * 1000 };
    }
    return result;
  }

  function guess(game, id, answerId, round, stage, bank, answers, now) {
    if (game.phase !== "playing" || now < game.startsAt || now >= game.deadline || round !== game.round || stage !== game.stage) {
      throw new Error("The image has advanced. Guess again at the current detail level.");
    }
    if (!game.players.some((p) => p.id === id && !p.left) || game.solved.some((entry) => entry.id === id)) {
      throw new Error("You have already solved this round or left the game.");
    }
    const image = bank.find((entry) => entry.id === game.imageId);
    if (!image) throw new Error("Unknown image.");
    if (!choicesFor(image, answers).some((answer) => answer.id === answerId)) {
      throw new Error("Choose an answer from the current category's shortlist.");
    }
    if (!correct(answerId, image)) return { game, correct: false, points: 0 };
    const order = game.solved.length + 1;
    const award = points(game.stage, game.settings.panes.length + 1, order);
    let result = { ...game, solved: [...game.solved, { id, stage: game.stage, order, points: award }],
      players: game.players.map((p) => p.id === id ? { ...p, score: p.score + award } : p) };
    if (result.players.filter((p) => !p.left).every((p) => result.solved.some((entry) => entry.id === p.id))) {
      result = finish(result);
    }
    return { game: result, correct: true, points: award };
  }

  function updateRoster(game, roster) {
    if (!game) return null;
    const present = new Set(roster.map((p) => p.id));
    const players = game.players.map((p) => ({ ...p, left: p.left || !present.has(p.id) }));
    let result = { ...game, players };
    if (["playing", "loading"].includes(game.phase)) {
      if (players.filter((p) => !p.left).length < (game.solo ? 1 : 2)) {
        result = { ...result, phase: "over", cancelled: true, deadline: null };
      } else if (game.phase === "playing" && players.filter((p) => !p.left)
        .every((p) => game.solved.some((entry) => entry.id === p.id))) result = finish(result);
    }
    return result;
  }

  function publicGame(game, bank, answers) {
    if (!game) return null;
    const { deck, ready, ...view } = game;
    const image = bank.find((entry) => entry.id === game.imageId);
    return { ...view, answer: ["reveal", "over"].includes(game.phase) && image ? revealAnswer(image, answers).name : null };
  }

  function validPublicGame(game, bank, answers) {
    if (game === null) return true;
    if (!object(game) || !validSettings(game.settings) || typeof game.id !== "string"
      || typeof game.solo !== "boolean" || typeof game.cancelled !== "boolean"
      || !["loading", "playing", "reveal", "over"].includes(game.phase)
      || !integer(game.round, 1, game.settings.rounds)
      || !bank.some((image) => image.id === game.imageId)
      || !integer(game.stage, 0, game.settings.panes.length) || !integer(game.seed, 0, 0xffffffff)
      || (game.phase === "playing" ? !Number.isFinite(game.deadline) : game.deadline !== null)
      || (game.phase === "loading" || (game.cancelled && game.startsAt === null)
        ? game.startsAt !== null : !Number.isFinite(game.startsAt))
      || (game.phase === "playing" && game.deadline !== game.startsAt + (game.stage + 1) * game.settings.seconds * 1000)
      || !Array.isArray(game.players) || !game.players.length
      || new Set(game.players.map((p) => p?.id)).size !== game.players.length
      || !game.players.every((p) => object(p) && typeof p.id === "string" && p.id.length <= 100
        && typeof p.name === "string" && p.name.length > 0 && p.name.length <= 40
        && integer(p.score, 0, 50000) && typeof p.left === "boolean")
      || !Array.isArray(game.solved) || game.solved.length > game.players.length
      || new Set(game.solved.map((p) => p?.id)).size !== game.solved.length
      || !game.solved.every((entry, i) => object(entry) && game.players.some((p) => p.id === entry.id)
        && integer(entry.stage, 0, game.stage) && entry.order === i + 1
        && entry.points === points(entry.stage, game.settings.panes.length + 1, entry.order))) return false;
    const image = bank.find((entry) => entry.id === game.imageId);
    return (!game.settings.categories || game.settings.categories.includes(image.category))
      && game.answer === (["reveal", "over"].includes(game.phase) ? revealAnswer(image, answers).name : null);
  }

  function rankings(players) {
    let rank = 0, previous = null;
    return [...players].sort((a, b) => b.score - a.score).map((player, i) => {
      if (player.score !== previous) rank = i + 1;
      previous = player.score;
      return { ...player, rank };
    });
  }

  const api = { defaults, modes, paneCounts, validSettings, points, answerToken, correct, choicesFor, revealAnswer, createGame, nextRound,
    ready, begin, stageAt, advance, guess, updateRoster, publicGame, validPublicGame, rankings };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.StainedGlassRules = api;
})(typeof window === "undefined" ? globalThis : window);
