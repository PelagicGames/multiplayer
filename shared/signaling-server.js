// Copyright (C) 2026 Pelagic Games
"use strict";
const crypto = require("node:crypto");
const fs = require("node:fs");
const http = require("node:http");
const net = require("node:net");
const path = require("node:path");
const { Server } = require("socket.io");
const { createAdmissionTicket, verifyAdmissionTicket, validateKey, gamePattern, roomPattern } = require("./signaling-auth.js");

const turnTtlSeconds = 24 * 60 * 60;
const defaults = {
  heartbeatMs: 20000, sessionTimeoutMs: 90000, roomIdleMs: 30 * 60 * 1000,
  emptyGraceMs: 2 * 60 * 1000, signalAckMs: 5000, sweepMs: 1000,
  maxRooms: 100, maxRoomsPerGame: 50, maxPeers: 1000, maxPeersPerGame: 500,
  maxPeersPerRoom: 256, maxConnections: 2000, maxUsedTickets: 10000,
  maxTrackedIps: 10000, handshakesPerMinute: 60, messagesPerMinute: 120,
  maxPendingSignals: 128, maxPendingSignalsPerPeer: 8,
  maxRoomsPerIp: 5, maxPeersPerIp: 20, maxConnectionsPerIp: 40,
  globalHandshakesPerMinute: 1200, messagesPerIpPerMinute: 600,
  messagesPerGamePerMinute: 3000, globalMessagesPerMinute: 6000,
  blocklistReloadMs: 5000, monitorMs: 60000, rejectionLogsPerMinute: 60,
  admissionsPerIpPerMinute: 12, failedJoinsBeforeBlock: 5, joinBlockMs: 10 * 60 * 1000,
  maxPasswordJobs: 4
};
const object = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const loopback = (ip) => ["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(ip);
function normalizeIp(ip) {
  if (net.isIP(ip) !== 6) return ip;
  const canonical = new URL(`http://[${ip.split("%")[0]}]`).hostname.slice(1, -1);
  const mapped = /^::ffff:([a-f0-9]+):([a-f0-9]+)$/.exec(canonical);
  if (!mapped) return canonical;
  const high = parseInt(mapped[1], 16), low = parseInt(mapped[2], 16);
  return [high >> 8, high & 255, low >> 8, low & 255].join(".");
}

function readBlocklist(file, games) {
  // Reject special files without blocking while opening an accidentally configured FIFO.
  const descriptor = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NONBLOCK);
  try {
    if (!fs.fstatSync(descriptor).isFile()) throw new Error("The blocklist must be a regular file.");
    const buffer = Buffer.alloc(65537);
    let length = 0;
    while (length < buffer.length) {
      const count = fs.readSync(descriptor, buffer, length, buffer.length - length, length);
      if (!count) break;
      length += count;
    }
    if (length > 65536) throw new Error("The blocklist must not exceed 64 KiB.");
    const source = buffer.subarray(0, length).toString("utf8");
    let value;
    try { value = JSON.parse(source); }
    catch { throw new Error("The blocklist must be valid JSON."); }
    if (!object(value) || Object.keys(value).some((key) => !["blockedIps", "blockedGames"].includes(key))
      || ["blockedIps", "blockedGames"].some((key) => value[key] !== undefined && !Array.isArray(value[key]))
      || (value.blockedIps || []).some((ip) => typeof ip !== "string" || !net.isIP(ip))
      || (value.blockedGames || []).some((id) => typeof id !== "string" || !games.has(id))) {
      throw new Error("Use blockedIps containing exact IP addresses and blockedGames containing configured game IDs.");
    }
    return { source, ips: new Set((value.blockedIps || []).map(normalizeIp)),
      games: new Set(value.blockedGames || []) };
  } finally { fs.closeSync(descriptor); }
}

class RequestError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}
const refuse = (code, message) => { throw new RequestError(code, message); };

function readJson(request) {
  if (request.headers["content-type"]?.split(";")[0].trim() !== "application/json") {
    return Promise.reject(new RequestError("invalid_request", "Use application/json."));
  }
  return new Promise((resolve, reject) => {
    let size = 0;
    let settled = false;
    const chunks = [];
    request.on("data", (chunk) => {
      if (settled) return;
      size += chunk.length;
      if (size > 4096) {
        settled = true;
        reject(new RequestError("payload_too_large", "The request body is too large."));
      } else chunks.push(chunk);
    });
    request.on("end", () => {
      if (settled) return;
      try {
        const value = JSON.parse(Buffer.concat(chunks).toString("utf8"));
        if (!object(value)) throw new Error();
        resolve(value);
      } catch { reject(new RequestError("invalid_request", "Use a JSON object.")); }
    });
    request.on("error", reject);
    request.on("aborted", () => reject(new RequestError("invalid_request", "The request was interrupted.")));
  });
}

