// Copyright (C) 2026 Pelagic Games
(() => {
  "use strict";
  const rules = window.AntiAffinityRules;
  let bank = window.AntiAffinityQuestions;
  const $ = (id) => document.getElementById(id);
  const screens = ["menu", "host", "join", "question", "room"];
  let game = null;
  let visible = null;
  let seconds = 15;
  let serial = 0;
  let received = { epoch: 0, serial: 0 };
  let roundTimeout = null;
  let displayedRound = "";
  let pendingChoice = null;
  let joining = false;
  let inviteBusy = false;
  let clockOffset = 0;

  function error(cause) {
    const message = cause instanceof Error ? cause.message : String(cause);
    $("error").textContent = message;
    $("error").hidden = false;
    console.error("Anti-Affinity:", cause);
  }

  function clearError() { $("error").hidden = true; }
  function show(name) { screens.forEach((screen) => { $(`${screen}-screen`).hidden = screen !== name; }); }
  function lobbyOpen() { return !game || game.phase === "over"; }

  const room = new window.PeerRoom({
    gameId: "anti-affinity-v1",
    canJoin: lobbyOpen,
    getTransferState: () => ({ game, seconds, serial }),
    onTransfer(payload) {
      if (!payload || !rules.timers.includes(payload.seconds) || !Number.isSafeInteger(payload.serial)
        || (payload.game && (payload.game.phase !== "over"
          || !rules.validPublicGame(rules.publicGame(payload.game, room.id), bank)))) throw new Error("Invalid transferred game.");
      seconds = payload.seconds;
      serial = payload.serial;
      game = room.role === "host" ? payload.game : null;
      visible = payload.game ? rules.publicGame(payload.game, room.id) : null;
      received = { epoch: room.epoch, serial: 0 };
      $("invite-area").hidden = true;
      $("active-invite-area").hidden = true;
    },
    onRoster: rosterChanged,
    onMessage: handleMessage,
    onStatus: render,
    onError: error
  });
  let contentPicker;
  const content = window.PackSession.forRoom({
    room, game: "anti-affinity",
    install(prepared) {
      bank = prepared.config ? prepared.config.questions : window.AntiAffinityQuestions;
      game = null;
      visible = null;
    },
    onChange() { contentPicker?.render(); render(); },
    onError: error
  });
  contentPicker = window.PackPicker.create({
    parent: $("host-tools"), game: "anti-affinity", label: "Question set", session: content,
    canEdit: () => room.role === "host" && lobbyOpen() && !room.busy,
    changed: publish, onError: error
  });

  // Opened with ?relay: room codes through the signaling service replace manual invite codes.
  let relay = null;
  try { relay = window.RelayRoom?.fromPage({ room, onChange: render, onError: error }) || null; }
  catch (cause) { error(cause); }
  const passwords = window.RoomPasswords.create({
    hostParent: $("host-form"), joinParent: $("relay-join"), enabled: Boolean(relay)
  });
  const relayStates = {
    idle: "Not connected to the relay.", connecting: "Connecting to the relay…",
    connected: "Relay connected.", reconnecting: "Relay connection interrupted; retrying…",
    ended: "The relay room closed."
  };

  // All changes to the authoritative game happen here, never in a guest's rendering code.
  function rosterChanged() {
    if (room.role !== "host") { render(); return; }
    if (game && game.phase !== "over") {
      const present = new Set(room.roster.map((player) => player.id));
      game = { ...game, players: game.players.map((player) => ({ ...player,
        left: player.left || !present.has(player.id) })) };
      if (game.phase === "question") {
        game.roundIds = game.roundIds.filter((id) => present.has(id));
      }
      if (game.players.filter((player) => !player.left).length < 3) {
        clearTimeout(roundTimeout);
        game = { ...game, phase: "over", cancelled: true, deadline: null };
      } else if (game.phase === "question" && game.roundIds.every((id) => game.locked.includes(id))) {
        finish();
        return;
      }
    }
    publish();
  }

  function publish() {
    if (room.role !== "host" || room.busy) return;
    serial += 1;
    for (const player of room.roster) {
      if (!player.connected) continue;
      room.sendTo(player.id, { kind: "snapshot", version: 1, epoch: room.epoch, serial,
        hostTime: Date.now(), seconds, game: rules.publicGame(game, player.id) });
    }
  }

  function handleMessage(id, message) {
    if (message.kind === "snapshot") {
      if (id !== room.hostId || message.version !== 1 || !rules.timers.includes(message.seconds)
        || message.epoch !== room.epoch || !Number.isSafeInteger(message.serial)
        || !Number.isFinite(message.hostTime) || !rules.validPublicGame(message.game, bank)) {
        throw new Error("Invalid game snapshot.");
      }
      if (message.epoch < received.epoch || (message.epoch === received.epoch && message.serial <= received.serial)) return;
      received = { epoch: message.epoch, serial: message.serial };
      seconds = message.seconds;
      visible = message.game;
      clockOffset = message.hostTime - Date.now();
      if (pendingChoice === visible?.ownChoice) pendingChoice = null;
      joining = false;
      render();
      return;
    }
    if (message.kind === "error") { error(new Error(message.message)); return; }
    if (room.role !== "host") throw new Error("Only the host may process an answer.");
    try {
      if (message.kind !== "select" || !game || message.gameId !== game.id || typeof message.lock !== "boolean") {
        throw new Error("This answer does not belong to the current game.");
      }
      game = rules.selectAnswer(game, id, message.choice, message.lock, message.round);
      if (game.roundIds.every((playerId) => game.locked.includes(playerId))) finish();
      else publish();
    } catch (cause) {
      if (id === room.id) error(cause);
      else room.sendTo(id, { kind: "error", message: cause.message });
    }
  }

  function startRound() {
    game = rules.nextRound(game, bank);
    // Deadline is host-owned. Client clocks are used only for their countdown display.
    clearTimeout(roundTimeout);
    roundTimeout = setTimeout(() => {
      try { finish(); } catch (cause) { error(cause); }
    }, game.seconds * 1000);
    publish();
  }

  function finish() {
    clearTimeout(roundTimeout);
    const choices = { ...game.choices };
    for (const id of game.roundIds) {
      const player = room.roster.find((entry) => entry.id === id);
      if (!player?.connected && choices[id] === undefined) {
        choices[id] = Math.floor(Math.random() * game.question.options.length);
      }
    }
    game = rules.finishRound({ ...game, choices });
    if (game.phase === "over") room.cancelInvites();
    publish();
  }

  function element(tag, text, className) {
    const node = document.createElement(tag);
    if (text !== undefined) node.textContent = text;
    if (className) node.className = className;
    return node;
  }

  function playerList(target, players, ranked = false) {
    target.replaceChildren();
    for (const player of players) {
      const row = element("li");
      const name = `${ranked ? `${player.rank}. ` : ""}${player.name}${player.id === room.id ? " (you)" : ""}`;
      row.append(element("span", name, "player-name"));
      if (Number.isFinite(player.score)) row.append(element("span", `${player.score} pts`, "score"));
      const status = player.left ? "Left" : !room.roster.find((entry) => entry.id === player.id)?.connected ? "Disconnected" : "";
      if (status) row.append(element("span", status, "score-change"));
      if (visible?.phase === "question" && visible.locked.includes(player.id)) {
        row.append(element("span", "Locked", "score-change"));
      }
      target.append(row);
    }
  }

  function renderQuestion() {
    const key = `${visible.id}:${visible.round}`;
    if (key !== displayedRound) {
      displayedRound = key;
      pendingChoice = null;
      $("options").replaceChildren(element("legend", "Choose an answer", "sr-only"));
      visible.question.options.forEach((option, index) => {
        const label = element("label", undefined, "option");
        const input = element("input");
        input.type = "radio";
        input.name = "choice";
        input.value = String(index);
        label.append(input, element("span", option));
        $("options").append(label);
      });
    }
    $("question-title").textContent = visible.question.prompt;
    $("round-label").textContent = `Round ${visible.round} · ${visible.question.options.length} choices`;
    const locked = visible.locked.includes(room.id);
    const choice = pendingChoice ?? visible.ownChoice;
    $("options").querySelectorAll("input").forEach((input) => { input.checked = Number(input.value) === choice; });
    $("answer-status").textContent = locked ? "Answer locked. Waiting for the reveal."
      : `${visible.locked.filter((id) => visible.roundIds.includes(id)).length} of ${visible.roundIds.length} players locked.`;
    playerList($("live-scores"), rules.rankings(visible.players.filter((player) => !player.left)));
    updateTimer();
  }

  function updateTimer() {
    if (visible?.phase !== "question") return;
    const remaining = Math.max(0, Math.ceil((visible.deadline - Date.now() - clockOffset) / 1000));
    $("timer").textContent = String(remaining);
    const disabled = remaining === 0 || visible.locked.includes(room.id) || room.busy || !room.online;
    $("options").disabled = disabled;
    $("lock-answer").disabled = disabled || (pendingChoice ?? visible.ownChoice) === null;
    if (remaining === 0) $("answer-status").textContent = "Time is up. Waiting for the host's reveal.";
  }

  function renderResults() {
    $("results").hidden = !visible;
    if (!visible) return;
    $("result-question").textContent = visible.question?.prompt || "";
    $("option-results").replaceChildren();
    if (visible.result) {
      visible.question.options.forEach((option, index) => {
        const row = element("li");
        const voters = visible.result.results.filter((player) => player.choice === index);
        row.append(element("strong", option),
          element("span", `${visible.result.counts[index]} vote${visible.result.counts[index] === 1 ? "" : "s"}`, "vote-count"),
          element("span", voters.map((player) => `${player.name} (${player.delta > 0 ? "+" : ""}${player.delta})`).join(", ") || "No votes", "result-names"));
        $("option-results").append(row);
      });
      const timedOut = visible.result.results.filter((player) => player.choice === null);
      if (timedOut.length) $("option-results").append(element("li",
        `No selection: ${timedOut.map((player) => `${player.name} (${player.delta})`).join(", ")}`));
    }
    playerList($("rankings"), rules.rankings(visible.players), true);
  }

  function renderRoom() {
    const over = visible?.phase === "over";
    const revealed = visible?.phase === "reveal";
    const open = !visible || over;
    $("room-label").textContent = over ? "Game over · Lobby" : revealed ? `Round ${visible.round} revealed` : "Lobby";
    $("room-title").textContent = over ? visible.cancelled ? "Game stopped" : "Final standings"
      : revealed ? "The votes are in" : "Who's playing?";
    $("room-summary").textContent = over ? visible.cancelled
      ? "Fewer than three players remain. Add players and start a new game."
      : "At least one score reached zero. Highest score wins; equal scores share a rank."
      : revealed ? "Each matching player costs one point. A qualifying unique answer earns one."
        : "Invite at least three players. Everyone starts with 4N points.";
    renderResults();
    $("lobby-tools").hidden = !open;
    $("host-tools").hidden = room.role !== "host";
    $("lobby-seconds").value = String(seconds);
    $("lobby-seconds").disabled = room.busy;
    $("next-round").hidden = !revealed || room.role !== "host";
    $("next-round").disabled = room.busy;
    $("start-game").textContent = over ? "Start new game" : "Start game";
    $("start-game").disabled = room.busy || content.busy || room.roster.length < 3
      || room.roster.some((player) => !player.connected);
    $("create-invite").disabled = room.busy || inviteBusy;
    $("reconnect-invite").disabled = room.busy || inviteBusy;
    $("accept-answer").disabled = room.busy || inviteBusy;
    $("active-accept-answer").disabled = room.busy || inviteBusy;
    $("roster").replaceChildren();
    for (const player of room.roster) {
      const row = element("li");
      row.append(element("span", `${player.name}${player.id === room.id ? " (you)" : ""}`, "player-name"),
        element("span", `${player.id === room.hostId ? "Host · " : ""}${player.connected ? "Connected" : "Disconnected"}`, "score-change"));
      if (room.role === "host" && open && player.id !== room.id) {
        const remove = element("button", "Remove", "secondary remove-player");
        remove.type = "button";
        remove.disabled = room.busy;
        remove.addEventListener("click", () => run(() => room.removePlayer(player.id)));
        row.append(remove);
      }
      $("roster").append(row);
    }
    const previous = $("successor").value;
    $("successor").replaceChildren();
    room.roster.filter((player) => player.connected && player.id !== room.id).forEach((player) => {
      const option = element("option", player.name);
      option.value = player.id;
      $("successor").append(option);
    });
    if ([...$("successor").options].some((option) => option.value === previous)) $("successor").value = previous;
    $("transfer-host").disabled = room.busy || !$("successor").value;
    $("room-status").textContent = room.busy ? "Transferring host. Keep every tab open; the original host stays in charge until all replacement links are ready."
      : room.role === "host" ? "You are the host." : `${room.roster.find((player) => player.id === room.hostId)?.name || "The host"} controls the next round and lobby.`;
  }

  function renderRelay() {
    if (!relay) return;
    const live = ["connecting", "connected", "reconnecting"].includes(relay.state);
    $("relay-panel").hidden = !room.role;
    $("relay-code").textContent = relay.code || "—";
    $("relay-copy").disabled = !relay.connected;
    $("relay-reopen").hidden = room.role !== "host" || live;
    $("relay-status").textContent = `${relayStates[relay.state]}${room.role === "host" && relay.connected
      ? " Players who enter this code connect automatically; new players join between games." : ""}`;
    $("relay-wait").hidden = !joining || !live;
    $("relay-wait").textContent = !relay.connected ? relayStates[relay.state]
      : room.role ? "Connecting to the host…" : `Joined room ${relay.code}. Waiting for the host to connect you…`;
    $("reconnect-help").textContent = relay.connected
      ? "Reconnecting automatically through the relay. Keep this tab open to keep your score."
      : "Enter the room code (ask the host for a new one if it changed), then rejoin to keep your score.";
    $("relay-rejoin").hidden = relay.connected;
    $("reconnect").hidden = relay.connected;
    if (!$("rejoin-code").value) $("rejoin-code").value = relay.code;
  }

  function render() {
    contentPicker?.render();
    renderRelay();
    $("reconnect-tools").hidden = room.role !== "guest" || room.online;
    $("active-invite-tools").hidden = relay || room.role !== "host" || !visible || visible.phase === "over";
    $("connection-status").textContent = room.role ? room.busy ? "Host transfer in progress…"
      : room.online ? "Peer room connected." : "Waiting for a host connection…" : "";
    if (!room.role || joining) return;
    if (visible?.phase === "question") { show("question"); renderQuestion(); }
    else { show("room"); renderRoom(); }
  }

  async function run(action, button) {
    clearError();
    if (button) button.disabled = true;
    try { await action(); }
    catch (cause) { error(cause); }
    finally { if (button) button.disabled = false; render(); }
  }

  $("host-menu").addEventListener("click", () => { clearError(); show("host"); $("host-name").focus(); });
  $("join-menu").addEventListener("click", () => { clearError(); show("join"); $("guest-name").focus(); });
  document.querySelectorAll(".menu-back").forEach((button) => button.addEventListener("click", () => {
    joining = false;
    if (relay && !room.role) relay.leave().catch(error);
    if (room.role) render();
    else show("menu");
  }));
  $("host-form").addEventListener("submit", (event) => {
    event.preventDefault();
    run(() => {
      game = null;
      visible = null;
      seconds = Number($("host-seconds").value);
      serial = 0;
      received = { epoch: 0, serial: 0 };
      room.host($("host-name").value);
      return relay?.create(passwords.host());
    }, event.submitter);
  });
  $("join-form").addEventListener("submit", (event) => {
    event.preventDefault();
    run(async () => {
      joining = true;
      received = { epoch: 0, serial: 0 };
      if (!room.role) visible = null;
      if (relay) {
        try { await relay.join($("room-code-input").value, $("guest-name").value, passwords.join()); }
        catch (cause) { joining = false; throw cause; }
        return;
      }
      const code = await room.join($("guest-name").value, $("invite-input").value);
      $("answer-output").value = code;
      $("answer-area").hidden = false;
    }, event.submitter);
  });

  async function createInvite(active) {
    inviteBusy = true;
    render();
    try {
      const invite = await room.createInvite();
      $(active ? "active-invite-output" : "invite-output").value = invite.code;
      $(active ? "active-invite-area" : "invite-area").hidden = false;
      $(active ? "active-answer-input" : "answer-input").value = "";
    } finally { inviteBusy = false; }
  }
  $("create-invite").addEventListener("click", () => run(() => createInvite(false)));
  $("reconnect-invite").addEventListener("click", () => run(() => createInvite(true)));
  $("accept-answer").addEventListener("click", () => run(() => room.acceptAnswer($("answer-input").value)));
  $("active-accept-answer").addEventListener("click", () => run(() => room.acceptAnswer($("active-answer-input").value)));
  $("lobby-seconds").addEventListener("change", () => run(() => {
    if (room.role !== "host" || room.busy || !lobbyOpen()) throw new Error("The timer can only change in the lobby.");
    seconds = Number($("lobby-seconds").value);
    if (!rules.timers.includes(seconds)) throw new Error("Invalid timer.");
    publish();
  }));
  $("start-game").addEventListener("click", () => run(() => {
    if (room.role !== "host" || room.busy || content.busy || !lobbyOpen()) throw new Error("Only the lobby host can start a game after content is synchronized.");
    if (room.roster.some((player) => !player.connected)) throw new Error("Reconnect or remove disconnected players before starting a new game.");
    game = { ...rules.startGame(room.roster, seconds), id: crypto.randomUUID() };
    room.cancelInvites();
    $("invite-area").hidden = true;
    startRound();
  }));
  $("next-round").addEventListener("click", () => run(() => {
    if (room.role !== "host" || room.busy) throw new Error("Only the host can start the next round.");
    startRound();
  }));
  $("options").addEventListener("change", (event) => run(() => {
    pendingChoice = Number(event.target.value);
    room.sendApp({ kind: "select", gameId: visible.id, round: visible.round, choice: pendingChoice, lock: false });
  }));
  $("answer-form").addEventListener("submit", (event) => {
    event.preventDefault();
    run(() => {
      const selected = $("options").querySelector("input:checked");
      if (!selected) throw new Error("Select an answer first.");
      room.sendApp({ kind: "select", gameId: visible.id, round: visible.round, choice: Number(selected.value), lock: true });
    });
  });
  $("transfer-host").addEventListener("click", () => run(() => {
    if (content.busy) throw new Error("Wait for content synchronization before transferring host.");
    room.transferHost($("successor").value);
  }));
  document.querySelectorAll(".leave").forEach((button) => button.addEventListener("click", () => run(async () => {
    if (room.role === "host" && room.roster.length > 1
      && !confirm("Leaving as host closes the room for everyone. Transfer hosting in the lobby first to keep the room open. Leave anyway?")) return;
    clearTimeout(roundTimeout);
    try { await room.leave(); }
    finally {
      game = null;
      visible = null;
      joining = false;
      show("menu");
    }
  })));
  $("reconnect").addEventListener("click", () => {
    if (relay) {
      run(() => relay.join($("rejoin-code").value, room.name, passwords.join()));
      return;
    }
    joining = true;
    $("guest-name").value = room.name;
    $("answer-area").hidden = true;
    show("join");
  });
  document.querySelectorAll("[data-copy]").forEach((button) => button.addEventListener("click", () => run(async () => {
    const field = $(button.dataset.copy);
    if (!navigator.clipboard) {
      field.focus();
      field.select();
      throw new Error("Clipboard access is unavailable. The code is selected; copy it manually.");
    }
    await navigator.clipboard.writeText(field.value);
    $("connection-status").textContent = "Code copied.";
  })));
  $("relay-reopen").addEventListener("click", (event) => run(() => relay.create(passwords.host()), event.currentTarget));
  $("relay-copy").addEventListener("click", () => run(async () => {
    const link = relay.shareUrl();
    if (!navigator.clipboard) throw new Error(`Clipboard access is unavailable. Share this link: ${link}`);
    await navigator.clipboard.writeText(link);
    $("connection-status").textContent = "Invite link copied.";
  }));
  if (relay) {
    $("manual-note").hidden = true;
    $("relay-note").hidden = false;
    $("invite-join").hidden = true;
    $("invite-input").required = false;
    $("relay-join").hidden = false;
    $("room-code-input").required = true;
    $("join-submit").textContent = "Join room";
    $("create-invite").hidden = true;
    $("invite-area").hidden = true;
    $("invite-help").textContent = "Share the room code or invite link. Disconnected players reconnect automatically while their tab stays open.";
    $("back-link").href = "../relay/index.html";
    const code = new URLSearchParams(location.search).get("room");
    if (code) {
      $("room-code-input").value = code;
      show("join");
    }
  }
  setInterval(updateTimer, 250);
  window.addEventListener("pagehide", () => { clearTimeout(roundTimeout); relay?.disconnect(); room.dispose(); });
})();
