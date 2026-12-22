// Copyright (C) 2026 Pelagic Games
(() => {
  "use strict";
  const cleanName = (value) => typeof value === "string"
    ? value.replace(/\s+/g, " ").trim().slice(0, 40) : "";
  const identifier = (prefix) => `${prefix}-${crypto.randomUUID()}`;
  const object = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
  const signal = (value, type) => object(value) && value.type === type
    && typeof value.sdp === "string" && value.sdp.length < 100000;

  // Game-independent star transport. The host owns membership; games own their snapshots.
  class PeerRoom {
    constructor({ gameId, canJoin, getTransferState, onTransfer, onRoster, onMessage, onStatus, onError }) {
      Object.assign(this, { gameId, canJoin, getTransferState, onTransfer, onRoster,
        onMessage, onStatus, onError });
      this.role = null;
      this.id = identifier("player");
      this.token = identifier("resume");
      this.name = "";
      this.roster = [];
      this.peers = new Map();
      this.tokens = new Map();
      this.pending = new Map();
      this.hostLink = null;
      this.hostId = null;
      this.epoch = 0;
      this.outgoing = null;
      this.incoming = null;
      this.monitor = null;
      this.leaving = false;
    }

    get busy() { return Boolean(this.outgoing || this.incoming); }
    get online() { return this.role === "host" || this.hostLink?.channel.readyState === "open"; }

    error(error) {
      console.error("Peer room:", error);
      this.onError(error instanceof Error ? error : new Error(String(error)));
    }

    changed() {
      this.onRoster(this.roster);
      this.onStatus();
    }

    host(name) {
      const cleaned = cleanName(name);
      if (!cleaned) throw new Error("Enter your name.");
      this.dispose();
      this.id = identifier("player");
      this.token = identifier("resume");
      this.name = cleaned;
      this.role = "host";
      this.hostId = this.id;
      this.epoch = 1;
      this.roster = [{ id: this.id, name: this.name, connected: true }];
      this.tokens.set(this.id, this.token);
      this.startMonitor();
      this.changed();
    }

    startMonitor() {
      clearInterval(this.monitor);
      this.monitor = setInterval(() => {
        const links = this.role === "host" ? [...this.peers.values()] : [this.hostLink].filter(Boolean);
        for (const link of links) {
          try {
            if (Date.now() - link.lastSeen > 30000) this.lost(link);
            else if (link.channel.readyState === "open") this.send(link, { type: "ping" });
          } catch (error) { this.error(error); }
        }
      }, 3000);
    }

    attach(connection, channel, id = null) {
      const link = { connection, channel, id, lastSeen: Date.now(), fragments: null };
      channel.addEventListener("message", (event) => {
        Promise.resolve().then(() => this.receiveFrame(link, event.data)).catch((error) => {
          this.error(error);
          if (channel.readyState === "open") this.send(link, { type: "error", message: error.message });
        });
      });
      channel.addEventListener("close", () => this.lost(link));
      channel.addEventListener("error", () => this.lost(link));
      channel.addEventListener("open", () => this.maybeReady());
      connection.addEventListener("connectionstatechange", () => {
        if (connection.connectionState === "failed") this.lost(link);
      });
      return link;
    }

    send(link, message) {
      if (!link || link.channel.readyState !== "open") throw new Error("The peer connection is not open.");
      const text = JSON.stringify({ ...message, game: this.gameId });
      if (text.length > 8 * 1024 * 1024) throw new Error("The room message is too large.");
      // Avoid browser SCTP message limits without introducing a player-count cap.
      if (text.length <= 12000) link.channel.send(text);
      else {
        const id = identifier("message");
        const total = Math.ceil(text.length / 4000);
        for (let index = 0; index < total; index += 1) {
          link.channel.send(JSON.stringify({ frame: id, index, total, part: text.slice(index * 4000, (index + 1) * 4000) }));
        }
      }
    }

    receiveFrame(link, text) {
      if (typeof text !== "string" || text.length > 30000) throw new Error("Malformed peer message.");
      let message = JSON.parse(text);
      if (!object(message)) throw new Error("Malformed peer message.");
      if (message.frame !== undefined) {
        if (typeof message.frame !== "string" || !Number.isInteger(message.index)
          || !Number.isInteger(message.total) || message.total < 1 || message.total > 2098
          || typeof message.part !== "string" || message.part.length > 4000) {
          throw new Error("Malformed message fragment.");
        }
        if (message.index === 0) {
          link.fragments = { id: message.frame, total: message.total, next: 0, parts: [], at: Date.now() };
        }
        const fragments = link.fragments;
        if (!fragments || fragments.id !== message.frame || fragments.next !== message.index
          || fragments.total !== message.total || Date.now() - fragments.at > 30000) {
          link.fragments = null;
          throw new Error("Incomplete peer message.");
        }
        fragments.parts.push(message.part);
        fragments.next += 1;
        if (fragments.next !== fragments.total) return;
        message = JSON.parse(fragments.parts.join(""));
        link.fragments = null;
      }
      if (!object(message) || message.game !== this.gameId || typeof message.type !== "string") {
        throw new Error("This connection is for a different game or protocol.");
      }
      link.lastSeen = Date.now();
      return this.receive(link, message);
    }

    // Raw offers let other introducers (codes or a signaling service) share one invite lifecycle.
    async createOffer(relayId) {
      if (this.role !== "host" || this.busy) throw new Error("Only the current host can create an invite.");
      const id = identifier(`invite-${this.gameId}`);
      const connection = window.PeerIce.createConnection(this.turnServer);
      const link = this.attach(connection, connection.createDataChannel(this.gameId, { ordered: true }));
      link.relayId = relayId;
      const entry = { link, answered: false, expiry: setTimeout(() => {
        this.cancelInvite(id);
        this.onError(new Error("An unused invite expired. Create a fresh one."));
      }, 10 * 60 * 1000) };
      this.pending.set(id, entry);
      try {
        await connection.setLocalDescription(await connection.createOffer());
        await window.PeerIce.waitForIce(connection);
        if (this.pending.get(id) !== entry) throw new Error("The invite was cancelled.");
        return { id, description: connection.localDescription.toJSON() };
      } catch (error) {
        this.cancelInvite(id);
        throw error;
      }
    }

    async createInvite() {
      const { id, description } = await this.createOffer();
      try {
        const code = await window.ConnectionCodes.encode({ version: 3, kind: "invite", inviteId: id, description });
        return { id, code };
      } catch (error) {
        this.cancelInvite(id);
        throw error;
      }
    }

    cancelInvite(id) {
      const entry = this.pending.get(id);
      if (!entry) return;
      clearTimeout(entry.expiry);
      this.pending.delete(id);
      entry.link.connection.close();
    }

    cancelInvites() {
      for (const id of this.pending.keys()) this.cancelInvite(id);
    }

    async applyAnswer(id, description) {
      if (this.role !== "host" || this.busy) throw new Error("Hosting is not ready to accept answers.");
      const entry = this.pending.get(id);
      if (!entry || entry.answered) throw new Error("This invite is no longer waiting for an answer.");
      await entry.link.connection.setRemoteDescription(description);
      entry.answered = true;
    }

    async acceptAnswer(code) {
      if (this.role !== "host" || this.busy) throw new Error("Hosting is not ready to accept answers.");
      const answer = await window.ConnectionCodes.decode(code, "answer");
      await this.applyAnswer(answer.inviteId, answer.description);
    }

    async join(name, code) {
      if (!cleanName(name)) throw new Error("Enter your name.");
      const invite = await window.ConnectionCodes.decode(code, "invite");
      if (!invite.inviteId.startsWith(`invite-${this.gameId}-`)) {
        throw new Error("This invite is for a different game.");
      }
      const description = await this.answerOffer(name, invite.description);
      return window.ConnectionCodes.encode({
        version: 3, kind: "answer", inviteId: invite.inviteId, description
      }, { version: invite.version });
    }

    async answerOffer(name, offer) {
      const cleaned = cleanName(name);
      if (!cleaned) throw new Error("Enter your name.");
      if (!signal(offer, "offer")) throw new Error("Invalid host offer.");
      // Retain in-memory identity/token when reconnecting the same tab to its existing seat.
      const reconnecting = this.role === "guest";
      this.dispose();
      if (!reconnecting) {
        this.id = identifier("player");
        this.token = identifier("resume");
      }
      this.name = cleaned;
      this.role = "guest";
      const connection = window.PeerIce.createConnection(this.turnServer);
      connection.addEventListener("datachannel", ({ channel }) => {
        if (this.role !== "guest" || this.joiningConnection !== connection) return;
        this.hostLink = this.attach(connection, channel);
        channel.addEventListener("open", () => {
          this.send(this.hostLink, { type: "hello", id: this.id, token: this.token, name: this.name });
          this.startMonitor();
          this.onStatus();
        }, { once: true });
      }, { once: true });
      this.joiningConnection = connection;
      try {
        await connection.setRemoteDescription(offer);
        await connection.setLocalDescription(await connection.createAnswer());
        await window.PeerIce.waitForIce(connection);
        return connection.localDescription.toJSON();
      } catch (error) {
        connection.close();
        throw error;
      }
    }

    sendApp(body) {
      if (this.busy) throw new Error("Wait until host transfer finishes.");
      if (this.role === "host") this.onMessage(this.id, body);
      else this.send(this.hostLink, { type: "app", body });
    }

    sendTo(id, body) {
      if (this.role !== "host") throw new Error("Only the host can send snapshots.");
      if (id === this.id) this.onMessage(this.id, body);
      else if (this.peers.has(id)) this.send(this.peers.get(id), { type: "app", body });
      else throw new Error("That player no longer has a connection.");
    }

    broadcastRoster() {
      for (const link of this.peers.values()) {
        this.send(link, { type: "roster", roster: this.roster, hostId: this.hostId, epoch: this.epoch });
      }
      this.changed();
    }

    receive(link, message) {
      if (this.role === "host") {
        if (!link.id) return this.hello(link, message);
        if (this.peers.get(link.id) !== link) return;
      } else if (link !== this.hostLink) return;
      if (message.type === "ping") { this.send(link, { type: "pong" }); return; }
      if (message.type === "pong") return;
      if (message.type === "error") {
        this.onError(new Error(typeof message.message === "string" ? message.message.slice(0, 500) : "Peer error."));
        return;
      }
      if (message.type === "app") {
        if (!object(message.body)) throw new Error("Malformed game message.");
        if (!this.busy) this.onMessage(this.role === "host" ? link.id : this.hostId, message.body);
        return;
      }
      if (this.role === "host") {
        if (message.type === "leave") {
          this.roster = this.roster.filter((player) => player.id !== link.id);
          this.tokens.delete(link.id);
          this.peers.delete(link.id);
          link.connection.close();
          if (this.outgoing) this.abortTransfer("A player left during host transfer.");
          this.broadcastRoster();
          return;
        }
        if (message.type === "transfer-relay") return this.relay(link, message);
        if (message.type === "transfer-ready") return this.ready(link, message);
        if (message.type === "transfer-failed") {
          if (!this.outgoing || this.outgoing.id !== message.id) throw new Error("This host transfer is no longer active.");
          return this.abortTransfer("A player could not establish the replacement connections.");
        }
      } else {
        if (message.type === "welcome" || message.type === "roster") {
          if (!this.validRoster(message.roster, message.hostId) || !Number.isInteger(message.epoch)) {
            throw new Error("Invalid room roster.");
          }
          this.roster = message.roster;
          this.hostId = message.hostId;
          this.hostLink.id = this.hostId;
          this.epoch = message.epoch;
          this.changed();
          return;
        }
        if (message.type === "closed") {
          this.onError(new Error("The host closed the room. Create or join a new room."));
          this.dispose();
          this.onStatus();
          return;
        }
        if (message.type === "transfer-prepare" || message.type === "transfer-start") return this.prepare(message);
        if (message.type === "transfer-relay") return this.receiveRelay(message);
        if (message.type === "transfer-commit") return this.commitTransfer(message);
        if (message.type === "transfer-abort") {
          this.discardIncoming();
          this.onError(new Error(message.reason));
          this.onStatus();
          return;
        }
      }
      throw new Error("Unknown room message.");
    }

    validRoster(roster, hostId) {
      return Array.isArray(roster) && roster.length > 0
        && new Set(roster.map((player) => player?.id)).size === roster.length
        && roster.every((player) => object(player) && typeof player.id === "string"
          && player.id.length <= 100 && cleanName(player.name) === player.name
          && player.name.length > 0 && typeof player.connected === "boolean"
          && (player.relayId === undefined || (typeof player.relayId === "string" && player.relayId.length <= 100)))
        && roster.some((player) => player.id === hostId && player.connected);
    }

    hello(link, message) {
      if (message.type !== "hello" || typeof message.id !== "string" || message.id.length > 100
        || typeof message.token !== "string" || message.token.length > 100 || !cleanName(message.name)) {
        throw new Error("Invalid player introduction.");
      }
      const previous = this.roster.find((player) => player.id === message.id);
      if (this.busy || (previous ? this.tokens.get(message.id) !== message.token : !this.canJoin())) {
        throw new Error("The lobby is closed, or this seat belongs to another connection.");
      }
      link.id = message.id;
      const oldLink = this.peers.get(link.id);
      this.peers.set(link.id, link);
      oldLink?.connection.close();
      if (previous) previous.connected = true;
      else this.roster.push({ id: link.id, name: cleanName(message.name), connected: true });
      const player = this.roster.find((entry) => entry.id === link.id);
      if (link.relayId) player.relayId = link.relayId;
      this.tokens.set(link.id, message.token);
      for (const [id, entry] of this.pending) {
        if (entry.link === link) {
          clearTimeout(entry.expiry);
          this.pending.delete(id);
        }
      }
      this.send(link, { type: "welcome", roster: this.roster, hostId: this.hostId, epoch: this.epoch });
      this.broadcastRoster();
    }

    lost(link) {
      // An acknowledged departure can close the channel before leave() finishes its grace period.
      if (this.leaving) return;
      if (this.role === "host" && this.peers.get(link.id) === link) {
        this.peers.delete(link.id);
        const player = this.roster.find((entry) => entry.id === link.id);
        if (player) player.connected = false;
        link.connection.close();
        if (this.outgoing) this.abortTransfer("A player disconnected during host transfer.");
        this.broadcastRoster();
      } else if (this.role === "guest" && this.hostLink === link) {
        this.hostLink = null;
        link.connection.close();
        clearInterval(this.monitor);
        this.discardIncoming();
        this.onError(new Error("The host connection was lost. Keep this tab open and ask the host for a new invite to reconnect."));
        this.onStatus();
      }
    }

    // Signaling member ID for this tab's own seat; relayed hosts use it to recognise linked members.
    setRelayId(relayId) {
      this.relayId = relayId;
      const own = this.roster.find((player) => player.id === this.id);
      if (!own || own.relayId === relayId) return;
      own.relayId = relayId;
      if (this.role === "host") this.broadcastRoster();
    }

    removePlayer(id) {
      if (this.role !== "host" || this.busy || !this.canJoin() || id === this.id) {
        throw new Error("Players can only be removed from an open lobby.");
      }
      const link = this.peers.get(id);
      if (link) this.send(link, { type: "closed" });
      this.peers.delete(id);
      link?.connection.close();
      this.tokens.delete(id);
      this.roster = this.roster.filter((player) => player.id !== id);
      this.broadcastRoster();
    }

    transferHost(target) {
      if (this.role !== "host" || this.busy || !this.canJoin()
        || !this.peers.has(target) || target === this.id) throw new Error("Choose a connected player in the lobby.");
      this.cancelInvites();
      const others = this.roster.filter((player) => player.connected && player.id !== this.id && player.id !== target)
        .map((player) => player.id);
      const id = identifier("transfer");
      this.outgoing = { id, target, others: new Set(others), ready: new Set(),
        timeout: setTimeout(() => this.abortTransfer("Host transfer timed out; the original host is still in charge."),
          this.turnServer ? window.PeerIce.turnTransferTimeoutMs : 30000) };
      // Keep the original star live until every participant confirms its replacement link.
      for (const other of others) this.send(this.peers.get(other), {
        type: "transfer-prepare", id, target, oldHost: this.id
      });
      this.send(this.peers.get(target), { type: "transfer-start", id, target,
        oldHost: this.id, others, tokens: Object.fromEntries(this.tokens) });
      this.onStatus();
      this.maybeReady();
    }

    async prepare(message) {
      if (this.incoming || typeof message.id !== "string" || typeof message.target !== "string"
        || message.oldHost !== this.hostId || !this.roster.some((player) => player.id === message.target)) {
        throw new Error("Invalid host transfer request.");
      }
      const target = message.target === this.id;
      if (target && (!Array.isArray(message.others) || !object(message.tokens))) {
        throw new Error("Invalid successor connection list.");
      }
      const incoming = { id: message.id, target: message.target, links: new Map(),
        others: target ? message.others : [message.target], tokens: message.tokens, reported: false,
        timeout: setTimeout(() => this.failIncoming(new Error("Host transfer expired.")),
          (this.turnServer ? window.PeerIce.turnTransferTimeoutMs : 30000) + 5000) };
      this.incoming = incoming;
      this.onStatus();
      if (!target) return;
      try {
        await Promise.all(incoming.others.map(async (id) => {
          const connection = window.PeerIce.createConnection(this.turnServer);
          const link = this.attach(connection, connection.createDataChannel(this.gameId, { ordered: true }), id);
          incoming.links.set(id, link);
          await connection.setLocalDescription(await connection.createOffer());
          await window.PeerIce.waitForIce(connection);
          if (this.incoming !== incoming) throw new Error("Host transfer was cancelled.");
          this.send(this.hostLink, { type: "transfer-relay", id: incoming.id, to: id,
            signal: connection.localDescription.toJSON() });
        }));
        this.maybeReady();
      } catch (error) { this.failIncoming(error); }
    }

    relay(link, message) {
      const outgoing = this.outgoing;
      if (!outgoing || message.id !== outgoing.id) throw new Error("This host transfer is no longer active.");
      const fromTarget = link.id === outgoing.target && outgoing.others.has(message.to);
      const toTarget = outgoing.others.has(link.id) && message.to === outgoing.target;
      if ((!fromTarget && !toTarget) || !signal(message.signal, fromTarget ? "offer" : "answer")) {
        throw new Error("Invalid transfer signal.");
      }
      this.send(this.peers.get(message.to), { type: "transfer-relay", id: outgoing.id,
        from: link.id, signal: message.signal });
    }

    async receiveRelay(message) {
      const incoming = this.incoming;
      if (!incoming || message.id !== incoming.id) throw new Error("This host transfer is no longer active.");
      try {
        if (incoming.target === this.id) {
          const link = incoming.links.get(message.from);
          if (!link || !signal(message.signal, "answer")) throw new Error("Invalid successor answer.");
          await link.connection.setRemoteDescription(message.signal);
        } else {
          if (message.from !== incoming.target || !signal(message.signal, "offer")) throw new Error("Invalid successor offer.");
          const connection = window.PeerIce.createConnection(this.turnServer);
          connection.addEventListener("datachannel", ({ channel }) => {
            if (this.incoming !== incoming) { connection.close(); return; }
            incoming.links.set(incoming.target, this.attach(connection, channel, incoming.target));
            this.maybeReady();
          }, { once: true });
          incoming.connection = connection;
          await connection.setRemoteDescription(message.signal);
          await connection.setLocalDescription(await connection.createAnswer());
          await window.PeerIce.waitForIce(connection);
          if (this.incoming !== incoming) throw new Error("Host transfer was cancelled.");
          this.send(this.hostLink, { type: "transfer-relay", id: incoming.id, to: incoming.target,
            signal: connection.localDescription.toJSON() });
        }
        this.maybeReady();
      } catch (error) { this.failIncoming(error); }
    }

    maybeReady() {
      const incoming = this.incoming;
      if (!incoming || incoming.reported || incoming.links.size !== incoming.others.length
        || [...incoming.links.values()].some((link) => link.channel.readyState !== "open")) return;
      incoming.reported = true;
      this.send(this.hostLink, { type: "transfer-ready", id: incoming.id });
    }

    ready(link, message) {
      const outgoing = this.outgoing;
      if (!outgoing || message.id !== outgoing.id
        || (link.id !== outgoing.target && !outgoing.others.has(link.id))) throw new Error("Invalid transfer acknowledgement.");
      outgoing.ready.add(link.id);
      if (outgoing.ready.size !== outgoing.others.size + 1) return;
      const commit = { type: "transfer-commit", id: outgoing.id, target: outgoing.target,
        oldHost: this.id, roster: this.roster, epoch: this.epoch + 1, payload: this.getTransferState() };
      for (const peer of this.peers.values()) this.send(peer, commit);
      this.commitTransfer(commit);
    }

    commitTransfer(message) {
      const transfer = this.outgoing || this.incoming;
      if (!transfer || message.id !== transfer.id || !this.validRoster(message.roster, message.target)
        || message.epoch !== this.epoch + 1) throw new Error("Invalid transfer commit.");
      const previous = this.hostLink;
      if (message.target === this.id) {
        const incoming = this.incoming;
        this.peers = new Map(incoming.links);
        previous.id = message.oldHost;
        this.peers.set(previous.id, previous);
        this.tokens = new Map(Object.entries(incoming.tokens));
        this.role = "host";
        this.hostLink = null;
      } else {
        const replacement = this.role === "host" ? this.peers.get(message.target)
          : this.incoming.links.get(message.target);
        if (!replacement || replacement.channel.readyState !== "open") throw new Error("The successor link is not ready.");
        const obsolete = this.role === "host" ? [...this.peers.values()].filter((link) => link !== replacement) : [previous];
        this.peers.clear();
        this.role = "guest";
        this.hostLink = replacement;
        setTimeout(() => obsolete.forEach((link) => link?.connection.close()), 500);
      }
      clearTimeout(this.outgoing?.timeout);
      clearTimeout(this.incoming?.timeout);
      this.outgoing = null;
      this.incoming = null;
      this.hostId = message.target;
      this.epoch = message.epoch;
      this.roster = message.roster;
      this.onTransfer(message.payload);
      this.startMonitor();
      this.changed();
    }

    failIncoming(error) {
      const id = this.incoming?.id;
      this.discardIncoming();
      if (id && this.hostLink?.channel.readyState === "open") this.send(this.hostLink, { type: "transfer-failed", id });
      this.error(error);
      this.onStatus();
    }

    discardIncoming() {
      clearTimeout(this.incoming?.timeout);
      this.incoming?.links.forEach((link) => link.connection.close());
      this.incoming?.connection?.close();
      this.incoming = null;
    }

    abortTransfer(reason) {
      const outgoing = this.outgoing;
      if (!outgoing) return;
      clearTimeout(outgoing.timeout);
      this.outgoing = null;
      for (const link of this.peers.values()) this.send(link, { type: "transfer-abort", id: outgoing.id, reason });
      this.onError(new Error(reason));
      this.onStatus();
    }

    async leave() {
      this.leaving = true;
      try {
        if (this.role === "host") {
          for (const link of this.peers.values()) this.send(link, { type: "closed" });
        } else if (this.hostLink?.channel.readyState === "open") this.send(this.hostLink, { type: "leave" });
      } finally {
        // Give the ordered channel time to deliver the departure before closing it.
        await new Promise((resolve) => setTimeout(resolve, 200));
        this.dispose();
        this.id = identifier("player");
        this.token = identifier("resume");
        this.roster = [];
        this.changed();
      }
    }

    dispose() {
      this.role = null;
      clearInterval(this.monitor);
      clearTimeout(this.outgoing?.timeout);
      this.outgoing = null;
      this.discardIncoming();
      this.cancelInvites();
      this.peers.forEach((link) => link.connection.close());
      this.peers.clear();
      this.hostLink?.connection.close();
      this.hostLink = null;
      this.joiningConnection?.close();
      this.joiningConnection = null;
      this.tokens.clear();
      this.leaving = false;
    }
  }

  window.PeerRoom = PeerRoom;
})();
