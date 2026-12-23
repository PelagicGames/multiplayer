// Copyright (C) 2026 Pelagic Games
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const { randomUUID } = require("node:crypto");
const { EventEmitter } = require("node:events");

function fixture() {
  const errors = [];
  const received = [];
  const context = vm.createContext({
    window: {}, crypto: { randomUUID }, console,
    setTimeout, clearTimeout, setInterval, clearInterval
  });
  vm.runInContext(fs.readFileSync(`${__dirname}/peer-room.js`, "utf8"), context);
  const room = new context.window.PeerRoom({
    gameId: "test-game", canJoin: () => true, getTransferState: () => null,
    onTransfer() {}, onRoster() {}, onStatus() {},
    onMessage: (id, body) => received.push([id, body]), onError: (error) => errors.push(error)
  });
  const link = (id) => ({
    id, lastSeen: Date.now(), fragments: null,
    connection: { close() {} },
    channel: { readyState: "open", sent: [], send(text) { this.sent.push(text); } }
  });
  return { room, link, errors, received };
}

test("chunked snapshots round-trip through the ordered protocol without exposing another game's messages", () => {
  const { room, link, received } = fixture();
  room.role = "guest";
  room.hostId = "host";
  const peer = link("host");
  room.hostLink = peer;
  const body = { kind: "snapshot", value: "name".repeat(12000) };
  room.send(peer, { type: "app", body });
  assert(peer.channel.sent.length > 1);
  for (const frame of peer.channel.sent) room.receiveFrame(peer, frame);
  assert.equal(JSON.stringify(received[0]), JSON.stringify(["host", body]));
  assert.throws(() => room.receiveFrame(peer, '{"type":"app","game":"wrong","body":{}}'), /different game/);
  assert.throws(() => room.receiveFrame(peer, '{"frame":"missing","index":1,"total":2,"part":"x"}'), /Incomplete/);
});

test("introductions enforce open-lobby membership and protect reconnect identities", () => {
  const { room, link } = fixture();
  room.role = "host";
  room.hostId = "host";
  room.id = "host";
  room.epoch = 1;
  room.roster = [{ id: "host", name: "Host", connected: true }];
  const original = link(null);
  room.hello(original, { type: "hello", id: "guest", token: "secret", name: " Guest " });
  assert.equal(room.roster.length, 2);
  assert.equal(room.roster[1].name, "Guest");
  room.canJoin = () => false;
  assert.throws(() => room.hello(link(null), { type: "hello", id: "new", token: "new", name: "New" }), /lobby is closed/);
  assert.throws(() => room.hello(link(null), { type: "hello", id: "guest", token: "wrong", name: "Guest" }), /seat belongs/);
  room.hello(link(null), { type: "hello", id: "guest", token: "secret", name: "Guest" });
  assert.equal(room.roster.length, 2);
});

test("relay member IDs come from the host's own offer and follow reconnects", () => {
  const { room, link } = fixture();
  Object.assign(room, { role: "host", hostId: "host", id: "host", epoch: 1 });
  room.roster = [{ id: "host", name: "Host", connected: true }];
  room.setRelayId("relay-host");
  const first = Object.assign(link(null), { relayId: "relay-a" });
  room.hello(first, { type: "hello", id: "guest", token: "secret", name: "Guest", relayId: "spoofed" });
  assert.deepEqual(room.roster.map((player) => player.relayId), ["relay-host", "relay-a"]);
  room.hello(Object.assign(link(null), { relayId: "relay-b" }), { type: "hello", id: "guest", token: "secret", name: "Guest" });
  assert.equal(room.roster[1].relayId, "relay-b");
  assert(room.validRoster(room.roster, "host"));
  assert(!room.validRoster([{ id: "host", name: "Host", connected: true, relayId: "x".repeat(101) }], "host"));
});

test("backing out during relay admission does not connect after the ticket arrives", async () => {
  const { room } = fixture();
  let connectCount = 0;
  const context = vm.createContext({
    window: { io: () => { connectCount += 1; } }, AbortController, console,
    setTimeout, clearTimeout, clearInterval
  });
  vm.runInContext(fs.readFileSync(`${__dirname}/relay-room.js`, "utf8"), context);
  const relay = new context.window.RelayRoom({ url: "http://localhost", room });
  let started;
  const ticketStarted = new Promise((resolve) => { started = resolve; });
  let finishTicket;
  relay.ticket = () => new Promise((resolve) => { finishTicket = resolve; started(); });
  const joining = relay.join("ABCD2345", "Guest");
  await ticketStarted;
  await relay.leave();
  finishTicket("unused");
  await joining;
  assert.equal(connectCount, 0);
  assert.equal(relay.state, "idle");
});