// Each member owns a leased session, not the room. No creator/host has special authority.
function createSignalingServer({
  admissionKeys, allowedOrigins = [], development = false, trustedProxyIps = [], clientIpHeader,
  publicTickets = false, limits: overrides = {}, blocklistFile, turnUrls, turnSecret, now = Date.now, logger = console
}) {
  if (!object(admissionKeys) || !Object.keys(admissionKeys).length) {
    throw new Error("Configure at least one game admission key.");
  }
  const keys = new Map(Object.entries(admissionKeys));
  for (const [id, key] of keys) {
    if (!gamePattern.test(id)) throw new Error("Game IDs must be lowercase letters, digits and hyphens.");
    validateKey(key);
  }
  if (!Array.isArray(allowedOrigins) || (!development && !allowedOrigins.length)) {
    throw new Error("Configure an explicit allowed-origin list.");
  }
  const origins = new Set(allowedOrigins.map((origin) => {
    const url = new URL(origin);
    if (url.origin !== origin || (url.protocol !== "https:" && !(url.protocol === "http:"
      && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)))) {
      throw new Error("Allowed origins must be exact HTTPS origins, or loopback HTTP origins.");
    }
    return origin;
  }));
  if (!Array.isArray(trustedProxyIps) || trustedProxyIps.some((ip) => !net.isIP(ip))) {
    throw new Error("Trusted proxy addresses must be explicit IP addresses.");
  }
  const proxies = new Set(trustedProxyIps.map(normalizeIp));
  if (clientIpHeader !== undefined && (typeof clientIpHeader !== "string"
    || !/^[a-z0-9-]{1,64}$/i.test(clientIpHeader) || proxies.size)) {
    throw new Error("Configure either a client-IP header name or trusted proxy addresses, not both.");
  }
  const ipHeader = clientIpHeader?.toLowerCase();
  if (typeof publicTickets !== "boolean") throw new Error("publicTickets must be true or false.");
  if (turnUrls !== undefined || turnSecret !== undefined) {
    if (!Array.isArray(turnUrls) || !turnUrls.length || turnUrls.some((url) =>
      typeof url !== "string" || !/^turns?:(?:[a-z0-9.-]+|\[[0-9a-f:]+\])(?::\d{1,5})?(?:\?transport=(?:udp|tcp))?$/i.test(url))
      || typeof turnSecret !== "string" || Buffer.byteLength(turnSecret) < 32) {
      throw new Error("Configure SIGNAL_TURN_URLS with TURN URLs and SIGNAL_TURN_SECRET with a separate secret of at least 32 bytes.");
    }
  }
  const limits = { ...defaults, ...overrides };
  if (Object.keys(overrides).some((key) => !Object.hasOwn(defaults, key))
    || Object.values(limits).some((value) => !Number.isSafeInteger(value) || value < 1)
    || limits.heartbeatMs >= limits.sessionTimeoutMs) throw new Error("Invalid signaling limits.");
  if (["info", "warn", "error"].some((method) => typeof logger[method] !== "function")) {
    throw new Error("The signaling logger must provide info, warn and error methods.");
  }
  if (blocklistFile !== undefined && (typeof blocklistFile !== "string" || !blocklistFile.trim())) {
    throw new Error("Configure a non-empty blocklist file path.");
  }
  const blocklistPath = blocklistFile === undefined ? null : path.resolve(blocklistFile);
  let blocklist = blocklistPath ? readBlocklist(blocklistPath, keys)
    : { source: null, ips: new Set(), games: new Set() };
  const blocklistStatus = { configured: Boolean(blocklistPath), loadedAt: blocklistPath ? now() : null, error: null };
  const rooms = new Map();
  const peers = new Map();
  const transports = new Map();
  const tokens = new Map();
  const usedTickets = new Map();
  const ipRates = new Map();
  const joinRates = new Map();
  let passwordJobs = 0;
  const gameCounts = new Map([...keys.keys()].map((id) => [id, { rooms: 0, peers: 0 }]));
  const window = () => ({ count: 0, expiresAt: 0 });
  const gameMessages = new Map([...keys.keys()].map((id) => [id, window()]));
  const globalHandshakes = window(), globalMessages = window(), rejectionLogs = window();
  const totals = { admissions: 0, resumes: 0, signalsDelivered: 0, revokedSessions: 0, blocklistReloadFailures: 0 };
  const rejections = Object.create(null);
  let pendingSignals = 0;
  let closing = false;
  const digest = (token) => crypto.createHash("sha256").update(token).digest("hex");

  function charge(rate, maximum, message) {
    if (rate.expiresAt <= now()) { rate.count = 0; rate.expiresAt = now() + 60000; }
    if (++rate.count > maximum) refuse("rate_limited", message);
  }
  function logFailure(error, context = {}) {
    // Never log handshake bodies, SDP, tickets, resume tokens, or query strings.
    const code = error instanceof RequestError ? error.code : "internal_error";
    rejections[code] = (rejections[code] || 0) + 1;
    const rate = ipRates.get(context.ip);
    if (rate) rate.rejections += 1;
    if (error instanceof RequestError) {
      if (rejectionLogs.expiresAt <= now()) { rejectionLogs.count = 0; rejectionLogs.expiresAt = now() + 60000; }
      if (++rejectionLogs.count <= limits.rejectionLogsPerMinute) {
        logger.warn("Signaling request rejected", { code, error: error.message, ...context });
      } else if (rejectionLogs.count === limits.rejectionLogsPerMinute + 1) {
        logger.warn("Further signaling rejections are summarized in usage metrics.");
      }
    } else logger.error("Unexpected signaling failure", { name: error.name, stack: error.stack, ...context });
  }
  function failure(error, context) {
    logFailure(error, context);
    return { ok: false, code: error instanceof RequestError ? error.code : "internal_error",
      error: error instanceof RequestError ? error.message : "Unexpected signaling server error." };
  }
  function json(response, status, value, origin) {
    const text = JSON.stringify(value);
    response.writeHead(status, {
      "Content-Type": "application/json; charset=utf-8", "Content-Length": Buffer.byteLength(text),
      "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", Vary: "Origin",
      ...(origin ? { "Access-Control-Allow-Origin": origin } : {})
    });
    response.end(text);
  }
  function originAllowed(origin) {
    if (!origin) return true; // Native clients still need admission/session credentials.
    if (origins.has(origin)) return true;
    if (!development) return false;
    try {
      const url = new URL(origin);
      return url.origin === origin && url.protocol === "http:"
        && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)
        && Number(url.port) === server.address()?.port;
    } catch { return false; }
  }
  function clientIp(request) {
    const remote = normalizeIp(request.socket.remoteAddress);
    if (ipHeader) {
      // The platform edge overwrites this header; absent means an internal platform probe.
      const value = request.headers[ipHeader];
      if (value === undefined) return remote;
      const match = typeof value === "string" && /^\[?([0-9a-f.:]+?)\]?(?::\d{1,5})?$/i.exec(value.trim());
      const candidate = match && (net.isIP(value.trim()) ? value.trim() : match[1]);
      if (!candidate || !net.isIP(candidate)) refuse("invalid_request", "Invalid client address information.");
      return normalizeIp(candidate);
    }
    if (!proxies.has(remote)) return remote;
    const forwarded = request.headers["x-forwarded-for"];
    if (!forwarded) return remote;
    const chain = forwarded.split(",").map((ip) => normalizeIp(ip.trim()));
    if (chain.length > 10 || chain.some((ip) => !net.isIP(ip))) refuse("invalid_request", "Invalid proxy forwarding information.");
    chain.push(remote);
    let index = chain.length - 1;
    while (index > 0 && proxies.has(chain[index])) index -= 1;
    return chain[index];
  }
  function allowIp(ip) {
    if (blocklist.ips.has(ip)) refuse("blocked", "This IP address is blocked.");
  }
  function allowGame(id) {
    if (blocklist.games.has(id)) refuse("blocked", "This game is temporarily blocked.");
  }
  function ipRate(ip) {
    let rate = ipRates.get(ip);
    if (!rate || rate.expiresAt <= now()) {
      if (!rate && ipRates.size >= limits.maxTrackedIps) refuse("capacity", "The connection limiter is at capacity.");
      rate = { count: 0, messages: 0, rejections: 0, expiresAt: now() + 60000 };
      ipRates.set(ip, rate);
    }
    return rate;
  }
  function chargeIp(request, ip = clientIp(request)) {
    allowIp(ip);
    const rate = ipRate(ip);
    if (++rate.count > limits.handshakesPerMinute) refuse("rate_limited", "Too many connection attempts. Try again later.");
    charge(globalHandshakes, limits.globalHandshakesPerMinute, "Too many global connection attempts. Try again later.");
  }
  const ipCount = (values, ip, field = "ip") => [...values.values()].filter((value) => value[field] === ip).length;
  function publicRoom(room) {
    return { gameId: room.gameId, code: room.code,
      peers: [...room.peers.values()].map((peer) => ({ id: peer.id, connected: peer.connected })),
      idleExpiresAt: room.lastActivity + limits.roomIdleMs,
      emptyExpiresAt: room.emptySince === null ? null : room.emptySince + limits.emptyGraceMs };
  }
  function broadcast(room) { if (!room.closing) io.to(room.name).emit("room", publicRoom(room)); }
  function updateEmpty(room) {
    if ([...room.peers.values()].some((peer) => peer.connected)) room.emptySince = null;
    else if (room.emptySince === null) room.emptySince = now();
  }
  function removePeer(peer, reason) {
    const room = rooms.get(peer.roomKey);
    if (!room || room.peers.get(peer.id) !== peer) return;
    const socket = io.sockets.sockets.get(peer.socketId);
    room.peers.delete(peer.id);
    peers.delete(peer.id);
    tokens.delete(peer.tokenHash);
    gameCounts.get(room.gameId).peers -= 1;
    if (socket) {
      socket.data.peer = null;
      socket.leave(room.name);
      socket.emit("session-ended", { reason });
      socket.disconnect(true);
    }
    updateEmpty(room);
    if (!closing) broadcast(room);
  }
  function reloadBlocklist() {
    try {
      const next = readBlocklist(blocklistPath, keys);
      if (next.source === blocklist.source && !blocklistStatus.error) return;
      blocklist = next;
      blocklistStatus.loadedAt = now();
      blocklistStatus.error = null;
      logger.info("Signaling blocklist loaded", { blockedIps: next.ips.size, blockedGames: next.games.size });
      for (const room of [...rooms.values()]) {
        if (next.games.has(room.gameId)) {
          totals.revokedSessions += room.peers.size;
          removeRoom(room, "Access revoked: this game is blocked.");
        } else for (const peer of [...room.peers.values()]) {
          if (next.ips.has(peer.ip)) {
            totals.revokedSessions += 1;
            removePeer(peer, "Access revoked: this IP address is blocked.");
          }
        }
      }
      for (const { connection, ip } of transports.values()) if (next.ips.has(ip)) connection.close(true);
    } catch (error) {
      totals.blocklistReloadFailures += 1;
      // Keep the last valid policy; report a changed failure once and expose it in every metrics snapshot.
      if (blocklistStatus.error !== error.message) {
        logger.error("Could not reload signaling blocklist", { code: "blocklist_reload_failed", error: error.message });
      }
      blocklistStatus.error = error.message;
    }
  }
  function removeRoom(room, reason) {
    room.closing = true;
    for (const peer of [...room.peers.values()]) removePeer(peer, reason);
    rooms.delete(room.name);
    gameCounts.get(room.gameId).rooms -= 1;
  }
  function sweep() {
    const time = now();
    for (const room of rooms.values()) {
      if (time - room.lastActivity >= limits.roomIdleMs
        || (room.emptySince !== null && time - room.emptySince >= limits.emptyGraceMs)) {
        removeRoom(room, "Room expired from inactivity.");
        continue;
      }
      for (const peer of [...room.peers.values()]) {
        if (time - peer.lastSeen >= limits.sessionTimeoutMs) removePeer(peer, "Session expired. Join the room again.");
      }
    }
    for (const [id, expiresAt] of usedTickets) if (expiresAt <= time) usedTickets.delete(id);
    for (const [ip, rate] of ipRates) if (rate.expiresAt <= time) ipRates.delete(ip);
    for (const [ip, rate] of joinRates) if (rate.expiresAt <= time && rate.blockedUntil <= time) joinRates.delete(ip);
  }
  function admissionRate(ip) {
    let rate = joinRates.get(ip);
    if (!rate) {
      if (joinRates.size >= limits.maxTrackedIps) refuse("capacity", "The admission limiter is at capacity.");
      rate = { count: 0, failures: 0, expiresAt: now() + 60000, blockedUntil: 0 };
      joinRates.set(ip, rate);
    }
    if (rate.blockedUntil > now()) refuse("rate_limited", "Too many failed joins. Try again later.");
    if (rate.expiresAt <= now()) Object.assign(rate, { count: 0, failures: 0, expiresAt: now() + 60000 });
    if (++rate.count > limits.admissionsPerIpPerMinute) refuse("rate_limited", "Too many room admission attempts. Try again later.");
    return rate;
  }
  function failedJoin(rate) {
    recordFailedJoin(rate);
    refuse("unauthorized", "The room code or password is incorrect, or the room has expired.");
  }
  function recordFailedJoin(rate) {
    if (++rate.failures >= limits.failedJoinsBeforeBlock) rate.blockedUntil = now() + limits.joinBlockMs;
  }
  async function passwordHash(password, salt) {
    if (passwordJobs >= limits.maxPasswordJobs) refuse("capacity", "Room admission is busy. Try again shortly.");
    passwordJobs += 1;
    try {
      return await new Promise((resolve, reject) => crypto.scrypt(password, salt, 32, (error, hash) => error ? reject(error) : resolve(hash)));
    } finally { passwordJobs -= 1; }
  }
  async function authorizePassword(socket) {
    const ip = clientIp(socket.request);
    socket.data.ip = ip;
    allowIp(ip);
    const auth = socket.handshake.auth;
    if (!object(auth) || !keys.has(auth.gameId) || !["create", "join"].includes(auth.action)) return;
    sweep();
    const rate = admissionRate(ip);
    const password = auth.password === undefined ? "" : auth.password;
    if (typeof password !== "string" || password.length > 128
      || (auth.action === "create" && password.length > 0 && password.length < 8)) {
      refuse("invalid_request", "Room passwords must contain 8-128 characters when enabled.");
    }
    // Validate tickets before spending password-derivation CPU; reserve consumes them atomically later.
    try {
      verifyAdmissionTicket({ ticket: auth.ticket, key: keys.get(auth.gameId), gameId: auth.gameId,
        action: auth.action, roomCode: auth.roomCode, now: now() });
    } catch { refuse("unauthorized", "Invalid or expired admission ticket."); }
    if (auth.action === "create") {
      if (password) {
        const salt = crypto.randomBytes(16);
        socket.data.roomPassword = { salt, hash: await passwordHash(password, salt) };
      }
    } else {
      const room = rooms.get(`room:${auth.gameId}:${auth.roomCode}`);
      if (!room) {
        recordFailedJoin(rate);
        return;
      }
      if (room.password) {
        const hash = await passwordHash(password, room.password.salt);
        if (!crypto.timingSafeEqual(hash, room.password.hash)) failedJoin(rate);
      }
      socket.data.passwordRoom = room;
    }
  }
  function useTicket(auth) {
    let ticket;
    try {
      ticket = verifyAdmissionTicket({ ticket: auth.ticket, key: keys.get(auth.gameId),
        gameId: auth.gameId, action: auth.action, roomCode: auth.roomCode, now: now() });
    } catch { refuse("unauthorized", "Invalid or expired admission ticket."); }
    const ticketId = `${auth.gameId}:${ticket.id}`;
    if (usedTickets.has(ticketId)) refuse("ticket_used", "This admission ticket was already used.");
    if (usedTickets.size >= limits.maxUsedTickets) refuse("capacity", "The admission-ticket cache is at capacity.");
    // Admission is synchronous: concurrent uses of one ticket cannot reserve two seats.
    usedTickets.set(ticketId, ticket.expiresAt);
  }
  function capacity(gameId, room, ip) {
    if (peers.size >= limits.maxPeers || gameCounts.get(gameId).peers >= limits.maxPeersPerGame
      || (room && room.peers.size >= limits.maxPeersPerRoom)) refuse("capacity", "This game is at its session capacity.");
    if (ipCount(peers, ip) >= limits.maxPeersPerIp) refuse("capacity", "This IP address is at its session capacity.");
  }
  function newCode(gameId) {
    const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
    let code;
    do {
      code = Array.from(crypto.randomBytes(8), (byte) => alphabet[byte % alphabet.length]).join("");
    } while (rooms.has(`room:${gameId}:${code}`));
    return code;
  }
  function reserve(socket) {
    sweep();
    const ip = clientIp(socket.request);
    socket.data.ip = ip;
    allowIp(ip);
    const auth = socket.handshake.auth;
    if (!object(auth) || !keys.has(auth.gameId) || !["create", "join", "resume"].includes(auth.action)) {
      refuse("unauthorized", "Invalid game or admission action.");
    }
    allowGame(auth.gameId);
    if (auth.action === "create" && auth.roomCode !== undefined) refuse("invalid_request", "Creation does not accept an existing room code.");
    if (auth.action !== "create" && (typeof auth.roomCode !== "string" || !roomPattern.test(auth.roomCode))) {
      refuse("invalid_request", "Use an eight-character room code.");
    }
    let room = auth.action === "create" ? null : rooms.get(`room:${auth.gameId}:${auth.roomCode}`);
    if (auth.action !== "create" && !room) refuse("room_missing", "That game's room does not exist or has expired.");
    if (auth.action === "resume") {
      if (typeof auth.resumeToken !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(auth.resumeToken)) {
        refuse("unauthorized", "Invalid session credential.");
      }
      const peer = tokens.get(digest(auth.resumeToken));
      if (!peer || peer.roomKey !== room.name || now() - peer.lastSeen >= limits.sessionTimeoutMs) {
        refuse("unauthorized", "The session expired or belongs to another room.");
      }
      if (peer.ip !== ip && ipCount(peers, ip) >= limits.maxPeersPerIp) {
        refuse("capacity", "This IP address is at its session capacity.");
      }
      const previous = io.sockets.sockets.get(peer.socketId);
      peer.ip = ip;
      peer.socketId = socket.id;
      peer.connected = false;
      peer.lastSeen = now();
      socket.data.peer = peer;
      socket.data.resumeToken = auth.resumeToken;
      previous?.disconnect(true);
      totals.resumes += 1;
      return;
    }
    if (auth.action === "join" && socket.data.passwordRoom !== room) {
      refuse("unauthorized", "The room changed while joining. Try again.");
    }
    capacity(auth.gameId, room, ip);
    if (!room && (rooms.size >= limits.maxRooms || gameCounts.get(auth.gameId).rooms >= limits.maxRoomsPerGame)) {
      refuse("capacity", "This game is at its room capacity.");
    }
    if (!room && ipCount(rooms, ip, "creatorIp") >= limits.maxRoomsPerIp) {
      refuse("capacity", "This IP address is at its room-creation capacity.");
    }
    useTicket(auth);
    if (!room) {
      const code = newCode(auth.gameId);
      const name = `room:${auth.gameId}:${code}`;
      room = { gameId: auth.gameId, code, name, creatorIp: ip,
        lastActivity: now(), emptySince: now(), peers: new Map(), password: socket.data.roomPassword };
      rooms.set(name, room);
      gameCounts.get(auth.gameId).rooms += 1;
    }
    const resumeToken = crypto.randomBytes(32).toString("base64url");
    const peer = { id: crypto.randomUUID(), roomKey: room.name, ip, tokenHash: digest(resumeToken),
      socketId: socket.id, connected: false, lastSeen: now(),
      rate: { count: 0, expiresAt: now() + 60000 }, pendingSignals: 0 };
    peers.set(peer.id, peer);
    tokens.set(peer.tokenHash, peer);
    room.peers.set(peer.id, peer);
    gameCounts.get(room.gameId).peers += 1;
    room.lastActivity = now();
    socket.data.peer = peer;
    socket.data.resumeToken = resumeToken;
    totals.admissions += 1;
  }

  const server = http.createServer(async (request, response) => {
    const origin = request.headers.origin;
    let ip = normalizeIp(request.socket.remoteAddress);
    try {
      ip = clientIp(request);
      if (!originAllowed(origin) || (development && !loopback(request.socket.remoteAddress))) {
        refuse("origin_denied", "Origin not allowed.");
      }
      const url = new URL(request.url, "http://signaling.invalid");
      const ticketPath = (development && url.pathname === "/dev/ticket")
        || ((development || publicTickets) && url.pathname === "/ticket");
      if (request.method === "GET" && url.pathname === "/healthz") {
        json(response, 200, { status: "ok" }, origin);
      } else if (ticketPath && request.method === "OPTIONS") {
        response.writeHead(204, {
          "Access-Control-Allow-Origin": origin || "", "Access-Control-Allow-Methods": "POST",
          "Access-Control-Allow-Headers": "Content-Type", "Access-Control-Max-Age": "600",
          Vary: "Origin", "Cache-Control": "no-store"
        });
        response.end();
      } else if (ticketPath && request.method === "POST") {
        // The anonymous issuer shares the handshake budget and blocklist with Socket.IO admission.
        if (!development && !origin) refuse("origin_denied", "Origin required.");
        chargeIp(request, ip);
        if (joinRates.get(ip)?.blockedUntil > now()) refuse("rate_limited", "Too many failed joins. Try again later.");
        const body = await readJson(request);
        if (!keys.has(body.gameId)) refuse("unauthorized", "Unknown game.");
        allowGame(body.gameId);
        if (body.action === "join" && typeof body.roomCode === "string" && roomPattern.test(body.roomCode)
          && !rooms.has(`room:${body.gameId}:${body.roomCode}`)) {
          recordFailedJoin(admissionRate(ip));
          refuse("room_missing", "That room does not exist or has expired. Check the code with the host.");
        }
        let ticket;
        try { ticket = createAdmissionTicket({ key: keys.get(body.gameId), gameId: body.gameId,
          action: body.action, roomCode: body.roomCode, now: now() }); }
        catch { refuse("invalid_request", "Invalid ticket request."); }
        json(response, 200, { ticket }, origin);
      } else if (development && request.method === "GET" && ["/", "/demo", "/peer-ice.js"].includes(url.pathname)) {
        const file = url.pathname === "/peer-ice.js" ? "peer-ice.js" : "signaling-demo.html";
        const content = await fs.promises.readFile(path.join(__dirname, file));
        response.writeHead(200, { "Content-Type": file.endsWith(".html") ? "text/html; charset=utf-8" : "text/javascript; charset=utf-8",
          "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", "Content-Length": content.length });
        response.end(content);
      } else json(response, 404, { error: "Endpoint not found." }, origin);
    } catch (error) {
      const body = failure(error, { ip });
      if (!response.headersSent) json(response, ["origin_denied", "blocked"].includes(error.code) ? 403
        : error.code === "rate_limited" ? 429 : error.code === "payload_too_large" ? 413
          : error instanceof RequestError ? 400 : 500, body, originAllowed(origin) ? origin : undefined);
      else response.destroy();
    }
  });
  server.requestTimeout = 15000;
  server.headersTimeout = 10000;
  server.keepAliveTimeout = 5000;
  const io = new Server(server, {
    // Relay-mode game pages load the matching browser client from this service.
    serveClient: true, maxHttpBufferSize: 64 * 1024,
    perMessageDeflate: false, httpCompression: false, connectTimeout: 5000,
    pingInterval: limits.heartbeatMs, pingTimeout: 20000,
    cors: { origin: (origin, callback) => callback(null, originAllowed(origin) ? origin || true : false) },
    allowRequest(request, callback) {
      let ip = normalizeIp(request.socket.remoteAddress);
      try {
        ip = clientIp(request);
        if (closing || !originAllowed(request.headers.origin)
          || (development && !loopback(request.socket.remoteAddress))) refuse("origin_denied", "Connection origin not allowed.");
        allowIp(ip);
        if (io.engine.clientsCount >= limits.maxConnections) refuse("capacity", "The server is at its transport capacity.");
        if (ipCount(transports, ip) >= limits.maxConnectionsPerIp) refuse("capacity", "This IP address is at its transport capacity.");
        chargeIp(request, ip);
        callback(null, true);
      } catch (error) { logFailure(error, { ip }); callback("Connection refused.", false); }
    }
  });
  io.engine.use((request, response, next) => {
    let ip = normalizeIp(request.socket.remoteAddress);
    try {
      ip = clientIp(request);
      if (!originAllowed(request.headers.origin)) refuse("origin_denied", "Origin not allowed.");
      allowIp(ip);
      next();
    } catch (error) {
      logFailure(error, { ip });
      next(new Error("Connection refused."));
    }
  });
  io.engine.on("connection", (connection) => {
    transports.set(connection.id, { connection, ip: clientIp(connection.request) });
    connection.once("close", () => transports.delete(connection.id));
  });
  function socketContext(socket) {
    const gameId = socket.handshake.auth?.gameId;
    return { ip: socket.data.ip || normalizeIp(socket.request.socket.remoteAddress),
      ...(keys.has(gameId) ? { gameId } : {}) };
  }
  io.use(async (socket, next) => {
    try {
      await authorizePassword(socket);
      if (socket.conn.readyState !== "open") refuse("invalid_request", "Connection closed during room admission.");
      reserve(socket);
      next();
    }
    catch (cause) {
      const body = failure(cause, socketContext(socket));
      const error = new Error(body.error);
      error.data = { code: body.code };
      next(error);
    } finally { if (object(socket.handshake.auth)) delete socket.handshake.auth.password; }
  });

  function session(socket) {
    const peer = socket.data.peer;
    if (!peer || peers.get(peer.id) !== peer || peer.socketId !== socket.id
      || now() - peer.lastSeen >= limits.sessionTimeoutMs) refuse("session_expired", "Your session expired. Join again.");
    const room = rooms.get(peer.roomKey);
    if (!room || now() - room.lastActivity >= limits.roomIdleMs) {
      refuse("room_expired", "Your room expired from inactivity. Create a new room.");
    }
    allowIp(peer.ip);
    allowGame(room.gameId);
    charge(peer.rate, limits.messagesPerMinute, "Too many session messages.");
    const rate = ipRate(peer.ip);
    if (++rate.messages > limits.messagesPerIpPerMinute) refuse("rate_limited", "Too many IP messages.");
    charge(gameMessages.get(room.gameId), limits.messagesPerGamePerMinute, "Too many game messages.");
    charge(globalMessages, limits.globalMessagesPerMinute, "Too many global messages.");
    return peer;
  }
  function action(socket, name, handler) {
    socket.on(name, async (payload, acknowledgement) => {
      try {
        const peer = session(socket);
        if (typeof acknowledgement !== "function") refuse("invalid_request", "An acknowledgement callback is required.");
        if (!object(payload)) refuse("invalid_request", "Use an object payload.");
        const result = await handler(peer, payload);
        peer.lastSeen = now();
        acknowledgement({ ok: true, ...result });
      } catch (cause) {
        const body = failure(cause, socketContext(socket));
        if (typeof acknowledgement === "function") acknowledgement(body);
        else socket.emit("request-error", body);
      }
    });
  }
  function turnSettings(peer) {
    if (!turnUrls) return {};
    const expires = Math.floor(now() / 1000) + turnTtlSeconds;
    const username = `${expires}:${peer.id}`;
    // coturn's shared-secret TURN REST authentication format.
    const credential = crypto.createHmac("sha1", turnSecret).update(username).digest("base64");
    return { turnServer: { urls: turnUrls, username, credential } };
  }
  io.on("connection", (socket) => {
    const peer = socket.data.peer;
    const room = rooms.get(peer.roomKey);
    peer.connected = true;
    peer.lastSeen = now();
    socket.join(room.name);
    updateEmpty(room);
    socket.emit("welcome", { ...publicRoom(room), peerId: peer.id, resumeToken: socket.data.resumeToken,
      passwordProtected: Boolean(room.password),
      heartbeatMs: limits.heartbeatMs, sessionTimeoutMs: limits.sessionTimeoutMs, ...turnSettings(peer) });
    delete socket.data.resumeToken;
    broadcast(room);
    action(socket, "heartbeat", () => ({ leaseExpiresAt: now() + limits.sessionTimeoutMs, ...turnSettings(peer) }));
    action(socket, "activity", () => {
      room.lastActivity = now();
      broadcast(room);
      return { idleExpiresAt: room.lastActivity + limits.roomIdleMs };
    });
    action(socket, "signal", async (sender, payload) => {
      if (typeof payload.to !== "string" || typeof payload.negotiationId !== "string"
        || !/^[A-Za-z0-9_-]{1,80}$/.test(payload.negotiationId)
        || !object(payload.description) || !["offer", "answer"].includes(payload.description.type)
        || typeof payload.description.sdp !== "string" || !payload.description.sdp.startsWith("v=0")
        || Buffer.byteLength(payload.description.sdp) > 50000
        || !/^m=application /m.test(payload.description.sdp)) refuse("invalid_request", "Invalid data-channel SDP description.");
      const recipient = room.peers.get(payload.to);
      if (!recipient || recipient.id === sender.id || !recipient.connected
        || now() - recipient.lastSeen >= limits.sessionTimeoutMs) refuse("peer_missing", "That peer is not connected in this room.");
      if (pendingSignals >= limits.maxPendingSignals || recipient.pendingSignals >= limits.maxPendingSignalsPerPeer) {
        refuse("capacity", "Too many signaling deliveries are awaiting acknowledgement.");
      }
      const target = io.sockets.sockets.get(recipient.socketId);
      if (!target) refuse("peer_missing", "That peer disconnected.");
      pendingSignals += 1;
      recipient.pendingSignals += 1;
      room.lastActivity = now();
      sender.lastSeen = now();
      broadcast(room);
      try {
        // A transport send is not success: require the receiving client to acknowledge delivery.
        await new Promise((resolve, reject) => target.timeout(limits.signalAckMs).emit("signal", {
          from: sender.id, negotiationId: payload.negotiationId,
          description: { type: payload.description.type, sdp: payload.description.sdp }
        }, (error, answer) => {
          if (error || answer?.ok !== true) reject(new RequestError("delivery_failed", "The peer did not acknowledge the signal. Retry negotiation."));
          else resolve();
        }));
        totals.signalsDelivered += 1;
      } finally {
        pendingSignals -= 1;
        recipient.pendingSignals -= 1;
      }
      return {};
    });
    action(socket, "leave", () => {
      // Send the acknowledgement before closing; the client should disconnect after receiving it.
      socket.data.peer = null;
      socket.leave(room.name);
      peer.socketId = null;
      removePeer(peer, "Left the room.");
      setTimeout(() => socket.disconnect(true), 250).unref();
      return {};
    });
    socket.on("disconnect", () => {
      if (peer.socketId !== socket.id || peers.get(peer.id) !== peer) return;
      peer.connected = false;
      updateEmpty(room);
      broadcast(room);
    });
    socket.onAny((event, ...args) => {
      if (["heartbeat", "activity", "signal", "leave"].includes(event)) return;
      let body;
      try { session(socket); refuse("invalid_request", "Unknown signaling event."); }
      catch (error) { body = failure(error, socketContext(socket)); }
      const acknowledgement = args[args.length - 1];
      if (typeof acknowledgement === "function") acknowledgement(body);
      else socket.emit("request-error", body);
    });
  });
  function getMetrics() {
    const byIp = new Map();
    function row(ip) {
      if (!byIp.has(ip)) byIp.set(ip, { ip, rooms: 0, sessions: 0, transports: 0,
        handshakes: 0, messages: 0, rejections: 0 });
      return byIp.get(ip);
    }
    for (const [ip, rate] of ipRates) {
      if (rate.expiresAt > now()) Object.assign(row(ip), {
        handshakes: rate.count, messages: rate.messages, rejections: rate.rejections
      });
    }
    for (const room of rooms.values()) row(room.creatorIp).rooms += 1;
    for (const peer of peers.values()) row(peer.ip).sessions += 1;
    for (const transport of transports.values()) row(transport.ip).transports += 1;
    const score = (value) => value.rejections + value.messages + value.handshakes + value.sessions + value.transports + value.rooms;
    return { sampledAt: now(), rooms: rooms.size, sessions: peers.size,
      connectedSessions: [...peers.values()].filter((peer) => peer.connected).length,
      transports: transports.size, pendingSignals, usedTickets: usedTickets.size,
      handshakes: globalHandshakes.expiresAt > now() ? globalHandshakes.count : 0,
      messages: globalMessages.expiresAt > now() ? globalMessages.count : 0,
      totals: { ...totals, rejections: { ...rejections } },
      games: Object.fromEntries([...gameCounts].map(([id, counts]) => [id, {
        ...counts, blocked: blocklist.games.has(id),
        messages: gameMessages.get(id).expiresAt > now() ? gameMessages.get(id).count : 0
      }])),
      observedIps: byIp.size, topIps: [...byIp.values()].sort((a, b) => score(b) - score(a)).slice(0, 20),
      blocklist: { ...blocklistStatus } };
  }
  const maintenance = setInterval(sweep, limits.sweepMs);
  const monitoring = setInterval(() => logger.info("Signaling usage", JSON.stringify(getMetrics())), limits.monitorMs);
  const blocklistReload = blocklistPath ? setInterval(reloadBlocklist, limits.blocklistReloadMs) : null;
  maintenance.unref();
  monitoring.unref();
  blocklistReload?.unref();
  if (blocklistPath) logger.info("Signaling blocklist loaded", {
    blockedIps: blocklist.ips.size, blockedGames: blocklist.games.size
  });
  function stopTimers() {
    clearInterval(maintenance);
    clearInterval(monitoring);
    clearInterval(blocklistReload);
  }
  server.on("close", stopTimers);
  return {
    server, getMetrics,
    close: () => new Promise((resolve) => {
      closing = true;
      stopTimers();
      io.close(() => { server.closeAllConnections(); resolve(); });
      server.closeIdleConnections();
    })
  };
}

