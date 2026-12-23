// Copyright (C) 2026 Pelagic Games
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const { randomUUID } = require("node:crypto");
const { spawnSync } = require("node:child_process");
const os = require("node:os");
const path = require("node:path");
const packs = require("./content-packs.js");
const schemaFiles = Object.fromEntries(["anti-affinity", "stained-glass", "mapominoes"]
  .map((game) => [game, path.resolve(__dirname, `../${game}/content-schema.json`)]));
Object.values(schemaFiles).forEach((file) => packs.register(require(file)));
const questionPack = require("../anti-affinity/custom-template.json");
const mapPack = require("../mapominoes/geojson-template.json");
const clone = (value) => JSON.parse(JSON.stringify(value));

test("templates validate as data, and reject mismatched games, executable URLs and malformed graphs", () => {
  for (const [game, config] of [
    ["anti-affinity", questionPack], ["mapominoes", mapPack],
    ["mapominoes", require("../mapominoes/custom-template.json")],
    ["stained-glass", require("../stained-glass/custom-template.json")]
  ]) assert.equal(packs.validate(config, game), config);
  assert.throws(() => packs.validate(questionPack, "mapominoes"), /version 1/);
  const questions = clone(questionPack);
  questions.questions[0].options = ["Same", "Same"];
  assert.throws(() => packs.validate(questions, "anti-affinity"), /distinct/);
  const map = clone(mapPack);
  map.regions[1].borders = [];
  assert.throws(() => packs.validate(map, "mapominoes"), /reciprocal/);
  const geometry = clone(mapPack);
  geometry.map.features[0].geometry.coordinates[0][0] = [Infinity, 50];
  assert.throws(() => packs.validate(geometry, "mapominoes"), /geographic ring/);
  const imageMap = clone(require("../mapominoes/custom-template.json"));
  delete imageMap.regions[0].position;
  assert.throws(() => packs.validate(imageMap, "mapominoes"), /position for every region/);
  assert.throws(() => packs.register({ schemaVersion: 1, game: "x", fields: { a: { type: "script", src: "alert(1)" } } }), /Invalid content schema/);
  for (const src of ["file:///tmp/picture.png", "../picture.png", "javascript:alert(1)", "data:image/svg+xml,test", "picture.svg",
    "https://127.0.0.1/a.png", "https://[::1]/a.png", "https://intranet.local/a.png", "https://user:pass@example.com/a.png"]) {
    const config = clone(require("../stained-glass/custom-template.json"));
    config.images[0].src = src;
    assert.throws(() => packs.validate(config, "stained-glass"), undefined, src);
  }
});

test("file selection checks required assets, size and image signatures before any decoding", async () => {
  const config = { version: 1, game: "stained-glass", name: "Test", images: [
    { id: "image", src: "sample.png", category: "Test", answer: "Test" }
  ] };
  const file = (name, value) => ({ name, size: value.length, text: async () => value,
    arrayBuffer: async () => new TextEncoder().encode(value).buffer });
  const json = file("pack.json", JSON.stringify(config));
  await assert.rejects(packs.fromFiles([json], config.game), /Select sample.png/);
  await assert.rejects(packs.fromFiles([json, file("sample.png", "<html>not an image</html>")], config.game), /image bytes/);
  await assert.rejects(packs.fromFiles([json, { name: "sample.png", size: packs.maxAsset + 1 }], config.game), /at most/);
  await assert.rejects(packs.prepare({ config, assets: [{ name: "sample.png", data: btoa("<svg></svg>") }] }, config.game), /image bytes/);
  assert.equal((await packs.fromFiles([file("pack.json", JSON.stringify(questionPack))], questionPack.game)).assets.length, 0);
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAACklEQVR4nGMAAQAABQABDQottAAAAABJRU5ErkJggg==", "base64");
  assert.equal(packs.imageInfo(png).width, 1);
  const huge = Buffer.from(png);
  huge.writeUInt32BE(100000, 16);
  assert.throws(() => packs.imageInfo(huge), /16 million pixels/);
});

test("URL downloads omit credentials, refuse redirects, enforce streamed limits and require remote asset URLs", async (t) => {
  const original = global.fetch;
  t.after(() => { global.fetch = original; });
  let options;
  global.fetch = async (url, opts) => { options = opts; return new Response(JSON.stringify(questionPack)); };
  const pack = await packs.fromUrl("https://example.com/pack.json", questionPack.game);
  assert.equal(pack.config.name, questionPack.name);
  assert.equal(options.credentials, "omit");
  assert.equal(options.redirect, "error");
  assert.equal(options.referrerPolicy, "no-referrer");
  global.fetch = async () => new Response(" ".repeat(packs.maxConfig + 1));
  await assert.rejects(packs.fromUrl("https://example.com/large.json", questionPack.game), /exceeds/);
  global.fetch = async () => new Response(JSON.stringify(require("../stained-glass/custom-template.json")));
  await assert.rejects(packs.fromUrl("https://example.com/images.json", "stained-glass"), /absolute public HTTPS/);
});

