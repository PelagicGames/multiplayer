// Copyright (C) 2026 Pelagic Games
(() => {
  "use strict";
  const timing = { settleMs: 1500, hostOnlyMs: 8000, limitMs: 20000 };
  const turnConnections = new WeakSet();

  function createConnection(turnServer) {
    const iceServers = [{ urls: "stun:stun.l.google.com:19302" }];
    if (turnServer) iceServers.push(turnServer);
    const connection = new RTCPeerConnection({ iceServers });
    if (turnServer) turnConnections.add(connection);
    return connection;
  }

  // Non-trickle codes cannot wait indefinitely for a stalled mobile STUN probe.
  function waitForIce(connection, limits = timing) {
    const hasCandidate = (types) => new RegExp(`^a=candidate:.* typ (${types})(?:\\s|$)`, "m")
      .test(connection.localDescription?.sdp || "");
    // Do not publish an SDP snapshot on the STUN timers while TURN is still gathering.
    const usingTurn = turnConnections.has(connection);
    if (connection.iceGatheringState === "complete") return Promise.resolve();
    return new Promise((resolve, reject) => {
      let settleTimer = null;
      const timers = [
        usingTurn ? null
          : setTimeout(() => { if (hasCandidate("host|srflx|prflx|relay")) finish(); }, limits.hostOnlyMs),
        setTimeout(() => {
          if (hasCandidate("host|srflx|prflx|relay")) finish();
          else finish(new Error("No connection candidates were found. Check your network and try again."));
        }, limits.limitMs)
      ];
      function finish(error) {
        timers.forEach(clearTimeout);
        clearTimeout(settleTimer);
        connection.removeEventListener("icegatheringstatechange", check);
        connection.removeEventListener("icecandidate", check);
        if (error) reject(error);
        else resolve();
      }
      function check(event) {
        if (connection.iceGatheringState === "complete" || event?.candidate === null) {
          finish();
        } else if (!settleTimer && hasCandidate(usingTurn ? "relay" : "srflx|relay")) {
          settleTimer = setTimeout(() => finish(), limits.settleMs);
        }
      }
      connection.addEventListener("icegatheringstatechange", check);
      connection.addEventListener("icecandidate", check);
      check();
    });
  }

  // Host transfer allows two gathering windows plus time for connectivity checks.
  const turnTransferTimeoutMs = 2 * timing.limitMs + 10000;
  window.PeerIce = { createConnection, waitForIce, turnTransferTimeoutMs };
})();