test("password-protected creation fails closed against a signaling server that cannot confirm protection", async () => {
  const { room } = fixture();
  room.role = "host";
  const context = vm.createContext({ window: { io(url, options) {
    return Object.assign(new EventEmitter(), { auth: options.auth, disconnect() {},
      connect() { queueMicrotask(() => this.emit("welcome", { code: "ABCD2345", peerId: "host", peers: [] })); } });
  } }, AbortController, setTimeout, clearTimeout, clearInterval, console });
  vm.runInContext(fs.readFileSync(`${__dirname}/relay-room.js`, "utf8"), context);
  const relay = new context.window.RelayRoom({ url: "http://localhost", room });
  relay.ticket = async () => "test-ticket";
  await assert.rejects(relay.create("test-password"), /must be updated/);
  assert.equal(relay.session, null);
  assert.equal(relay.state, "idle");
});

test("relay room installs TURN credentials before negotiation and clears them on leave", () => {
  const { room } = fixture();
  const context = vm.createContext({ window: {}, clearInterval() {}, setInterval() {} });
  vm.runInContext(fs.readFileSync(`${__dirname}/relay-room.js`, "utf8"), context);
  const relay = new context.window.RelayRoom({ url: "http://localhost", room });
  const socket = Object.assign(new EventEmitter(), { disconnect() {} });
  const turnServer = { urls: "turn:turn.example", username: "test", credential: "test" };
  relay.socket = socket;
  relay.listen(socket);
  let checked = false;
  relay.check = () => {
    checked = true;
    assert.equal(room.turnServer, turnServer);
  };
  socket.emit("welcome", { code: "ABCD2345", peerId: "host", peers: [], turnServer });
  assert(checked);
  relay.disconnect();
  assert.equal(room.turnServer, undefined);
});

test("TURN offers get extra time to connect before the host retries", () => {
  const { room } = fixture();
  let time = 31000;
  const context = vm.createContext({ window: {}, Date: { now: () => time } });
  vm.runInContext(fs.readFileSync(`${__dirname}/relay-room.js`, "utf8"), context);
  room.role = "host";
  room.turnServer = { urls: "turn:turn.example" };
  room.pending.set("invite", {});
  room.cancelInvite = (id) => room.pending.delete(id);
  const relay = new context.window.RelayRoom({ url: "http://localhost", room });
  Object.assign(relay, { state: "connected", session: { peerId: "host" },
    members: [{ id: "guest", connected: true }] });
  relay.offers.set("guest", { inviteId: "invite", at: 0 });
  const retries = [];
  relay.offer = async (id) => { retries.push(id); };

  relay.check();
  assert(room.pending.has("invite"));
  assert.deepEqual(retries, []);
  time = 46000;
  relay.check();
  assert(!room.pending.has("invite"));
  assert.deepEqual(retries, ["guest"]);
});

test("transfer waits for all required acknowledgements and leaves the old topology intact on abort", () => {
  const { room, link, errors } = fixture();
  room.role = "host";
  room.id = "host";
  room.hostId = "host";
  room.epoch = 1;
  room.roster = [
    { id: "host", name: "Host", connected: true },
    { id: "next", name: "Next", connected: true },
    { id: "other", name: "Other", connected: true }
  ];
  room.peers.set("next", link("next"));
  room.peers.set("other", link("other"));
  room.transferHost("next");
  const id = room.outgoing.id;
  room.ready(room.peers.get("next"), { id });
  assert.equal(room.role, "host");
  assert.equal(room.hostId, "host");
  assert.throws(() => room.relay(room.peers.get("other"), {
    id, to: "host", signal: { type: "offer", sdp: "v=0" }
  }), /Invalid transfer signal/);
  room.abortTransfer("Test cancellation");
  assert.equal(room.busy, false);
  assert.equal(room.peers.size, 2);
  assert.equal(errors[0].message, "Test cancellation");
  assert(room.peers.get("next").channel.sent.some((text) => JSON.parse(text).type === "transfer-abort"));
  room.dispose();
});

test("leaving deliberately does not report the host's departure acknowledgement as a lost connection", async () => {
  const { room, link, errors } = fixture();
  room.role = "guest";
  room.hostLink = link("host");
  room.hostLink.channel.send = () => room.lost(room.hostLink);
  await room.leave();
  assert.equal(errors.length, 0);
  assert.equal(room.role, null);
  assert.equal(room.hostLink, null);
});