function environmentConfig(env = process.env, development = false) {
  const integer = (name, fallback) => {
    if (env[name] === undefined) return fallback;
    if (!/^\d+$/.test(env[name]) || !Number.isSafeInteger(Number(env[name]))) throw new Error(`${name} must be an integer.`);
    return Number(env[name]);
  };
  let admissionKeys;
  if (development) {
    if (env.SIGNAL_ADMISSION_KEYS) throw new Error("Do not use production admission keys with --dev; unset SIGNAL_ADMISSION_KEYS.");
    const games = (env.SIGNAL_GAMES || "example-a,example-b").split(",").map((id) => id.trim());
    admissionKeys = Object.fromEntries(games.map((gameId) => [gameId, crypto.randomBytes(32).toString("base64url")]));
  } else {
    try { admissionKeys = JSON.parse(env.SIGNAL_ADMISSION_KEYS); }
    catch { throw new Error("SIGNAL_ADMISSION_KEYS must be a JSON object mapping game IDs to secret keys."); }
  }
  const host = env.HOST || "127.0.0.1";
  if (development && !["127.0.0.1", "::1", "localhost"].includes(host)) throw new Error("--dev must bind to loopback.");
  const port = integer("PORT", 8766);
  if (port > 65535) throw new Error("PORT must be between 0 and 65535.");
  const limits = {};
  for (const [key, name] of Object.entries({
    roomIdleMs: "SIGNAL_ROOM_IDLE_MS", sessionTimeoutMs: "SIGNAL_SESSION_TIMEOUT_MS",
    heartbeatMs: "SIGNAL_HEARTBEAT_MS", emptyGraceMs: "SIGNAL_EMPTY_GRACE_MS",
    maxRooms: "SIGNAL_MAX_ROOMS", maxRoomsPerGame: "SIGNAL_MAX_ROOMS_PER_GAME",
    maxPeers: "SIGNAL_MAX_PEERS", maxPeersPerGame: "SIGNAL_MAX_PEERS_PER_GAME",
    handshakesPerMinute: "SIGNAL_HANDSHAKES_PER_MINUTE", messagesPerMinute: "SIGNAL_MESSAGES_PER_MINUTE",
    maxRoomsPerIp: "SIGNAL_MAX_ROOMS_PER_IP", maxPeersPerIp: "SIGNAL_MAX_PEERS_PER_IP",
    maxConnections: "SIGNAL_MAX_CONNECTIONS", maxConnectionsPerIp: "SIGNAL_MAX_CONNECTIONS_PER_IP",
    globalHandshakesPerMinute: "SIGNAL_GLOBAL_HANDSHAKES_PER_MINUTE",
    messagesPerIpPerMinute: "SIGNAL_MESSAGES_PER_IP_PER_MINUTE",
    messagesPerGamePerMinute: "SIGNAL_MESSAGES_PER_GAME_PER_MINUTE",
    globalMessagesPerMinute: "SIGNAL_GLOBAL_MESSAGES_PER_MINUTE",
    monitorMs: "SIGNAL_MONITOR_MS", blocklistReloadMs: "SIGNAL_BLOCKLIST_RELOAD_MS",
    rejectionLogsPerMinute: "SIGNAL_REJECTION_LOGS_PER_MINUTE",
    admissionsPerIpPerMinute: "SIGNAL_ADMISSIONS_PER_IP_PER_MINUTE",
    failedJoinsBeforeBlock: "SIGNAL_FAILED_JOINS_BEFORE_BLOCK", joinBlockMs: "SIGNAL_JOIN_BLOCK_MS",
    maxPasswordJobs: "SIGNAL_MAX_PASSWORD_JOBS"
  })) if (env[name] !== undefined) limits[key] = integer(name);
  if (![undefined, "true", "false"].includes(env.SIGNAL_PUBLIC_TICKETS)) throw new Error("SIGNAL_PUBLIC_TICKETS must be true or false.");
  return { admissionKeys, development, host, port, limits, blocklistFile: env.SIGNAL_BLOCKLIST_FILE,
    turnUrls: env.SIGNAL_TURN_URLS?.split(",").map((url) => url.trim()), turnSecret: env.SIGNAL_TURN_SECRET,
    publicTickets: env.SIGNAL_PUBLIC_TICKETS === "true", clientIpHeader: env.SIGNAL_CLIENT_IP_HEADER || undefined,
    allowedOrigins: (env.SIGNAL_ALLOWED_ORIGINS || (development ? "http://localhost:8000,http://127.0.0.1:8000" : ""))
      .split(",").filter(Boolean).map((origin) => origin.trim()),
    trustedProxyIps: (env.SIGNAL_TRUSTED_PROXY_IPS || "").split(",").filter(Boolean).map((ip) => ip.trim()) };
}

if (require.main === module) {
  try {
    if (process.argv.slice(2).some((arg) => arg !== "--dev")) throw new Error("Usage: node signaling-server.js [--dev]");
    const config = environmentConfig(process.env, process.argv.includes("--dev"));
    const app = createSignalingServer(config);
    app.server.on("error", (error) => {
      console.error("Could not start signaling server:", error.message);
      process.exitCode = 1;
    });
    app.server.listen(config.port, config.host, () => {
      console.log(`Signaling server listening on ${config.host}:${app.server.address().port}`);
      if (config.development) console.log("Development-only ticket issuer and standalone demo are enabled at /.");
      else console.log("Terminate HTTPS at a trusted reverse proxy before exposing this service.");
      if (config.publicTickets) console.log("Anonymous public ticket issuer is enabled at POST /ticket.");
    });
    const stop = () => { app.close().catch((error) => { console.error("Could not close signaling server:", error); process.exitCode = 1; }); };
    process.once("SIGTERM", stop);
    process.once("SIGINT", stop);
  } catch (error) {
    console.error("Invalid signaling configuration:", error.message);
    process.exitCode = 1;
  }
}

module.exports = { createSignalingServer, environmentConfig };
