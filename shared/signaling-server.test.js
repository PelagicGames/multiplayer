// Copyright (C) 2026 Pelagic Games
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createHmac } = require("node:crypto");
const { io } = require("socket.io-client");
const { createSignalingServer, environmentConfig } = require("./signaling-server.js");
const { createAdmissionTicket } = require("./signaling-auth.js");

const testKeys = { alpha: "test-only-alpha-key-not-a-secret-000000", beta: "test-only-beta-key-not-a-secret-0000000" };
const origin = "https://games.example";
const description = (type = "offer") => ({
  type, sdp: "v=0\r\no=- 1 1 IN IP4 127.0.0.1\r\ns=-\r\nt=0 0\r\nm=application 9 UDP/DTLS/SCTP webrtc-datachannel\r\n"
});

function event(socket, name, predicate = () => true) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { socket.off(name, receive); reject(new Error(`Timed out waiting for ${name}`)); }, 2000);
    function receive(value) {
      if (!predicate(value)) return;
      clearTimeout(timer);
      socket.off(name, receive);
      resolve(value);
    }
    socket.on(name, receive);
  });
}

async function waitFor(predicate) {
  const deadline = performance.now() + 2000;
  while (!predicate()) {
    if (performance.now() >= deadline) throw new Error("Condition did not become true.");
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}
function policyFile(value) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "multiplayer-blocklist-"));
  const file = path.join(directory, "policy.json");
  const write = (value) => fs.writeFileSync(file, JSON.stringify(value));
  write(value);
  return { file, write, close: () => { fs.rmSync(file, { force: true }); fs.rmdirSync(directory); } };
}
const fromIp = (ip) => ({ extraHeaders: { Origin: origin, "X-Forwarded-For": ip } });

