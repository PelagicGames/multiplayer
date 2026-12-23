// Copyright (C) 2026 Pelagic Games
(() => {
  "use strict";
  const rules = window.StainedGlassRules, builtIn = window.StainedGlassBank;
  let bank = builtIn.questions, answers = builtIn.answers, coverage = builtIn.coverage;
  let bankVersion = builtIn.version;
  window.StainedGlassImages = bank;
  const renderer = window.StainedGlassRenderer;
  const $ = (id) => document.getElementById(id);
  $("bank-status").textContent = `${coverage.ready} of ${coverage.selected} selected question images ready. ${
    coverage.categories.map((category) => `${category.name}: ${category.ready}/${category.selected}`).join("; ")}.${
    coverage.pending ? " Missing images await documented reuse rights and are excluded from play." : ""}`;
  let solo = false, joining = false, inviteBusy = false;
  let game = null, visible = null, settings = { ...rules.defaults, panes: [...rules.defaults.panes] };
  let serial = 0, received = { epoch: 0, serial: 0 }, clockOffset = 0;
  let clockSample = Infinity, clockRound = "", loadingSince = 0;
  let preparation = "", preparedKey = "", readySent = "", displayed = "", roundKey = "";
  let prepared = [], generation = 0, pending = false;
  let revealTimer = null, revealAt = null;
  const answerInput = new window.AnswerSearch.AnswerInput({
    input: $("guess"), list: $("guess-results"),
    getItems: () => visible ? rules.choicesFor(bank.find((image) => image.id === visible.imageId), answers) : [],
    onChange() { render(); },
    onSelect() { render(); }
  });
  const owner = () => solo || room.role === "host";
  const open = () => !game || game.phase === "over";
  const seed = () => crypto.getRandomValues(new Uint32Array(1))[0];
  const key = (view) => `${view.id}:${view.round}:${view.seed}:${view.settings.mode}:${view.settings.panes.join(",")}`;
  const roster = () => solo ? [{ id: room.id, name: game.players[0].name, connected: true }] : room.roster;

  function error(cause) {
    console.error("Stained Glass:", cause);
    $("error").textContent = cause instanceof Error ? cause.message : String(cause);
    $("error").hidden = false;
  }

  const room = new window.PeerRoom({
    gameId: "stained-glass-v2", canJoin: open,
    getTransferState: () => ({ game, settings, serial, bankVersion }),
    onTransfer(payload) {
      if (!payload || payload.bankVersion !== bankVersion
        || !rules.validSettings(payload.settings) || !Number.isSafeInteger(payload.serial)
        || (payload.game && (payload.game.phase !== "over"
          || !rules.validPublicGame(rules.publicGame(payload.game, bank, answers), bank, answers)
          || !Array.isArray(payload.game.deck) || payload.game.deck.length !== payload.game.settings.rounds
          || !payload.game.deck.every((id) => bank.some((image) => image.id === id))))) {
        throw new Error("Invalid transferred Stained Glass game.");
      }
      settings = payload.settings;
      serial = payload.serial;
      game = room.role === "host" ? payload.game : null;
      visible = payload.game ? rules.publicGame(payload.game, bank, answers) : null;
      received = { epoch: room.epoch, serial: 0 };
      clockSample = Infinity;
      clockRound = "";
      $("invite-area").hidden = true;
      fillSettings();
    },
    onRoster() {
      if (room.role === "host") {
        game = rules.updateRoster(game, room.roster);
        maybeBegin();
        publish();
      } else render();
    },
    onMessage: message,
    onStatus: render,
    onError: error
  });
  let contentPicker;
  const content = window.PackSession.forRoom({
    room, game: "stained-glass",
    install(prepared) {
      const config = prepared.config;
      bankVersion = config ? "custom-v1" : builtIn.version;
      answers = config ? config.images.map((image) => ({
        id: image.id, name: image.answer, aliases: image.aliases || [], category: image.category,
        credit: image.credit || "Custom image; supplied by the host"
      })) : builtIn.answers;
      bank = config ? config.images.map((image) => ({
        id: image.id, src: prepared.resolve(image.src), category: image.category,
        salt: image.id, answerToken: rules.answerToken(image.id, image.id)
      })) : builtIn.questions;
      coverage = config ? { categories: [...new Set(config.images.map((image) => image.category))].map((id) => ({ id, name: id })) }
        : builtIn.coverage;
      window.StainedGlassImages = bank;
      renderer.clear();
      reset();
      settings = { ...rules.defaults, panes: [...rules.defaults.panes] };
      $("bank-status").textContent = config ? `${config.name}: ${bank.length} custom images ready.` : `${bank.length} built-in images ready.`;
      fillCategories();
    },
    onChange() { contentPicker?.render(); render(); }, onError: error
  });
  contentPicker = window.PackPicker.create({
    parent: $("settings-panel"), game: "stained-glass", label: "Image set", session: content,
    canEdit: () => (!room.role || owner()) && open() && !room.busy,
    changed() { if (owner() && room.role) publish(); }, onError: error
  });
  function fillCategories() {
    $("categories").replaceChildren();
    coverage.categories.forEach((category) => {
      const label = node("label");
      const input = node("input");
      input.type = "checkbox";
      input.value = category.id;
      input.checked = !settings.categories || settings.categories.includes(category.id);
      label.append(input, document.createTextNode(` ${category.name}`));
      $("categories").append(label);
    });
  }
  fillCategories();
  const params = new URLSearchParams(location.search);
  const relayMode = params.has("relay");
  let relay;
  if (relayMode) {
    try { relay = window.RelayRoom.fromPage({ room, onChange: render, onError: error }); }
    catch (cause) { error(cause); }
  }
  const passwords = window.RoomPasswords.create({
    hostParent: $("menu-screen"), joinParent: $("relay-join"), enabled: Boolean(relay)
  });

  function fillSettings() {
    $("rounds").value = String(settings.rounds);
    $("seconds").value = String(settings.seconds);
    fillCategories();
  }

  function readSettings() {
    const result = { ...rules.defaults, panes: [...rules.paneCounts],
      rounds: Number($("rounds").value), seconds: Number($("seconds").value),
      categories: [...$("categories").querySelectorAll("input:checked")].map((input) => input.value) };
    if (!result.categories.length || !bank.some((image) => result.categories.includes(image.category))) {
      throw new Error("Select at least one category with playable images.");
    }
    if (!rules.validSettings(result)) {
      throw new Error("Choose 1-50 rounds and 2-120 seconds per stage.");
    }
    return result;
  }

  function publish() {
    if (!owner() || room.busy) return;
    const snapshot = { kind: "snapshot", version: 1, epoch: solo ? 0 : room.epoch,
      serial: ++serial, hostTime: Date.now(), settings, bankVersion,
      game: rules.publicGame(game, bank, answers) };
    if (solo) message(room.id, snapshot);
    else for (const player of room.roster) if (player.connected) room.sendTo(player.id, snapshot);
  }

  function send(body) {
    if (solo) message(room.id, body);
    else room.sendApp(body);
  }

  function maybeBegin() {
    if (!owner() || game?.phase !== "loading") return;
    const connected = roster().filter((p) => p.connected && game.players.some((player) => player.id === p.id && !player.left));
    if (connected.length && connected.every((p) => game.ready.includes(p.id))) {
      game = rules.begin(game, Date.now(), solo ? 0 : 1000);
    }
  }

  function syncClock() {
    if (!owner() || room.busy || !game) return;
    if (game.phase === "loading" && Date.now() - loadingSince > 30000) {
      error(new Error("Image preparation timed out. Check each player's connection and assets, then restart."));
      game = { ...game, phase: "over", cancelled: true, deadline: null };
      publish();
      return;
    }
    const advanced = rules.advance(game, Date.now());
    if (advanced !== game) { game = advanced; publish(); }
  }

  function message(id, body) {
    if (body.kind === "snapshot") {
      if (id !== (solo ? room.id : room.hostId) || body.version !== 1
        || body.bankVersion !== bankVersion
        || body.epoch !== (solo ? 0 : room.epoch) || !Number.isSafeInteger(body.serial)
        || !Number.isFinite(body.hostTime) || !rules.validSettings(body.settings)
        || !rules.validPublicGame(body.game, bank, answers)) throw new Error("Invalid Stained Glass snapshot or mismatched question bank.");
      if (body.epoch === received.epoch && body.serial <= received.serial) return;
      received = { epoch: body.epoch, serial: body.serial };
      if (solo) clockOffset = 0;
      else if (clockSample === Infinity) clockOffset = body.hostTime - Date.now();
      visible = body.game;
      settings = body.settings;
      joining = false;
      if (!owner()) fillSettings();
      const nextClockRound = `${room.epoch}:${visible?.id || "lobby"}:${visible?.round || 0}`;
      if (!owner() && room.online && clockRound !== nextClockRound) {
        clockRound = nextClockRound;
        room.sendApp({ kind: "clock-request", clientTime: Date.now() });
      }
      render();
      return;
    }
    if (body.kind === "clock-request") {
      if (room.role !== "host" || !Number.isFinite(body.clientTime)) throw new Error("Invalid clock request.");
      room.sendTo(id, { kind: "clock-response", clientTime: body.clientTime, hostTime: Date.now(), epoch: room.epoch });
      return;
    }
    if (body.kind === "clock-response") {
      const now = Date.now(), elapsed = now - body.clientTime;
      if (id !== room.hostId || body.epoch !== room.epoch || !Number.isFinite(body.hostTime)
        || !Number.isFinite(elapsed) || elapsed < 0 || elapsed > 60000) throw new Error("Invalid clock response.");
      if (elapsed < clockSample) {
        clockSample = elapsed;
        clockOffset = body.hostTime - (now + body.clientTime) / 2;
      }
      render();
      return;
    }
    if (body.kind === "feedback") {
      if (id !== (solo ? room.id : room.hostId) || typeof body.text !== "string" || body.text.length > 500) {
        throw new Error("Invalid guess response.");
      }
      if (visible?.id === body.gameId && visible.round === body.round) {
        pending = false;
        $("feedback").textContent = body.text;
        render();
      }
      return;
    }
    if (!owner()) throw new Error("Only the host processes guesses and readiness.");
    try {
      if (!game || body.gameId !== game.id) throw new Error("This message is for a different game.");
      if (body.kind === "ready") {
        game = rules.ready(game, id, body.round);
        maybeBegin();
        publish();
      } else if (body.kind === "load-error") {
        const player = game.players.find((p) => p.id === id && !p.left);
        if (game.phase !== "loading" || body.round !== game.round
          || !player || typeof body.message !== "string" || !body.message.length
          || body.message.length > 500) throw new Error("Invalid image-load report.");
        game = { ...game, phase: "over", cancelled: true, deadline: null };
        error(new Error(solo ? body.message : `${player.name} could not prepare the image: ${body.message}`));
        publish();
      } else if (body.kind === "guess") {
        syncClock();
        const result = rules.guess(game, id, body.answer, body.round, body.stage, bank, answers, Date.now());
        game = result.game;
        const response = { kind: "feedback", gameId: game.id, round: game.round,
          text: result.correct ? `Correct! +${result.points} points.` : "Not quite. Try another guess." };
        if (solo) message(room.id, response);
        else room.sendTo(id, response);
        publish();
      } else throw new Error("Unknown Stained Glass message.");
    } catch (cause) {
      error(cause);
      if (id === room.id) { pending = false; render(); }
      else room.sendTo(id, { kind: "feedback", gameId: body.gameId, round: body.round, text: cause.message });
    }
  }

  async function ensurePrepared(view) {
    const nextKey = key(view);
    if (preparedKey === nextKey || preparation === nextKey) return;
    preparation = nextKey;
    const request = ++generation;
    try {
      const frames = await renderer.prepare(view);
      if (request !== generation || !visible || key(visible) !== nextKey || (!solo && !room.role)) return;
      prepared = frames;
      preparedKey = nextKey;
      preparation = "";
      render();
    } catch (cause) {
      error(cause);
      if (request !== generation || !visible || key(visible) !== nextKey) return;
      preparation = "";
      // Keep the failed key marked to avoid retry loops on every snapshot.
      preparedKey = nextKey;
      prepared = [];
      if (visible.phase === "loading" && (solo || room.online)) {
        send({ kind: "load-error", gameId: view.id, round: view.round, message: cause.message.slice(0, 500) });
      }
      render();
    }
  }

  function node(tag, text, className) {
    const element = document.createElement(tag);
    if (text !== undefined) element.textContent = text;
    if (className) element.className = className;
    return element;
  }

  function renderScores() {
    $("scores").replaceChildren();
    for (const player of rules.rankings(visible.players)) {
      const result = visible.solved.find((entry) => entry.id === player.id);
      const row = node("li");
      row.append(node("strong", `${player.rank}. ${player.name}${player.id === room.id ? " (you)" : ""}`),
        node("span", `${player.score} pts`));
      const connected = roster().find((entry) => entry.id === player.id)?.connected;
      const details = [player.left ? "Left" : !connected ? "Disconnected" : "",
        result ? `Solved #${result.order} at stage ${result.stage + 1} (+${result.points})` : ""].filter(Boolean);
      if (details.length) row.append(node("span", details.join(" · "), "details"));
      $("scores").append(row);
    }
  }

  function renderImage() {
    const currentKey = key(visible);
    const loading = preparedKey !== currentKey || !prepared.length;
    const revealed = visible.phase === "reveal" || visible.phase === "over";
    const hostNow = Date.now() + clockOffset;
    const active = visible.phase === "playing";
    const waiting = visible.phase === "loading" || (active && hostNow < visible.startsAt);
    const stage = revealed ? visible.settings.panes.length : active ? rules.stageAt(visible, hostNow) : visible.stage;
    $("loading").hidden = !loading && !waiting;
    $("loading").textContent = waiting && active ? "Everyone is ready. The image will appear together..."
      : loading && preparedKey === currentKey ? "Image preparation failed. Check the error above."
        : "Preparing stained glass for every player...";
    $("picture").hidden = loading || waiting;
    if (!loading && !waiting && displayed !== `${currentKey}:${stage}`) {
      renderer.draw($("picture"), prepared[stage]);
      displayed = `${currentKey}:${stage}`;
    }
    const image = bank.find((entry) => entry.id === visible.imageId);
    const category = coverage.categories.find((entry) => entry.id === image.category);
    if (!category) throw new Error("Unknown question category.");
    $("category-hint").textContent = `Category: ${category.name}`;
    $("picture").setAttribute("aria-label", revealed ? visible.answer
      : `Mystery ${category.name.toLowerCase()}, stage ${stage + 1}`);
    $("round-label").textContent = `${visible.phase === "over" ? "Final standings · " : ""}Round ${visible.round} of ${visible.settings.rounds}`;
    $("stage-label").textContent = waiting ? "Preparing every detail level before the clock starts."
      : `Stage ${stage + 1} of ${visible.settings.panes.length + 1} · ${category.name} · ${
        stage === visible.settings.panes.length ? "Original image" : `${visible.settings.panes[stage]} panes`}`;
    $("answer-title").hidden = !revealed;
    $("answer-title").textContent = revealed ? visible.answer : "";
    $("image-credit").hidden = !revealed;
    $("image-credit").textContent = revealed ? `${rules.revealAnswer(image, answers).credit}.` : "";
    if (revealed && !content.pack) {
      const creditLink = node("a", " Image source and licence");
      creditLink.href = "./BANK-ATTRIBUTION.md";
      $("image-credit").append(creditLink);
    }
    $("guess-form").hidden = visible.phase !== "playing";
    const own = visible.solved.find((entry) => entry.id === room.id);
    $("potential").textContent = own ? `Solved #${own.order} · +${own.points} points`
      : active && !waiting ? `Next correct guess: ${rules.points(stage, visible.settings.panes.length + 1, visible.solved.length + 1)} points`
        : visible.cancelled ? "Game stopped. Check the connection or image-load error before restarting."
          : revealed ? "Highest total wins. Tied scores share a rank." : "";
    const stageDeadline = active ? visible.startsAt + (stage + 1) * visible.settings.seconds * 1000 : 0;
    const nextReveal = active ? (waiting ? visible.startsAt : stageDeadline) - clockOffset : null;
    if (nextReveal !== revealAt) {
      clearTimeout(revealTimer);
      revealAt = nextReveal;
      if (nextReveal !== null && nextReveal > Date.now()) {
        revealTimer = setTimeout(() => {
          revealAt = null;
          try { if (visible && !joining && (solo || room.role)) renderImage(); }
          catch (cause) { error(cause); }
        }, Math.max(1, nextReveal - Date.now()));
      }
    }
    const remaining = active ? Math.max(0, Math.ceil(((waiting ? visible.startsAt : stageDeadline) - hostNow) / 1000)) : 0;
    $("timer").textContent = active ? `${remaining}s` : "";
    const disabled = !active || waiting || loading || Boolean(own) || pending || (!solo && (!room.online || room.busy)) || remaining === 0;
    $("guess").disabled = disabled;
    $("submit-guess").disabled = disabled || !answerInput.selected;
    if (disabled) answerInput.hide();
    $("next-round").hidden = visible.phase !== "reveal" || !owner();
    $("next-round").disabled = room.busy;
    ensurePrepared(visible);
    if (!loading && visible.phase === "loading" && readySent !== currentKey && (solo || room.online)) {
      readySent = currentKey;
      const { id, round } = visible;
      queueMicrotask(() => {
        try {
          if (visible?.phase === "loading" && key(visible) === currentKey && (solo || room.online)) {
            send({ kind: "ready", gameId: id, round });
          }
        } catch (cause) { error(cause); }
      });
    }
  }

  function render() {
    contentPicker?.render();
    const inSession = solo || Boolean(room.role);
    const lobby = inSession && (!visible || visible.phase === "over");
    $("menu-screen").hidden = inSession || joining;
    $("join-screen").hidden = !joining;
    $("settings-panel").hidden = joining || (inSession && (!lobby || !owner()));
    $("play-screen").hidden = !inSession || joining || !visible;
    $("room-screen").hidden = !lobby || joining;
    $("invite-tools").hidden = solo || room.role !== "host" || joining;
    $("session-tools").hidden = !inSession || joining;
    $("owner-tools").hidden = !owner();
    $("transfer-tools").hidden = !lobby;
    $("reconnect").hidden = solo || room.role !== "guest" || room.online || Boolean(relay?.connected);
    if (relayMode) {
      const state = relay?.state;
      const live = ["connecting", "connected", "reconnecting"].includes(state);
      const status = state === "connecting" ? "Connecting to the relay…"
        : state === "reconnecting" ? "Reconnecting to the relay…"
          : relay?.connected ? "Relay connected." : "No active relay connection.";
      $("relay-tools").hidden = solo;
      $("relay-code").textContent = relay?.code || "—";
      $("relay-status").textContent = status;
      $("relay-copy").disabled = !relay?.connected;
      $("relay-reopen").hidden = !relay || room.role !== "host" || live;
      $("relay-wait").hidden = !live;
      $("relay-wait").textContent = relay?.connected ? "Waiting for a game connection to the host…" : status;
    }
    $("connection-status").textContent = solo ? "Solo game. Everything runs locally."
      : room.busy ? "Transferring host. Keep every tab open."
        : room.online ? `${room.role === "host" ? "You are the host. " : ""}Peer room connected.`
          : "Host connection unavailable. Keep this tab open to reconnect.";
    for (const input of $("settings-panel").querySelectorAll("input, select")) input.disabled = room.busy;
    $("start-game").textContent = visible?.phase === "over" ? "Start new game" : "Start game";
    $("start-game").disabled = room.busy || content.busy || (!solo && (room.roster.length < 2 || room.roster.some((p) => !p.connected)));
    $("create-invite").disabled = inviteBusy || room.busy;
    $("accept-answer").disabled = inviteBusy || room.busy;
    $("room-title").textContent = visible?.phase === "over" ? "Game over · Lobby" : "Lobby";
    $("room-summary").textContent = solo ? "Adjust the settings and play another solo game."
      : "Connect at least two players. New players join between games; disconnected seats can reconnect.";
    if (inSession && !joining) {
      $("roster").replaceChildren();
      for (const player of roster()) {
        const row = node("li");
        row.append(node("span", `${player.name}${player.id === room.id ? " (you)" : ""}`),
          node("span", `${player.id === room.hostId ? "Host · " : ""}${player.connected ? "Connected" : "Disconnected"}`, "details"));
        if (!solo && room.role === "host" && lobby && player.id !== room.id) {
          const remove = node("button", "Remove", "secondary");
          remove.disabled = room.busy;
          remove.addEventListener("click", () => run(() => room.removePlayer(player.id)));
          row.append(remove);
        }
        $("roster").append(row);
      }
      const previous = $("successor").value;
      $("successor").replaceChildren();
      if (!solo) for (const player of room.roster.filter((p) => p.connected && p.id !== room.id)) {
        const option = node("option", player.name);
        option.value = player.id;
        $("successor").append(option);
      }
      if ([...$("successor").options].some((option) => option.value === previous)) $("successor").value = previous;
      $("transfer-host").disabled = room.busy || !$("successor").value;
      if (visible) {
        const nextRoundKey = `${visible.id}:${visible.round}`;
        if (roundKey !== nextRoundKey) {
          roundKey = nextRoundKey;
          pending = false;
          answerInput.clear();
          $("feedback").textContent = "";
        }
        renderImage();
        renderScores();
      }
    }
  }

  async function run(action, button) {
    $("error").hidden = true;
    if (button) button.disabled = true;
    try { await action(); }
    catch (cause) { error(cause); }
    finally { if (button) button.disabled = false; render(); }
  }

  function reset() {
    game = null;
    visible = null;
    serial = 0;
    received = { epoch: 0, serial: 0 };
    clockOffset = 0;
    clockSample = Infinity;
    clockRound = "";
    prepared = [];
    preparedKey = "";
    preparation = "";
    readySent = "";
    displayed = "";
    roundKey = "";
    pending = false;
    answerInput.clear();
    generation += 1;
    clearTimeout(revealTimer);
    revealAt = null;
  }

  function start() {
    if (!owner() || !open() || room.busy || content.busy) throw new Error("Wait for content synchronization; only the lobby owner can start.");
    const players = roster();
    if (players.some((p) => !p.connected)) throw new Error("Reconnect or remove disconnected players before starting.");
    settings = readSettings();
    game = rules.nextRound(rules.createGame(players, settings, bank, crypto.randomUUID(), solo), seed());
    loadingSince = Date.now();
    room.cancelInvites();
    $("invite-area").hidden = true;
    publish();
  }

  $("solo").addEventListener("click", () => run(() => {
    settings = readSettings();
    const name = $("name").value.replace(/\s+/g, " ").trim().slice(0, 40);
    if (!name) throw new Error("Enter your name.");
    reset();
    solo = true;
    game = rules.nextRound(rules.createGame([{ id: room.id, name }], settings, bank, crypto.randomUUID(), true), seed());
    loadingSince = Date.now();
    publish();
  }));
  $("host").addEventListener("click", (event) => run(() => {
    settings = readSettings();
    reset();
    solo = false;
    room.host($("name").value);
    return relay?.create(passwords.host());
  }, event.currentTarget));
  $("join-menu").addEventListener("click", () => {
    joining = true;
    $("guest-name").value = $("name").value;
    $("answer-area").hidden = true;
    render();
  });
  $("join-back").addEventListener("click", () => run(async () => {
    joining = false;
    if (relay && !room.roster.some((player) => player.id === room.id)) {
      room.dispose();
      await relay.leave();
    }
  }));
  $("join-form").addEventListener("submit", (event) => {
    event.preventDefault();
    run(async () => {
      received = { epoch: 0, serial: 0 };
      $("answer-area").hidden = true;
      if (relay) {
        await relay.join($("room-code-input").value, $("guest-name").value, passwords.join());
        return;
      }
      const answer = await room.join($("guest-name").value, $("invite-input").value);
      $("answer-output").value = answer;
      $("answer-area").hidden = false;
    }, event.submitter);
  });
  $("reconnect").addEventListener("click", () => {
    joining = true;
    $("guest-name").value = room.name;
    if (relay) $("room-code-input").value = relay.code;
    $("answer-area").hidden = true;
    readySent = "";
    render();
  });
  $("create-invite").addEventListener("click", () => run(async () => {
    inviteBusy = true;
    $("invite-area").hidden = true;
    render();
    try {
      const invite = await room.createInvite();
      $("invite-output").value = invite.code;
      $("answer-input").value = "";
      $("invite-area").hidden = false;
    } finally { inviteBusy = false; }
  }));
  $("accept-answer").addEventListener("click", () => run(() => room.acceptAnswer($("answer-input").value)));
  $("start-game").addEventListener("click", () => run(start));
  $("next-round").addEventListener("click", () => run(() => {
    if (!owner() || room.busy) throw new Error("Only the host can start the next round.");
    game = rules.nextRound(game, seed());
    loadingSince = Date.now();
    publish();
  }));
  $("guess-form").addEventListener("submit", (event) => {
    event.preventDefault();
    run(() => {
      if (!visible || pending) throw new Error("Wait for your current guess to be acknowledged.");
      if (!answerInput.selected) throw new Error("Choose an answer from the fuzzy-matched shortlist first.");
      pending = true;
      $("feedback").textContent = "Checking your guess...";
      try { send({ kind: "guess", gameId: visible.id, round: visible.round,
        stage: rules.stageAt(visible, Date.now() + clockOffset), answer: answerInput.selected.id }); }
      catch (cause) { pending = false; throw cause; }
    });
  });
  $("transfer-host").addEventListener("click", () => run(() => {
    if (content.busy) throw new Error("Wait for content synchronization before transferring host.");
    room.transferHost($("successor").value);
  }));
  $("relay-reopen").addEventListener("click", (event) => run(() => relay.create(passwords.host()), event.currentTarget));
  $("relay-copy").addEventListener("click", () => run(() => navigator.clipboard.writeText(relay.shareUrl())));
  $("leave").addEventListener("click", () => run(async () => {
    if (!solo && room.role === "host" && room.roster.length > 1
      && !confirm("Leaving closes the room. Transfer hosting in the lobby first to keep it open. Leave anyway?")) return;
    solo = false;
    joining = false;
    reset();
    await room.leave();
  }));
  document.querySelectorAll("[data-copy]").forEach((button) => button.addEventListener("click", () => run(async () => {
    const field = $(button.dataset.copy);
    if (!navigator.clipboard) {
      field.focus();
      field.select();
      throw new Error("Clipboard unavailable. The code is selected; copy it manually.");
    }
    await navigator.clipboard.writeText(field.value);
  })));
  setInterval(() => {
    try {
      syncClock();
      if (visible?.phase === "playing" && !joining && (solo || room.role)) renderImage();
    } catch (cause) { error(cause); }
  }, 200);
  if (relayMode) {
    $("manual-note").hidden = $("manual-join").hidden = $("manual-invite").hidden = true;
    $("invite-input").disabled = true;
    $("relay-note").hidden = $("relay-join").hidden = false;
    $("room-code-input").disabled = !relay;
    $("room-code-input").required = true;
    $("join-submit").textContent = "Join room";
    $("host").disabled = $("join-menu").disabled = !relay;
    const code = (params.get("room") || "").toUpperCase();
    if (relay && window.RelayRoom.validCode(code)) {
      $("room-code-input").value = code;
      $("join-menu").click();
    }
  }
  window.addEventListener("pagehide", () => {
    generation += 1;
    clearTimeout(revealTimer);
    relay?.disconnect();
    room.dispose();
  });
  render();
})();
