// Copyright (C) 2026 Pelagic Games
const test = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const fs = require("node:fs");

function renderer({ fetchImage, decode = async () => {} }) {
  const revoked = [];
  const context = vm.createContext({
    window: { StainedGlass: { preparePixels: (pixels) => pixels },
      StainedGlassImages: [{ id: "test", title: "Test image", src: "./assets/test.jpg" }] },
    fetch: fetchImage,
    Image: class {
      naturalWidth = 10;
      naturalHeight = 20;
      decode = decode;
    },
    URL: { createObjectURL: () => "blob:test", revokeObjectURL: (url) => revoked.push(url) },
    document: { createElement: () => ({ getContext: () => ({
      drawImage() {}, getImageData: () => ({ width: 10, height: 20, data: new Uint8ClampedArray(800) })
    }) }) }
  });
  vm.runInContext(fs.readFileSync(require.resolve("./renderer.js"), "utf8"), context);
  return { api: context.window.StainedGlassRenderer, revoked };
}

test("unreachable server errors retain the source and actionable advice; failed loads can be retried", async () => {
  let requests = 0;
  const { api } = renderer({ fetchImage: async () => {
    if (++requests === 1) throw new Error("Failed to fetch");
    return { ok: true, blob: async () => ({}) };
  } });
  await assert.rejects(api.load("test"), /Test image.*assets\/test\.jpg.*local web server running/);
  const source = await api.load("test");
  assert.equal(await api.load("test"), source);
  assert.equal(requests, 2);
});

test("missing assets report their HTTP status rather than a generic preparation failure", async () => {
  const { api } = renderer({ fetchImage: async () => ({ ok: false, status: 404 }) });
  await assert.rejects(api.load("test"), /Test image.*assets\/test\.jpg.*HTTP 404/);
});

test("decode failures name the source and release the temporary object URL", async () => {
  const { api, revoked } = renderer({
    fetchImage: async () => ({ ok: true, blob: async () => ({}) }),
    decode: async () => { throw new Error("Invalid JPEG"); }
  });
  await assert.rejects(api.load("test"), /Could not decode Test image.*valid image/);
  assert.deepEqual(revoked, ["blob:test"]);
});
