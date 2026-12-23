// Copyright (C) 2026 Pelagic Games
(() => {
  "use strict";
  const chunkSize = 12000, maxWire = 25 * 1024 * 1024;
  class PackSession {
    constructor({ game, send, isHost, hostId, install, onChange, onError }) {
      Object.assign(this, { game, transmit: send, isHost, hostId, install, onChange, onError });
      this.pack = null;
      this.version = crypto.randomUUID();
      this.prepared = null;
      this.peers = new Map();
      this.incoming = null;
      this.loading = false;
      this.generation = 0;
      this.status = "Built-in content";
    }
    get busy() { return this.loading || Boolean(this.incoming) || [...this.peers.values()].some((p) => p.pending || p.failed); }
    static forRoom({ room, ...options }) {
      const session = new PackSession({ ...options,
        send: (id, body) => id === room.id ? room.onMessage(id, body) : room.sendTo(id, body),
        isHost: () => room.role === "host", hostId: () => room.hostId });
      const sendTo = room.sendTo.bind(room), receive = room.onMessage, roster = room.onRoster, dispose = room.dispose.bind(room);
      const links = new Map();
      // Guests send acknowledgements towards the host; hosts send snapshots towards guests.
      session.transmit = (id, body) => room.role === "host" ? sendTo(id, body) : room.sendApp(body);
      room.sendTo = (id, body) => {
        if (body.kind === "snapshot" && id !== room.id) {
          const link = room.peers.get(id);
          if (links.get(id) !== link) { session.forget(id); links.set(id, link); }
          session.send(id, { ...body, contentVersion: session.version });
        }
        else sendTo(id, body);
      };
      room.onMessage = (id, body) => {
        if (session.receive(id, body)) return;
        if (body.kind === "snapshot" && id !== room.id && body.contentVersion !== session.version) {
          throw new Error("The game content is not synchronized. Reconnect to the host.");
        }
        return receive(id, body);
      };
      room.onRoster = (...args) => {
        for (const id of session.peers.keys()) {
          if (!room.roster.some((player) => player.id === id && player.connected)) { session.forget(id); links.delete(id); }
        }
        return roster(...args);
      };
      room.dispose = () => { session.reset(); links.clear(); return dispose(); };
      return session;
    }
    async select(pack) {
      if (this.busy) throw new Error("Wait for the current content transfer to finish.");
      this.loading = true;
      const generation = this.generation;
      this.onChange();
      try {
        const prepared = await window.ContentPacks.prepare(pack, this.game);
        try {
          // A player may join while the host is preparing replacement images.
          for (;;) {
            if (generation !== this.generation) throw new Error("Content selection was cancelled.");
            const peers = [...this.peers.values()];
            if (peers.some((peer) => peer.failed)) throw new Error("Reconnect or remove the player whose content transfer failed.");
            const pending = peers.filter((peer) => peer.pending);
            if (!pending.length) break;
            await Promise.all(pending.map((peer) => peer.promise));
          }
          this.install(prepared, pack);
        }
        catch (error) { prepared.dispose(); throw error; }
        this.prepared?.dispose();
        this.prepared = prepared;
        this.pack = pack;
        this.version = crypto.randomUUID();
        this.peers.clear();
        this.status = pack?.config.name || "Built-in content";
      } finally { this.loading = false; this.onChange(); }
    }
    send(id, body) {
      let peer = this.peers.get(id);
      if (!peer) { peer = { version: null, pending: false }; this.peers.set(id, peer); }
      if (peer.version === this.version) { this.transmit(id, body); return; }
      peer.latest = body;
      if (peer.pending || peer.failed) return;
      peer.pending = true;
      peer.promise = this.transfer(id, peer).catch((error) => {
        peer.pending = false;
        peer.failed = true;
        this.status = "Content synchronization failed. Reconnect or remove the affected player.";
        this.onError(error);
        this.onChange();
      });
      this.onChange();
    }
    async transfer(id, peer) {
      const version = this.version, data = JSON.stringify(this.pack);
      if (data.length > maxWire) throw new Error("The content pack exceeds the transfer limit.");
      const total = Math.ceil(data.length / chunkSize);
      const step = (body, index) => new Promise((resolve, reject) => {
        peer.index = index;
        peer.resolve = resolve;
        peer.reject = reject;
        peer.timer = setTimeout(() => reject(new Error("Content transfer timed out. Reconnect the affected player to retry.")),
          body.action === "end" ? 120000 : 30000);
        try { this.transmit(id, { kind: "content-pack", version, ...body }); }
        catch (error) { clearTimeout(peer.timer); reject(error); }
      });
      await step({ action: "begin", total, size: data.length }, -1);
      for (let index = 0; index < total; index += 1) {
        await step({ action: "chunk", index, data: data.slice(index * chunkSize, (index + 1) * chunkSize) }, index);
        this.status = `Sharing content: ${Math.round((index + 1) / total * 100)}%`;
        this.onChange();
      }
      await step({ action: "end" }, total);
      peer.version = version;
      peer.pending = false;
      this.status = this.pack?.config.name || "Built-in content";
      const latest = peer.latest;
      peer.latest = null;
      this.transmit(id, latest);
      this.onChange();
    }
    receive(id, body) {
      if (body?.kind !== "content-pack") return false;
      this.handle(id, body).catch((error) => {
        clearTimeout(this.incoming?.timer);
        this.incoming = null;
        if (!this.isHost() && id === this.hostId()) {
          try { this.transmit(id, { kind: "content-pack", action: "error", version: body.version, message: error.message.slice(0, 300) }); }
          catch (cause) { this.onError(cause); }
        }
        this.onError(error);
        this.onChange();
      });
      return true;
    }
    async handle(id, body) {
      if (this.isHost()) {
        const peer = this.peers.get(id);
        if (peer?.pending && body.version === this.version && body.action === "error") {
          clearTimeout(peer.timer);
          peer.reject(new Error("A player rejected the custom content. Check their error and reconnect them."));
          return;
        }
        if (!peer?.pending || body.action !== "ack" || body.version !== this.version || body.index !== peer.index) {
          throw new Error("Unexpected content acknowledgement.");
        }
        clearTimeout(peer.timer);
        peer.resolve();
        return;
      }
      if (id !== this.hostId() || typeof body.version !== "string" || body.version.length > 80) throw new Error("Only the host can supply game content.");
      const ack = (index) => this.transmit(id, { kind: "content-pack", action: "ack", version: body.version, index });
      if (body.action === "begin") {
        if (this.incoming || !Number.isSafeInteger(body.size) || body.size < 1 || body.size > maxWire
          || !Number.isInteger(body.total) || body.total !== Math.ceil(body.size / chunkSize)) throw new Error("Invalid content-transfer size.");
        this.incoming = { version: body.version, size: body.size, total: body.total, parts: [], length: 0 };
        this.status = "Receiving custom game content...";
        this.armTimeout();
        ack(-1);
      } else {
        const incoming = this.incoming;
        if (!incoming || incoming.version !== body.version) throw new Error("No matching content transfer.");
        this.armTimeout();
        if (body.action === "chunk") {
          if (body.index !== incoming.parts.length || typeof body.data !== "string" || body.data.length > chunkSize
            || incoming.parts.length >= incoming.total || incoming.length + body.data.length > incoming.size) throw new Error("Invalid content chunk.");
          incoming.parts.push(body.data);
          incoming.length += body.data.length;
          this.status = `Receiving content: ${Math.round(incoming.length / incoming.size * 100)}%`;
          ack(body.index);
        } else if (body.action === "end") {
          if (incoming.length !== incoming.size || incoming.parts.length !== incoming.total) throw new Error("Incomplete content transfer.");
          clearTimeout(incoming.timer);
          const pack = JSON.parse(incoming.parts.join(""));
          const prepared = await window.ContentPacks.prepare(pack, this.game);
          if (this.incoming !== incoming || id !== this.hostId()) { prepared.dispose(); throw new Error("Content transfer was cancelled."); }
          try { this.install(prepared, pack); }
          catch (error) { prepared.dispose(); throw error; }
          this.prepared?.dispose();
          this.prepared = prepared;
          this.pack = pack;
          this.version = body.version;
          this.peers.clear();
          this.incoming = null;
          this.status = pack?.config.name || "Built-in content";
          ack(incoming.total);
        } else throw new Error("Unknown content-transfer action.");
      }
      this.onChange();
    }
    armTimeout() {
      clearTimeout(this.incoming.timer);
      const incoming = this.incoming;
      incoming.timer = setTimeout(() => {
        if (this.incoming !== incoming) return;
        this.incoming = null;
        this.onError(new Error("Content transfer timed out. Rejoin the room to retry."));
        this.onChange();
      }, 30000);
    }
    forget(id) {
      const peer = this.peers.get(id);
      if (peer) { clearTimeout(peer.timer); peer.reject?.(new Error("Player disconnected during content transfer.")); }
      this.peers.delete(id);
    }
    reset() {
      this.generation += 1;
      for (const id of this.peers.keys()) this.forget(id);
      clearTimeout(this.incoming?.timer);
      this.incoming = null;
    }
  }
  window.PackSession = PackSession;
})();
