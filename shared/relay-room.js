// Copyright (C) 2026 Pelagic Games
(() => {
  "use strict";
  const loopbackHosts = ["localhost", "127.0.0.1", "[::1]"];
  const roomPattern = /^[A-HJ-NP-Z2-9]{8}$/;
  const offerRetryMs = 15000;
  const offerTimeoutMs = 30000;
  const turnOfferTimeoutMs = 45000;
  const activityMs = 2 * 60 * 1000;
  let clientScript = null;

  // Relay mode is opt-in per page (?relay). Loopback pages may name a local service for testing.
  function relayUrl(search = location.search) {
    const params = new URLSearchParams(search);
    if (!params.has("relay")) return null;
    const override = params.get("relay");
    if (override && loopbackHosts.includes(location.hostname)) return override.replace(/\/+$/, "");
    return (window.RelayConfig?.url || "").replace(/\/+$/, "");
  }

  function loadClient(url) {
    if (window.io) return Promise.resolve();
    clientScript ||= new Promise((resolve, reject) => {
      const script = document.createElement("script");
      script.src = `${url}/socket.io/socket.io.min.js`;
      script.onload = () => window.io ? resolve() : reject(new Error("The relay client did not load."));
      script.onerror = () => {
        clientScript = null;
        reject(new Error("The relay server could not be reached. Try again shortly."));
      };
      document.head.append(script);
    });
    return clientScript;
  }

  // Introduces PeerRoom members through signaling. Gameplay uses WebRTC data channels.
  class RelayRoom {
    constructor({ url, room, onChange = () => {}, onError = () => {} }) {
      if (!url) throw new Error("No relay server is configured for this site.");
      Object.assign(this, { url, room, onChange, onError });
      this.socket = null;
      this.session = null;
      this.members = [];
      this.offers = new Map();
      this.answering = null;
      this.state = "idle";
      this.code = "";
      this.seated = false;
      this.lastActivity = 0;
      this.heartbeat = null;
      this.monitor = null;
      const { onStatus, onMessage } = room;
      if (onStatus) room.onStatus = () => { onStatus(); this.sync(); };
      if (onMessage) room.onMessage = (id, body) => { this.activity(); return onMessage(id, body); };
    }

    static fromPage(options) {
      const url = relayUrl();
      return url === null ? null : new RelayRoom({ ...options, url });
    }

    static validCode(code) { return roomPattern.test(code); }

    get connected() { return this.state === "connected"; }

    changed(state) {
      if (state) this.state = state;
      this.onChange();
    }

    fail(error) {
      console.error("Relay room:", error);
      this.onError(error instanceof Error ? error : new Error(String(error)));
    }

    async ticket(action, roomCode, signal) {
      let response;
      try {
        response = await fetch(`${this.url}/ticket`, { method: "POST", signal, headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ gameId: this.room.gameId, action, ...(roomCode ? { roomCode } : {}) }) });
      } catch { throw new Error("The relay server could not be reached. Try again shortly."); }
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(result.error || "The relay server refused the request.");
      return result.ticket;
    }

    // Hosts call room.host() first; reopening keeps the current PeerRoom and its players.
    async create(password = "") {
      if (this.room.role !== "host") throw new Error("Create the lobby before opening a relay room.");
      await this.connect({ action: "create", password });
    }

    async join(code, name, password = "") {
      if (!String(name || "").trim()) throw new Error("Enter your name.");
      this.name = name;
      const roomCode = String(code || "").trim().toUpperCase().replace(/[^A-Z0-9]/g, "");
      if (!roomPattern.test(roomCode)) throw new Error("Enter the eight-character room code from the host.");
      await this.connect({ action: "join", roomCode, password });
    }

    async connect({ action, roomCode, password }) {
      this.disconnect();
      const attempt = this.attempt = new AbortController();
      const { signal } = attempt;
      this.changed("connecting");
      try {
        await loadClient(this.url);
        signal.throwIfAborted();
        const ticket = await this.ticket(action, roomCode, signal);
        signal.throwIfAborted();
        await new Promise((resolve, reject) => {
          const socket = window.io(this.url, { autoConnect: false,
            auth: { gameId: this.room.gameId, action, ...(roomCode ? { roomCode } : {}), ticket, password } });
          this.socket = socket;
          this.listen(socket);
          const abort = () => { clearTimeout(timer); reject(signal.reason); };
          const finish = (error) => {
            clearTimeout(timer);
            signal.removeEventListener("abort", abort);
            if (error) reject(error);
            else resolve();
          };
          const timer = setTimeout(() => finish(new Error("The relay server did not respond. Try again.")), 15000);
          signal.addEventListener("abort", abort, { once: true });
          socket.once("welcome", (welcome) => finish(action === "create" && password && welcome.passwordProtected !== true
            ? new Error("The signaling server must be updated before it can create password-protected rooms.") : undefined));
          socket.once("connect_error", (error) => { if (!this.session) finish(error); });
          socket.connect();
        });
      } catch (error) {
        if (signal.aborted) return;
        this.disconnect();
        this.changed("idle");
        throw error;
      } finally {
        if (this.attempt === attempt) this.attempt = null;
      }
    }

    listen(socket) {
      socket.on("welcome", (welcome) => {
        if (socket !== this.socket) return;
        if (socket.auth?.action === "create" && socket.auth.password && welcome.passwordProtected !== true) return;
        this.session = { peerId: welcome.peerId, code: welcome.code };
        this.code = welcome.code;
        socket.auth = { gameId: welcome.gameId, action: "resume", roomCode: welcome.code, resumeToken: welcome.resumeToken };
        this.room.turnServer = welcome.turnServer;
        clearInterval(this.heartbeat);
        this.heartbeat = setInterval(async () => {
          if (socket !== this.socket || !socket.connected) return;
          try {
            const result = await this.request("heartbeat");
            if (socket === this.socket) this.room.turnServer = result.turnServer;
          } catch (error) {
            if (socket === this.socket && socket.connected) console.warn("Relay heartbeat failed:", error.message);
          }
        }, welcome.heartbeatMs);
        clearInterval(this.monitor);
        this.monitor = setInterval(() => this.check(), 3000);
        this.room.setRelayId(welcome.peerId);
        this.members = welcome.peers;
        this.changed("connected");
        this.check();
      });
      socket.on("room", (room) => {
        if (socket !== this.socket) return;
        this.members = room.peers;
        this.check();
      });
      socket.on("signal", (message, acknowledge) => {
        acknowledge({ ok: true });
        if (socket === this.socket) this.receive(message).catch((error) => {
          if (socket === this.socket) this.fail(error);
        });
      });
      socket.on("session-ended", ({ reason }) => {
        if (socket !== this.socket) return;
        this.end(new Error(`Relay room closed: ${reason}`));
      });
      socket.on("connect_error", (error) => {
        if (socket !== this.socket || !this.session) return;
        // Middleware rejections are final; transport failures keep retrying automatically.
        if (!socket.active) this.end(new Error(error.data?.code === "unauthorized"
          ? "The relay session expired. Rejoin with the room code." : `Relay connection failed: ${error.message}`));
      });
      socket.on("disconnect", (reason) => {
        if (socket !== this.socket || !this.session) return;
        if (socket.active) this.changed("reconnecting");
        else if (reason !== "io client disconnect") this.end(new Error("The relay server closed the connection."));
      });
      socket.on("request-error", (result) => { if (socket === this.socket) this.fail(new Error(result.error)); });
    }

    async request(event, payload = {}) {
      if (!this.socket?.connected) throw new Error("The relay connection is not open.");
      const result = await this.socket.timeout(8000).emitWithAck(event, payload);
      if (!result.ok) throw new Error(result.error);
      return result;
    }

    // Host-side: offer a WebRTC link to every relay member that has no live seat.
    check() {
      const room = this.room;
      if (!this.connected || room.role !== "host" || room.busy) return;
      const now = Date.now();
      const present = new Set(this.members.filter((peer) => peer.connected).map((peer) => peer.id));
      for (const [relayId, offer] of this.offers) {
        if (present.has(relayId) || offer.creating) continue;
        if (offer.inviteId) room.cancelInvite(offer.inviteId);
        this.offers.delete(relayId);
      }
      for (const relayId of present) {
        if (relayId === this.session.peerId) continue;
        const seat = room.roster.find((player) => player.relayId === relayId);
        const offer = this.offers.get(relayId);
        if (seat?.connected && room.peers.has(seat.id)) {
          // Seated: forget the offer so a later drop re-offers without waiting out the retry cooldown.
          if (offer && !offer.creating && !room.pending.has(offer.inviteId)) this.offers.delete(relayId);
          continue;
        }
        if (offer?.creating) continue;
        if (offer && room.pending.has(offer.inviteId)) {
          // TURN gathering and relayed connectivity checks can outlast the direct-path budget.
          if (now - offer.at < (room.turnServer ? turnOfferTimeoutMs : offerTimeoutMs)) continue;
          room.cancelInvite(offer.inviteId);
        }
        // Rejected introductions (for example, a closed lobby) retry slowly.
        if (offer && now - offer.at < offerRetryMs) continue;
        this.offer(relayId).catch((error) => {
          // Members leave mid-negotiation routinely; report only unexpected failures.
          if (!/not connected|disconnected|cancelled/i.test(error.message)) this.fail(error);
        });
      }
    }

    async offer(relayId) {
      const entry = { inviteId: null, negotiationId: crypto.randomUUID(), at: Date.now(), creating: true };
      this.offers.set(relayId, entry);
      try {
        const { id, description } = await this.room.createOffer(relayId);
        if (this.offers.get(relayId) !== entry) {
          this.room.cancelInvite(id);
          return;
        }
        entry.inviteId = id;
        entry.at = Date.now();
        await this.request("signal", { to: relayId, negotiationId: entry.negotiationId, description });
      } catch (error) {
        if (entry.inviteId) this.room.cancelInvite(entry.inviteId);
        entry.at = Date.now();
        throw error;
      } finally { entry.creating = false; }
    }

    async receive({ from, negotiationId, description }) {
      const room = this.room;
      if (description.type === "answer") {
        const offer = this.offers.get(from);
        if (room.role !== "host" || !offer || offer.negotiationId !== negotiationId) return;
        await room.applyAnswer(offer.inviteId, description);
        return;
      }
      if (room.role === "host" || this.answering === negotiationId) return;
      // Only the current host may replace an established link; before seating, the first host wins.
      const hostRelay = room.roster.find((player) => player.id === room.hostId)?.relayId;
      if (room.role === "guest" && hostRelay && hostRelay !== from) return;
      if (room.role !== "guest" && this.seated) return;
      this.answering = negotiationId;
      try {
        const answer = await room.answerOffer(room.name || this.name, description, from);
        if (this.answering !== negotiationId) return;
        await this.request("signal", { to: from, negotiationId, description: answer });
      } finally {
        if (this.answering === negotiationId) this.answering = null;
      }
    }

    // Leave the relay when the peer room ends (host closed it, or this tab left).
    sync() {
      if (this.room.role) this.seated = true;
      else if (this.seated && this.session) this.leave().catch((error) => this.fail(error));
      this.check();
      this.onChange();
    }

    activity() {
      if (!this.connected || Date.now() - this.lastActivity < activityMs) return;
      this.lastActivity = Date.now();
      this.request("activity").catch(() => {});
    }

    end(error) {
      this.disconnect();
      this.changed("ended");
      this.fail(error);
    }

    async leave() {
      const socket = this.socket;
      if (socket?.connected && this.session) {
        await this.request("leave").catch(() => {});
      }
      if (socket !== this.socket) return;
      this.disconnect();
      this.seated = false;
      this.code = "";
      this.changed("idle");
    }

    disconnect() {
      this.attempt?.abort();
      this.attempt = null;
      clearInterval(this.heartbeat);
      clearInterval(this.monitor);
      for (const offer of this.offers.values()) if (offer.inviteId) this.room.cancelInvite(offer.inviteId);
      this.offers.clear();
      const socket = this.socket;
      this.socket = null;
      this.session = null;
      this.room.turnServer = undefined;
      this.answering = null;
      socket?.disconnect();
    }

    shareUrl() {
      const url = new URL(location.href);
      url.search = "";
      url.hash = "";
      const params = new URLSearchParams(location.search);
      return `${url}?relay${params.get("relay") ? `=${encodeURIComponent(params.get("relay"))}` : ""}&room=${this.code}`;
    }
  }

  window.RelayRoom = RelayRoom;
})();
