// Copyright (C) 2026 Pelagic Games
const test = require("node:test");
const assert = require("node:assert/strict");
const glass = require("./glass.js");

test("seeded constellations retain sites as detail increases and produce a bounded Voronoi partition", () => {
  const points = glass.sites(80, 60, 40, 42);
  assert.deepEqual(points.slice(0, 12), glass.sites(80, 60, 12, 42));
  assert.notDeepEqual(points, glass.sites(80, 60, 40, 43));
  const cells = glass.voronoi(80, 60, points);
  let area = 0;
  for (const cell of cells) {
    assert.ok(cell.polygon.length >= 3);
    assert.ok(cell.polygon.every(([x, y]) => x >= -1e-8 && y >= -1e-8 && x <= 80 + 1e-8 && y <= 60 + 1e-8));
    for (let i = 0; i < cell.polygon.length; i += 1) {
      const p = cell.polygon[i], q = cell.polygon[(i + 1) % cell.polygon.length];
      area += (p[0] * q[1] - q[0] * p[1]) / 2;
    }
  }
  assert.ok(Math.abs(area - 4800) < 1e-6);
});

test("OKLab conversion round-trips and perceptual averages differ from RGB averages", () => {
  for (const rgb of [[0, 0, 0], [255, 255, 255], [255, 0, 0], [0, 255, 0], [0, 0, 255], [60, 100, 170]]) {
    assert.deepEqual(glass.labToRgb(glass.rgbToLab(rgb)), rgb);
  }
  const red = glass.rgbToLab([255, 0, 0]), blue = glass.rgbToLab([0, 0, 255]);
  const average = glass.labToRgb(red.map((v, i) => (v + blue[i]) / 2));
  assert.notDeepEqual(average, [128, 0, 128]);
  assert.ok(average[1] > 0);
});

test("point, area and arclength-boundary/point colours use their distinct samples", () => {
  const data = new Uint8ClampedArray(4 * 4 * 4);
  for (let i = 0; i < 16; i += 1) data.set([0, 0, 255, 255], i * 4);
  data.set([255, 0, 0, 255], (1 * 4 + 1) * 4);
  const image = glass.preparePixels({ width: 4, height: 4, data });
  const [result] = glass.colours(image, [{ point: [1.5, 1.5], polygon: [[0, 0], [4, 0], [4, 4], [0, 4]] }]);
  assert.deepEqual(result.point, [255, 0, 0]);
  const red = glass.rgbToLab([255, 0, 0]), blue = glass.rgbToLab([0, 0, 255]);
  assert.deepEqual(result.region, glass.labToRgb(red.map((v, i) => (v + blue[i] * 15) / 16)));
  assert.deepEqual(result.boundary, glass.labToRgb(red.map((v, i) => (v + blue[i]) / 2)));
  assert.equal(result.pixels, 16);
  const cells = [{ point: [1.5, 1.5], polygon: [[0, 0], [4, 0], [4, 4], [0, 4]] }];
  for (const mode of glass.modes) {
    const [single] = glass.colours(image, cells, [mode]);
    assert.deepEqual(single[mode], result[mode]);
    assert.ok(glass.modes.filter((other) => other !== mode).every((other) => !(other in single)));
  }
});

test("all pixels are assigned exactly once, including diagonal and image-edge panes", () => {
  const data = new Uint8ClampedArray(80 * 60 * 4).fill(255);
  const image = glass.preparePixels({ width: 80, height: 60, data });
  for (const count of [40, 2048]) {
    const cells = glass.voronoi(80, 60, glass.sites(80, 60, count, 21));
    assert.equal(cells.length, count);
    const colours = glass.colours(image, cells);
    assert.equal(colours.reduce((sum, cell) => sum + cell.pixels, 0), 4800);
    assert.ok(colours.every((cell) => glass.modes.every((mode) => cell[mode].every((v) => v === 255))));
  }
});