async function fixture(t, options = {}) {
  let time = Date.now();
  const sockets = [];
  const logs = [];
  const app = createSignalingServer({
    admissionKeys: testKeys, allowedOrigins: options.development ? ["http://localhost:8000"] : [origin],
    now: () => time, limits: { sweepMs: 5, signalAckMs: 50, ...options.limits },
    development: options.development || false,
    blocklistFile: options.blocklistFile, trustedProxyIps: options.trustedProxyIps || [],
    clientIpHeader: options.clientIpHeader, publicTickets: options.publicTickets || false,
    turnUrls: options.turnUrls, turnSecret: options.turnSecret,
    logger: { info: (...args) => logs.push(args), warn: (...args) => logs.push(args), error: (...args) => logs.push(args) }
  });
  await new Promise((resolve) => app.server.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${app.server.address().port}`;
  t.after(async () => { sockets.forEach((socket) => socket.disconnect()); await app.close(); });
  function ticket(gameId = "alpha", action = "create", roomCode, extra = {}) {
    return createAdmissionTicket({ key: testKeys[gameId], gameId, action, roomCode, now: time, ...extra });
  }
  async function connect(auth = {}, extra = {}) {
    const gameId = auth.gameId || "alpha";
    const action = auth.action || "create";
    const socket = io(url, {
      autoConnect: false, reconnection: false, transports: ["websocket"],
      extraHeaders: { Origin: options.development ? "http://localhost:8000" : origin, ...extra.extraHeaders },
      ...extra,
      auth: { gameId, action, ...(action === "resume" ? {} : {
        ticket: auth.ticket === undefined ? ticket(gameId, action, auth.roomCode) : auth.ticket
      }), ...auth }
    });
    sockets.push(socket);
    const welcome = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => { socket.disconnect(); reject(new Error("Connection timed out.")); }, 2000);
      socket.once("welcome", (value) => { clearTimeout(timer); resolve(value); });
      socket.once("connect_error", (error) => { clearTimeout(timer); reject(error); });
      socket.connect();
    });
    return { socket, welcome };
  }
  const send = (socket, name, payload = {}) => socket.timeout(1500).emitWithAck(name, payload);
  return { app, url, connect, ticket, send, logs, advance: (ms) => { time += ms; }, time: () => time };
}

test("room codes support both transports and route SDP only between members of the same game and room", async (t) => {
  const f = await fixture(t);
  const a = await f.connect();
  const b = await f.connect({ action: "join", roomCode: a.welcome.code }, { transports: ["polling"] });
  const elsewhere = await f.connect();
  const otherGame = await f.connect({ gameId: "beta" });
  let received;
  b.socket.on("signal", (value, acknowledge) => { received = value; acknowledge({ ok: true }); });
  const sent = await f.send(a.socket, "signal", {
    to: b.welcome.peerId, from: "forged", negotiationId: "neg-1", description: description()
  });
  assert.equal(sent.ok, true);
  assert.equal(received.from, a.welcome.peerId);
  assert.equal(received.negotiationId, "neg-1");
  assert.deepEqual(received.description, description());
  for (const target of [elsewhere, otherGame]) {
    const result = await f.send(a.socket, "signal", {
      to: target.welcome.peerId, negotiationId: "neg-2", description: description()
    });
    assert.equal(result.code, "peer_missing");
  }
  assert.equal(a.socket.io.engine.transport.name, "websocket");
  assert.equal(b.socket.io.engine.transport.name, "polling");
  assert.equal(a.welcome.turnServer, undefined);
  assert.equal((await f.send(b.socket, "heartbeat")).turnServer, undefined);
  const left = event(b.socket, "room", (room) => room.peers.every((peer) => peer.id !== a.welcome.peerId));
  assert.equal((await f.send(a.socket, "leave")).ok, true);
  await left;
  assert.equal((await f.connect({ action: "join", roomCode: a.welcome.code })).welcome.code, a.welcome.code);
});

test("TURN credentials are private to admitted peers, expire, and refresh via heartbeat", async (t) => {
  const turnUrls = ["turn:turn.example:3478?transport=udp", "turns:turn.example:443?transport=tcp"];
  const turnSecret = "test-only-coturn-secret-not-for-production";
  const config = environmentConfig({
    SIGNAL_ADMISSION_KEYS: JSON.stringify(testKeys),
    SIGNAL_TURN_URLS: turnUrls.join(", "), SIGNAL_TURN_SECRET: turnSecret
  });

  assert.deepEqual(config.turnUrls, turnUrls);
  assert.throws(() => createSignalingServer({ ...config, allowedOrigins: [origin], turnSecret: undefined }),
    /Configure SIGNAL_TURN_URLS/);
  const f = await fixture(t, config);
  const host = await f.connect();
  const broadcast = event(host.socket, "room", (room) => room.peers.length === 2);
  const guest = await f.connect({ action: "join", roomCode: host.welcome.code });
  function checkCredentials(value, peerId) {
    const username = `${Math.floor(f.time() / 1000) + 86400}:${peerId}`;
    assert.deepEqual(value.turnServer, {
      urls: turnUrls, username, credential: createHmac("sha1", turnSecret).update(username).digest("base64")
    });
    assert(!JSON.stringify(value).includes(turnSecret));
  }
  checkCredentials(host.welcome, host.welcome.peerId);
  checkCredentials(guest.welcome, guest.welcome.peerId);
  assert(!JSON.stringify(await broadcast).includes("turnServer"));
  f.advance(20000);
  const heartbeat = await f.send(guest.socket, "heartbeat");
  checkCredentials(heartbeat, guest.welcome.peerId);
  assert.notEqual(heartbeat.turnServer.credential, guest.welcome.turnServer.credential);
});

test("optional room passwords gate new seats but not authenticated resumes and never enter public messages", async (t) => {
  const f = await fixture(t);
  const password = "test-only-room-password";
  await assert.rejects(f.connect({ password: "short" }), (error) => error.data.code === "invalid_request");
  const host = await f.connect({ password });
  const roomCode = host.welcome.code;
  await assert.rejects(f.connect({ action: "join", roomCode }), (error) => error.data.code === "unauthorized");
  await assert.rejects(f.connect({ action: "join", roomCode, password: "incorrect" }), (error) => error.data.code === "unauthorized");
  const guest = await f.connect({ action: "join", roomCode, password });
  const resumed = await f.connect({ action: "resume", roomCode, resumeToken: guest.welcome.resumeToken });
  assert.equal(resumed.welcome.peerId, guest.welcome.peerId);
  assert(!JSON.stringify([host.welcome, guest.welcome, f.logs]).includes(password));
  assert.equal(host.welcome.passwordProtected, true);
  assert.equal(host.welcome.password, undefined);
  const open = await f.connect();
  assert.equal(open.welcome.passwordProtected, false);
  await f.connect({ action: "join", roomCode: open.welcome.code });
});

test("failed password guesses temporarily block the source IP across rooms without blocking another IP", async (t) => {
  const f = await fixture(t, { clientIpHeader: "X-Forwarded-For",
    limits: { failedJoinsBeforeBlock: 2, joinBlockMs: 1000 } });
  const password = "test-only-room-password";
  const host = await f.connect({ password }, fromIp("198.51.100.1"));
  const auth = { action: "join", roomCode: host.welcome.code };
  for (let i = 0; i < 2; i++) await assert.rejects(f.connect({ ...auth, password: "wrong" }, fromIp("198.51.100.2")),
    (error) => error.data.code === "unauthorized");
  await assert.rejects(f.connect({ ...auth, password }, fromIp("198.51.100.2")), (error) => error.data.code === "rate_limited");
  await assert.rejects(f.connect({}, fromIp("198.51.100.2")), (error) => error.data.code === "rate_limited");
  await f.connect({ ...auth, password }, fromIp("198.51.100.3"));
  f.advance(1001);
  await f.connect({ ...auth, password }, fromIp("198.51.100.2"));
});

test("admission attempts share an IP budget even with fresh sockets and tickets", async (t) => {
  const f = await fixture(t, { limits: { admissionsPerIpPerMinute: 2 } });
  await f.connect();
  await f.connect();
  await assert.rejects(f.connect(), (error) => error.data.code === "rate_limited");
  f.advance(60001);
  await f.connect();
});

test("HTTP room-code guesses also trigger temporary admission blocks", async (t) => {
  const f = await fixture(t, { publicTickets: true, limits: { failedJoinsBeforeBlock: 2 } });
  const request = () => fetch(`${f.url}/ticket`, { method: "POST",
    headers: { Origin: origin, "Content-Type": "application/json" },
    body: JSON.stringify({ gameId: "alpha", action: "join", roomCode: "ZZZZZZZZ" }) });
  assert.equal((await request()).status, 400);
  assert.equal((await request()).status, 400);
  assert.equal((await request()).status, 429);
  await assert.rejects(f.connect(), (error) => error.data.code === "rate_limited");
});

test("password derivation refuses excess concurrent work rather than accumulating a hash-job queue", async (t) => {
  const f = await fixture(t, { limits: { maxPasswordJobs: 1 } });
  const results = await Promise.allSettled([
    f.connect({ password: "first-test-password" }), f.connect({ password: "second-test-password" })
  ]);
  assert.equal(results.filter((result) => result.status === "fulfilled").length, 1);
  assert.equal(results.find((result) => result.status === "rejected").reason.data.code, "capacity");
});

test("admission rejects missing, expired, tampered, wrong-game, wrong-room and reused tickets", async (t) => {
  const f = await fixture(t, { limits: { admissionsPerIpPerMinute: 60 } });
  const a = await f.connect();
  const token = f.ticket();
  await f.connect({ ticket: token });
  await assert.rejects(f.connect({ ticket: token }), (error) => error.data.code === "ticket_used");
  await assert.rejects(f.connect({ ticket: "" }), (error) => error.data.code === "unauthorized");
  await assert.rejects(f.connect({ ticket: "" }, { extraHeaders: {} }), (error) => error.data.code === "unauthorized");
  const racingTicket = f.ticket();
  const results = await Promise.allSettled([f.connect({ ticket: racingTicket }), f.connect({ ticket: racingTicket })]);
  assert.equal(results.filter((result) => result.status === "fulfilled").length, 1);
  assert.equal(results.find((result) => result.status === "rejected").reason.data.code, "ticket_used");
  const expired = f.ticket("alpha", "create", undefined, { now: f.time() - 10000, ttlSeconds: 1 });
  await assert.rejects(f.connect({ ticket: expired }), (error) => error.data.code === "unauthorized");
  const parts = f.ticket().split(".");
  const claims = JSON.parse(Buffer.from(parts[1], "base64url").toString());
  parts[1] = Buffer.from(JSON.stringify({ ...claims, exp: claims.exp + 1000 })).toString("base64url");
  await assert.rejects(f.connect({ ticket: parts.join(".") }), (error) => error.data.code === "unauthorized");
  await assert.rejects(f.connect({ gameId: "beta", ticket: f.ticket("alpha") }),
    (error) => error.data.code === "unauthorized");
  const other = await f.connect();
  await assert.rejects(f.connect({ action: "join", roomCode: other.welcome.code,
    ticket: f.ticket("alpha", "join", a.welcome.code) }), (error) => error.data.code === "unauthorized");
  await assert.rejects(f.connect({ gameId: "beta", action: "join", roomCode: a.welcome.code }),
    (error) => error.data.code === "room_missing");
  assert.throws(() => createAdmissionTicket({ key: testKeys.alpha, action: "create" }), /Invalid admission/);
  assert.throws(() => createAdmissionTicket({ key: testKeys.alpha, gameId: "alpha", action: "create", now: NaN }), /Invalid admission/);
});

test("remaining members keep the room available after its creator disconnects and expires", async (t) => {
  const f = await fixture(t);
  const a = await f.connect();
  const b = await f.connect({ action: "join", roomCode: a.welcome.code });
  const detached = event(b.socket, "room", (room) => room.peers.some((peer) => peer.id === a.welcome.peerId && !peer.connected));
  a.socket.disconnect();
  await detached;
  f.advance(80000);
  assert.equal((await f.send(b.socket, "heartbeat")).ok, true);
  f.advance(15000);
  await event(b.socket, "room", (room) => room.peers.length === 1);
  const c = await f.connect({ action: "join", roomCode: a.welcome.code });
  c.socket.on("signal", (message, acknowledge) => acknowledge({ ok: true }));
  assert.equal((await f.send(b.socket, "signal", {
    to: c.welcome.peerId, negotiationId: "new-host-negotiation", description: description()
  })).ok, true);
  assert.equal(c.welcome.code, a.welcome.code);
});

test("session credentials resume the same identity but cannot move it to another room", async (t) => {
  const f = await fixture(t);
  const a = await f.connect();
  const other = await f.connect();
  await assert.rejects(f.connect({ action: "resume", roomCode: other.welcome.code,
    resumeToken: a.welcome.resumeToken }), (error) => error.data.code === "unauthorized");
  await assert.rejects(f.connect({ action: "resume", roomCode: 22222222,
    resumeToken: a.welcome.resumeToken }), (error) => error.data.code === "invalid_request");
  a.socket.disconnect();
  f.advance(30000);
  const resumed = await f.connect({ action: "resume", roomCode: a.welcome.code,
    resumeToken: a.welcome.resumeToken });
  assert.equal(resumed.welcome.peerId, a.welcome.peerId);
  assert.equal(resumed.welcome.resumeToken, a.welcome.resumeToken);
  assert(resumed.welcome.peers.every((peer) => !("resumeToken" in peer)));
  assert.equal((await f.send(resumed.socket, "leave")).ok, true);
  await assert.rejects(f.connect({ action: "resume", roomCode: a.welcome.code,
    resumeToken: a.welcome.resumeToken }), (error) => error.data.code === "unauthorized");
});

test("heartbeats do not prevent inactivity expiry; meaningful activity renews it", async (t) => {
  const f = await fixture(t, { limits: { heartbeatMs: 10, sessionTimeoutMs: 100, roomIdleMs: 300, sweepMs: 60000 } });
  const a = await f.connect();
  for (let i = 0; i < 5; i++) { f.advance(50); assert.equal((await f.send(a.socket, "heartbeat")).ok, true); }
  assert.equal((await f.send(a.socket, "activity")).ok, true);
  f.advance(50);
  assert.equal((await f.send(a.socket, "heartbeat")).ok, true);
  for (let i = 0; i < 4; i++) { f.advance(50); await f.send(a.socket, "heartbeat"); }
  const ended = event(a.socket, "session-ended");
  f.advance(51);
  // An activity message cannot revive a room whose deadline passed before maintenance ran.
  assert.equal((await f.send(a.socket, "activity")).code, "room_expired");
  await assert.rejects(f.connect({ action: "join", roomCode: a.welcome.code }),
    (error) => error.data.code === "room_missing");
  assert.match((await ended).reason, /Room expired/);
});

test("a room with no connected members expires after its reconnect grace period", async (t) => {
  const f = await fixture(t, { limits: { heartbeatMs: 10, sessionTimeoutMs: 1000, emptyGraceMs: 100 } });
  const a = await f.connect();
  a.socket.disconnect();
  // Let the real transport close before moving the injected application clock.
  await new Promise((resolve) => setTimeout(resolve, 20));
  f.advance(101);
  await assert.rejects(f.connect({ action: "resume", roomCode: a.welcome.code,
    resumeToken: a.welcome.resumeToken }), (error) => error.data.code === "room_missing");
});

test("signal delivery bounds outstanding requests, requires acknowledgement and validates SDP", async (t) => {
  const f = await fixture(t, { limits: { signalAckMs: 250, maxPendingSignalsPerPeer: 1 } });
  const a = await f.connect();
  const b = await f.connect({ action: "join", roomCode: a.welcome.code });
  b.socket.on("signal", () => {});
  const received = event(b.socket, "signal");
  const pending = f.send(a.socket, "signal", {
    to: b.welcome.peerId, negotiationId: "unacknowledged", description: description()
  });
  await received;
  assert.equal((await f.send(a.socket, "signal", {
    to: b.welcome.peerId, negotiationId: "too-many-pending", description: description()
  })).code, "capacity");
  assert.equal((await pending).code, "delivery_failed");
  assert.equal((await f.send(a.socket, "signal", {
    to: b.welcome.peerId, negotiationId: "oversize",
    description: { type: "offer", sdp: description().sdp + "x".repeat(50001) }
  })).code, "invalid_request");
  assert.equal((await f.send(a.socket, "signal", {
    to: b.welcome.peerId, negotiationId: "bad-type", description: description("rollback")
  })).code, "invalid_request");
});

test("per-game capacity and session rate limits bound use without giving one game another's room", async (t) => {
  const f = await fixture(t, { limits: { maxRoomsPerGame: 1, maxPeersPerGame: 2, messagesPerMinute: 2 } });
  const a = await f.connect();
  await assert.rejects(f.connect(), (error) => error.data.code === "capacity");
  await f.connect({ action: "join", roomCode: a.welcome.code });
  await assert.rejects(f.connect({ action: "join", roomCode: a.welcome.code }),
    (error) => error.data.code === "capacity");
  const beta = await f.connect({ gameId: "beta" });
  assert.equal(beta.welcome.gameId, "beta");
  assert.equal((await f.send(a.socket, "heartbeat")).ok, true);
  assert.equal((await f.send(a.socket, "heartbeat")).ok, true);
  assert.equal((await f.send(a.socket, "activity")).code, "rate_limited");
  f.advance(60001);
  assert.equal((await f.send(a.socket, "heartbeat")).ok, true);
});

test("untrusted origins and forged forwarding headers cannot bypass handshake limits", async (t) => {
  const f = await fixture(t, { limits: { handshakesPerMinute: 2 } });
  await assert.rejects(f.connect({}, { extraHeaders: { Origin: "https://attacker.example" } }));
  await f.connect({}, { extraHeaders: { Origin: origin, "X-Forwarded-For": "192.0.2.1" } });
  await f.connect({}, { extraHeaders: { Origin: origin, "X-Forwarded-For": "192.0.2.2" } });
  await assert.rejects(f.connect({}, { extraHeaders: { Origin: origin, "X-Forwarded-For": "192.0.2.3" } }));
  assert(f.logs.some((entry) => entry[1].code === "rate_limited"));
});

test("the development issuer/demo are local-only and absent in production", async (t) => {
  const prod = await fixture(t);
  assert.equal((await fetch(`${prod.url}/dev/ticket`, { method: "POST" })).status, 404);
  assert.equal((await fetch(`${prod.url}/`)).status, 404);
  const dev = await fixture(t, { development: true });
  const request = (body, requestOrigin) => fetch(`${dev.url}/dev/ticket`, {
    method: "POST", headers: { "Content-Type": "application/json", Origin: requestOrigin },
    body: JSON.stringify(body)
  });
  assert.equal((await request({ gameId: "alpha", action: "create" }, "https://attacker.example")).status, 403);
  const reply = await request({ gameId: "alpha", action: "create" }, dev.url);
  assert.equal(reply.status, 200);
  const admitted = await dev.connect({ ticket: (await reply.json()).ticket });
  assert.equal(admitted.welcome.gameId, "alpha");
  assert.equal((await request({ padding: "x".repeat(5000) }, dev.url)).status, 413);
  assert.match(await (await fetch(`${dev.url}/`)).text(), /Signaling server local test/);
  assert.equal((await fetch(`${dev.url}/signaling-auth.js`)).status, 404);
  assert.throws(() => environmentConfig({ HOST: "0.0.0.0" }, true), /loopback/);
  assert.throws(() => environmentConfig({ SIGNAL_ADMISSION_KEYS: "{}" }, true), /production admission keys/);
});

test("the opt-in public issuer is origin-checked, rate-limited and reports missing rooms", async (t) => {
  const f = await fixture(t, { publicTickets: true, limits: { handshakesPerMinute: 4 } });
  const request = (body, headers = { Origin: origin }) => fetch(`${f.url}/ticket`, {
    method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body)
  });
  assert.equal((await fetch(`${f.url}/ticket`, { method: "OPTIONS", headers: { Origin: origin } })).status, 204);
  assert.equal((await request({ gameId: "alpha", action: "create" }, {})).status, 403);
  assert.equal((await request({ gameId: "alpha", action: "create" }, { Origin: "https://attacker.example" })).status, 403);
  const created = await f.connect({ ticket: (await (await request({ gameId: "alpha", action: "create" })).json()).ticket });
  const missing = await request({ gameId: "alpha", action: "join", roomCode: "ABCDEFGH" });
  assert.equal((await missing.json()).code, "room_missing");
  const joined = await request({ gameId: "alpha", action: "join", roomCode: created.welcome.code });
  assert.equal(joined.status, 200);
  assert.equal((await request({ gameId: "alpha", action: "create" })).status, 429);
  assert.equal((await fetch(`${f.url}/dev/ticket`, { method: "POST" })).status, 404);
  assert.match(await (await fetch(`${f.url}/socket.io/socket.io.min.js`)).text(), /Socket\.IO/);
});

test("a platform client-IP header replaces the socket address for quotas, including port-suffixed values", async (t) => {
  assert.throws(() => createSignalingServer({ admissionKeys: testKeys, allowedOrigins: [origin],
    clientIpHeader: "x-client-ip", trustedProxyIps: ["127.0.0.1"] }), /not both/);
  const f = await fixture(t, { clientIpHeader: "X-Client-IP", limits: { maxRoomsPerIp: 1 } });
  const as = (ip) => ({ extraHeaders: { Origin: origin, "X-Client-IP": ip } });
  await f.connect({}, as("192.0.2.1"));
  await assert.rejects(f.connect({}, as("192.0.2.1:50000")), /room-creation capacity/);
  await f.connect({}, as("[2001:db8::1]:443"));
  await assert.rejects(f.connect({}, as("not-an-ip")));
  assert(f.app.getMetrics().topIps.some((row) => row.ip === "2001:db8::1"));
  assert.equal((await fetch(`${f.url}/healthz`)).status, 200);
  assert.equal(environmentConfig({ SIGNAL_ADMISSION_KEYS: JSON.stringify(testKeys), SIGNAL_PUBLIC_TICKETS: "true",
    SIGNAL_CLIENT_IP_HEADER: "X-Client-IP" }).clientIpHeader, "X-Client-IP");
  assert.throws(() => environmentConfig({ SIGNAL_ADMISSION_KEYS: "{}", SIGNAL_PUBLIC_TICKETS: "yes" }), /true or false/);
});

test("IP room/session quotas survive creator departure and constrain identity migration", async (t) => {
  const f = await fixture(t, { trustedProxyIps: ["127.0.0.1"], limits: { maxRoomsPerIp: 1, maxPeersPerIp: 2 } });
  const a = await f.connect({}, fromIp("192.0.2.1"));
  await assert.rejects(f.connect({}, fromIp("192.0.2.1")), /room-creation capacity/);
  const b = await f.connect({ action: "join", roomCode: a.welcome.code }, fromIp("192.0.2.1"));
  await assert.rejects(f.connect({ action: "join", roomCode: a.welcome.code }, fromIp("192.0.2.1")), /session capacity/);
  await f.connect({ action: "join", roomCode: a.welcome.code }, fromIp("192.0.2.2"));
  await f.connect({ gameId: "beta" }, fromIp("192.0.2.2"));
  assert.equal((await f.send(a.socket, "leave")).ok, true);
  await assert.rejects(f.connect({}, fromIp("192.0.2.1")), /room-creation capacity/);
  const resume = { action: "resume", roomCode: a.welcome.code, resumeToken: b.welcome.resumeToken };
  await assert.rejects(f.connect(resume, fromIp("192.0.2.2")), /session capacity/);
  const migrated = await f.connect(resume, fromIp("192.0.2.3"));
  assert.equal(migrated.welcome.peerId, b.welcome.peerId);
  assert.equal(f.app.getMetrics().topIps.find((row) => row.ip === "192.0.2.1").sessions, 0);
});

test("IP transport capacity is released on disconnect and global connection rate spans different IPs", async (t) => {
  const f = await fixture(t, { trustedProxyIps: ["127.0.0.1"],
    limits: { maxConnectionsPerIp: 1, globalHandshakesPerMinute: 2 } });
  const a = await f.connect({}, fromIp("192.0.2.1"));
  await assert.rejects(f.connect({}, fromIp("192.0.2.1")));
  await f.connect({}, fromIp("192.0.2.2"));
  await assert.rejects(f.connect({}, fromIp("192.0.2.3")));
  assert(f.logs.some((entry) => entry[1]?.error?.includes("global connection attempts")));
  a.socket.disconnect();
  await waitFor(() => f.app.getMetrics().transports === 1);
  f.advance(60001);
  assert.equal((await f.connect({}, fromIp("192.0.2.1"))).welcome.gameId, "alpha");
});

test("IP/game/global message budgets count missing acknowledgements and reset after a minute", async (t) => {
  const f = await fixture(t, { trustedProxyIps: ["127.0.0.1"], limits: {
    messagesPerIpPerMinute: 2, messagesPerGamePerMinute: 3, globalMessagesPerMinute: 4
  } });
  const a = await f.connect({}, fromIp("192.0.2.1"));
  const b = await f.connect({ action: "join", roomCode: a.welcome.code }, fromIp("192.0.2.1"));
  const c = await f.connect({ action: "join", roomCode: a.welcome.code }, fromIp("192.0.2.3"));
  const beta = await f.connect({ gameId: "beta" }, fromIp("192.0.2.2"));
  assert.equal((await f.send(a.socket, "heartbeat")).ok, true);
  const missingAck = event(b.socket, "request-error");
  b.socket.emit("heartbeat", {});
  assert.equal((await missingAck).code, "invalid_request");
  assert.match((await f.send(b.socket, "heartbeat")).error, /IP messages/);
  assert.equal((await f.send(c.socket, "heartbeat")).ok, true);
  assert.match((await f.send(c.socket, "activity")).error, /game messages/);
  assert.equal((await f.send(beta.socket, "heartbeat")).ok, true);
  assert.match((await f.send(beta.socket, "activity")).error, /global messages/);
  assert.equal(f.app.getMetrics().totals.rejections.rate_limited, 3);
  f.advance(60001);
  assert.equal((await f.send(a.socket, "heartbeat")).ok, true);
});

test("live IP/game blocks revoke sessions, preserve other members and require fresh admission after unblocking", async (t) => {
  const policy = policyFile({ blockedIps: ["::ffff:c000:201"] });
  t.after(policy.close);
  const f = await fixture(t, { trustedProxyIps: ["127.0.0.1"], blocklistFile: policy.file,
    limits: { blocklistReloadMs: 5 } });
  await assert.rejects(f.connect({}, fromIp("192.0.2.1")));
  assert(f.logs.some((entry) => entry[1]?.code === "blocked" && entry[1].ip === "192.0.2.1"));
  const a = await f.connect({}, fromIp("192.0.2.2"));
  const b = await f.connect({ action: "join", roomCode: a.welcome.code }, fromIp("192.0.2.3"));
  const beta = await f.connect({ gameId: "beta" }, fromIp("192.0.2.4"));
  const ended = event(a.socket, "session-ended");
  policy.write({ blockedIps: ["192.0.2.1", "192.0.2.2"] });
  assert.match((await ended).reason, /Access revoked/);
  const c = await f.connect({ action: "join", roomCode: a.welcome.code }, fromIp("192.0.2.4"));
  await assert.rejects(f.connect({ action: "resume", roomCode: a.welcome.code,
    resumeToken: a.welcome.resumeToken }, fromIp("192.0.2.5")), /expired or belongs/);
  const gameEnded = event(beta.socket, "session-ended");
  policy.write({ blockedIps: ["192.0.2.1", "192.0.2.2"], blockedGames: ["beta"] });
  assert.match((await gameEnded).reason, /game is blocked/);
  assert.equal((await f.send(b.socket, "heartbeat")).ok, true);
  assert.equal((await f.send(c.socket, "heartbeat")).ok, true);
  await assert.rejects(f.connect({ gameId: "beta" }, fromIp("192.0.2.5")), /temporarily blocked/);
  policy.write({});
  await waitFor(() => !f.app.getMetrics().games.beta.blocked);
  assert.equal((await f.connect({ gameId: "beta" }, fromIp("192.0.2.1"))).welcome.gameId, "beta");
  assert.equal(f.app.getMetrics().totals.revokedSessions, 2);
});

test("invalid or missing blocklist reloads retain the last valid policy and report recovery", async (t) => {
  const policy = policyFile({ blockedIps: ["192.0.2.1"] });
  t.after(policy.close);
  const f = await fixture(t, { trustedProxyIps: ["127.0.0.1"], blocklistFile: policy.file,
    limits: { blocklistReloadMs: 5 } });
  fs.writeFileSync(policy.file, "{");
  await waitFor(() => Boolean(f.app.getMetrics().blocklist.error));
  await assert.rejects(f.connect({}, fromIp("192.0.2.1")));
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(f.logs.filter((entry) => entry[1]?.code === "blocklist_reload_failed").length, 1);
  fs.rmSync(policy.file);
  await waitFor(() => f.app.getMetrics().blocklist.error.includes("ENOENT"));
  await assert.rejects(f.connect({}, fromIp("192.0.2.1")));
  policy.write({ blockedIps: ["192.0.2.1"] });
  await waitFor(() => f.app.getMetrics().blocklist.error === null);
  await assert.rejects(f.connect({}, fromIp("192.0.2.1")));
});

test("invalid startup blocklists fail before listening rather than silently allowing access", (t) => {
  const policy = policyFile({ blockedIps: ["192.0.2.0/24"] });
  t.after(policy.close);
  const options = { admissionKeys: testKeys, allowedOrigins: [origin], blocklistFile: policy.file };
  assert.throws(() => createSignalingServer(options), /exact IP addresses/);
  policy.write({ blockedGames: ["unknown-game"] });
  assert.throws(() => createSignalingServer(options), /configured game IDs/);
  fs.writeFileSync(policy.file, " ".repeat(65537));
  assert.throws(() => createSignalingServer(options), /64 KiB/);
});

test("private monitoring exposes usage and rejection totals while bounding warning logs", async (t) => {
  const f = await fixture(t, { limits: { monitorMs: 5, rejectionLogsPerMinute: 2 } });
  const a = await f.connect();
  const b = await f.connect({ action: "join", roomCode: a.welcome.code });
  b.socket.on("signal", (message, acknowledge) => acknowledge({ ok: true }));
  await f.send(a.socket, "signal", { to: b.welcome.peerId, negotiationId: "metrics", description: description() });
  for (let i = 0; i < 3; i++) assert.equal((await f.send(a.socket, "unknown")).code, "invalid_request");
  await waitFor(() => f.logs.some((entry) => entry[0] === "Signaling usage"
    && JSON.parse(entry[1]).totals.rejections.invalid_request === 3));
  const metrics = f.app.getMetrics();
  assert.equal(metrics.sessions, 2);
  assert.equal(metrics.games.alpha.peers, 2);
  assert.equal(metrics.totals.signalsDelivered, 1);
  assert.equal(metrics.topIps[0].ip, "127.0.0.1");
  assert.equal(f.logs.filter((entry) => entry[0] === "Signaling request rejected").length, 2);
  assert.equal(f.logs.filter((entry) => entry[0].includes("Further signaling rejections")).length, 1);
  const logged = JSON.stringify(f.logs);
  assert(!logged.includes(a.welcome.resumeToken));
  assert(!logged.includes(description().sdp));
  assert(a.welcome.peers.every((peer) => !("ip" in peer)));
  assert.equal((await fetch(`${f.url}/metrics`)).status, 404);
  assert.equal((await fetch(`${f.url}/admin`)).status, 404);
});