function sessionClass() {
  const context = vm.createContext({ window: { ContentPacks: packs }, crypto: { randomUUID }, console, setTimeout, clearTimeout });
  vm.runInContext(fs.readFileSync(`${__dirname}/pack-session.js`, "utf8"), context);
  return context.window.PackSession;
}
test("acknowledged chunks install content before the latest snapshot; synchronized guests retain packs for host transfer", async () => {
  const Session = sessionClass(), errors = [], events = [];
  let hostRole = true;
  let host, guest, finish;
  const done = new Promise((resolve) => { finish = resolve; });
  host = new Session({ game: questionPack.game, isHost: () => hostRole, hostId: () => "guest",
    install() {}, onChange() {}, onError: (e) => errors.push(e),
    send(id, body) {
      queueMicrotask(() => {
        if (body.kind === "content-pack") guest.receive("host", body);
        else { events.push(body); finish(); }
      });
    } });
  guest = new Session({ game: questionPack.game, isHost: () => !hostRole, hostId: () => "host",
    install: (prepared) => events.push(prepared.config.name), onChange() {}, onError: (e) => errors.push(e),
    send(id, body) { queueMicrotask(() => host.receive("guest", body)); } });
  const config = clone(questionPack);
  config.questions = Array.from({ length: 100 }, (_, i) => ({ id: `q${i}`, prompt: `Question ${i}: ${"x".repeat(150)}`, options: ["A", "B"] }));
  await host.select({ config, assets: [] });
  host.send("guest", { kind: "snapshot", serial: 1 });
  host.send("guest", { kind: "snapshot", serial: 2 });
  await done;
  assert.deepEqual(errors, []);
  assert.equal(events[0], config.name);
  assert.equal(events[1].serial, 2);
  assert.equal(guest.pack.config.questions.length, 100);
  assert.equal(host.busy, false);
  assert.equal(guest.busy, false);
  assert.equal(guest.version, host.version);
  await assert.rejects(guest.handle("stranger", { kind: "content-pack", action: "begin", version: "bad", total: 1, size: 4 }), /Only the host/);
  await assert.rejects(guest.handle("host", { kind: "content-pack", action: "begin", version: "bad", total: 999999, size: 1 }), /size/);
  host.reset(); guest.reset();
});

test("leaving while content is being prepared prevents a late installation", async () => {
  const Session = sessionClass(), installed = [];
  const session = new Session({ game: questionPack.game, send() {}, isHost: () => true, hostId: () => null,
    install: (prepared) => installed.push(prepared), onChange() {}, onError() {} });
  const selecting = session.select({ config: questionPack, assets: [] });
  session.reset();
  await assert.rejects(selecting, /cancelled/);
  assert.equal(installed.length, 0);
  assert.equal(session.pack, null);
});

test("the offline validator adds ambiguous-name, connected-graph and local symlink checks without downloading assets", (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "multiplayer-content-"));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const file = path.join(directory, "pack.json");
  const run = (config) => {
    fs.writeFileSync(file, JSON.stringify(config));
    return spawnSync(process.execPath, [path.resolve(__dirname, "validate-content.mjs"), schemaFiles[config.game], file], { encoding: "utf8" });
  };
  assert.equal(run(mapPack).status, 0);
  const duplicate = clone(questionPack);
  duplicate.questions[1].prompt = duplicate.questions[0].prompt.toUpperCase();
  assert.match(run(duplicate).stderr, /ambiguous/i);
  const disconnected = clone(mapPack);
  disconnected.regions.forEach((r) => { r.borders = []; });
  assert.equal(packs.validate(disconnected, "mapominoes"), disconnected);
  assert.match(run(disconnected).stderr, /disconnected/);
  const wrongGame = spawnSync(process.execPath, [path.resolve(__dirname, "validate-content.mjs"), schemaFiles["stained-glass"], file], { encoding: "utf8" });
  assert.match(wrongGame.stderr, /schema is for stained-glass/);
  const subdirectory = path.join(directory, "sub");
  fs.mkdirSync(subdirectory);
  const outside = path.join(directory, "outside.png");
  fs.writeFileSync(outside, "");
  fs.symlinkSync(outside, path.join(subdirectory, "linked.png"));
  const images = { version: 1, game: "stained-glass", name: "Test", images: [
    { id: "image", src: "linked.png", category: "Test", answer: "Test" }
  ] };
  const nested = path.join(subdirectory, "pack.json");
  fs.writeFileSync(nested, JSON.stringify(images));
  assert.match(spawnSync(process.execPath, [path.resolve(__dirname, "validate-content.mjs"), schemaFiles["stained-glass"], nested],
    { encoding: "utf8" }).stderr, /outside the config directory/);
  fs.writeFileSync(nested, JSON.stringify({ ...images, images: [{ ...images.images[0], src: "absent.png" }] }));
  assert.match(spawnSync(process.execPath, [path.resolve(__dirname, "validate-content.mjs"), schemaFiles["stained-glass"], nested],
    { encoding: "utf8" }).stderr, /Missing image absent\.png: put it in the same folder as the config/);
});
