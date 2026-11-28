// Copyright (C) 2026 Pelagic Games
"use strict";
const crypto = require("node:crypto");
const header = Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" })).toString("base64url");
const audience = "multiplayer-signaling";
const gamePattern = /^[a-z][a-z0-9-]{0,63}$/;
const roomPattern = /^[A-HJ-NP-Z2-9]{8}$/;
const validScope = (gameId, action, roomCode) => typeof gameId === "string" && gamePattern.test(gameId)
  && ["create", "join"].includes(action)
  && (action === "join" ? typeof roomCode === "string" && roomPattern.test(roomCode) : roomCode === undefined);

function validateKey(key) {
  if (typeof key !== "string" || Buffer.byteLength(key) < 32) {
    throw new Error("Each game needs an admission key of at least 32 bytes.");
  }
}

// Called by a trusted backend, never by browser code. Keys are game-specific.
function createAdmissionTicket({ key, gameId, action, roomCode, ttlSeconds = 120, now = Date.now() }) {
  validateKey(key);
  if (!validScope(gameId, action, roomCode) || !Number.isSafeInteger(now) || now < 0
    || !Number.isSafeInteger(ttlSeconds) || ttlSeconds < 1 || ttlSeconds > 300) {
    throw new Error("Invalid admission ticket scope or lifetime.");
  }
  const iat = Math.floor(now / 1000);
  const payload = Buffer.from(JSON.stringify({
    aud: audience, gameId, action, ...(roomCode ? { roomCode } : {}),
    iat, exp: iat + ttlSeconds, jti: crypto.randomBytes(24).toString("base64url")
  })).toString("base64url");
  const input = `${header}.${payload}`;
  return `${input}.${crypto.createHmac("sha256", key).update(input).digest("base64url")}`;
}

function verifyAdmissionTicket({ ticket, key, gameId, action, roomCode, now = Date.now() }) {
  validateKey(key);
  const invalid = () => { throw new Error("Invalid or expired admission ticket."); };
  if (!validScope(gameId, action, roomCode) || !Number.isSafeInteger(now) || now < 0
    || typeof ticket !== "string" || ticket.length > 2048) invalid();
  const parts = ticket.split(".");
  if (parts.length !== 3 || parts[0] !== header
    || !parts.slice(1).every((part) => /^[A-Za-z0-9_-]+$/.test(part))) invalid();
  const expected = crypto.createHmac("sha256", key).update(`${parts[0]}.${parts[1]}`).digest();
  const signature = Buffer.from(parts[2], "base64url");
  if (signature.length !== expected.length || parts[2] !== signature.toString("base64url")
    || !crypto.timingSafeEqual(signature, expected)) invalid();
  let claims;
  try { claims = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8")); }
  catch { invalid(); }
  const seconds = Math.floor(now / 1000);
  if (!claims || claims.aud !== audience || claims.gameId !== gameId || claims.action !== action
    || (action === "join" ? claims.roomCode !== roomCode : claims.roomCode !== undefined)
    || !Number.isSafeInteger(claims.iat) || !Number.isSafeInteger(claims.exp)
    || claims.iat > seconds + 5 || claims.exp <= seconds || claims.exp <= claims.iat
    || claims.exp - claims.iat > 300
    || typeof claims.jti !== "string" || !/^[A-Za-z0-9_-]{32}$/.test(claims.jti)) invalid();
  return { id: claims.jti, expiresAt: claims.exp * 1000 };
}

module.exports = { createAdmissionTicket, verifyAdmissionTicket, validateKey, gamePattern, roomPattern };
