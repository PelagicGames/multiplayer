// Copyright (C) 2026 Pelagic Games
((root) => {
  "use strict";
  const modes = ["point", "region", "boundary"];

  function randomGenerator(seed) {
    if (!Number.isInteger(seed) || seed < 0 || seed > 0xffffffff) throw new Error("Invalid glass seed.");
    let state = seed;
    return () => {
      state = (state + 0x6d2b79f5) >>> 0;
      let value = Math.imul(state ^ (state >>> 15), state | 1);
      value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
      return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
    };
  }

  function sites(width, height, count, seed) {
    if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width < 1 || height < 1
      || !Number.isSafeInteger(count) || count < 2 || count > 2048) throw new Error("Invalid glass dimensions or pane count.");
    const random = randomGenerator(seed);
    const points = [];
    while (points.length < count) {
      const point = [random() * width, random() * height];
      if (!points.some(([x, y]) => x === point[0] && y === point[1])) points.push(point);
    }
    return points;
  }

  function clip(polygon, a, b, c) {
    const result = [];
    for (let i = 0; i < polygon.length; i += 1) {
      const p = polygon[i], q = polygon[(i + 1) % polygon.length];
      const dp = a * p[0] + b * p[1] - c;
      const dq = a * q[0] + b * q[1] - c;
      if (dp <= 0) result.push(p);
      if ((dp <= 0) !== (dq <= 0)) {
        const t = dp / (dp - dq);
        result.push([p[0] + t * (q[0] - p[0]), p[1] + t * (q[1] - p[1])]);
      }
    }
    return result;
  }

  function voronoi(width, height, points) {
    return points.map((point, index) => {
      let polygon = [[0, 0], [width, 0], [width, height], [0, height]];
      for (let j = 0; j < points.length && polygon.length; j += 1) {
        if (j === index) continue;
        const other = points[j];
        const a = other[0] - point[0], b = other[1] - point[1];
        const c = (other[0] ** 2 + other[1] ** 2 - point[0] ** 2 - point[1] ** 2) / 2;
        polygon = clip(polygon, a, b, c);
      }
      return { point, polygon };
    });
  }

  function rgbToLab(rgb) {
    const [r, g, b] = rgb.map((value) => {
      const v = value / 255;
      return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
    });
    const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
    const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
    const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
    return [0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
      1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
      0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s];
  }

  function labToRgb([L, a, b]) {
    const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
    const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
    const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
    return [4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
      -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
      -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s].map((value) => {
      const v = value <= 0.0031308 ? value * 12.92 : 1.055 * value ** (1 / 2.4) - 0.055;
      return Math.round(Math.min(1, Math.max(0, v)) * 255);
    });
  }

  function preparePixels({ width, height, data }) {
    if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width < 1 || height < 1
      || data.length !== width * height * 4) throw new Error("Invalid image pixels.");
    const lab = new Float32Array(width * height * 3);
    for (let i = 0; i < width * height; i += 1) {
      const alpha = data[i * 4 + 3] / 255;
      const rgb = [0, 1, 2].map((channel) => data[i * 4 + channel] * alpha + 255 * (1 - alpha));
      lab.set(rgbToLab(rgb), i * 3);
    }
    return { width, height, data, lab };
  }

  function sample(image, x, y) {
    const ix = Math.max(0, Math.min(image.width - 1, Math.floor(x)));
    const iy = Math.max(0, Math.min(image.height - 1, Math.floor(y)));
    const index = (iy * image.width + ix) * 3;
    return [image.lab[index], image.lab[index + 1], image.lab[index + 2]];
  }

  function colours(image, cells, requestedModes = modes) {
    const regionNeeded = requestedModes.includes("region"), boundaryNeeded = requestedModes.includes("boundary");
    return cells.map(({ point, polygon }) => {
      const centre = sample(image, ...point);
      const sum = [0, 0, 0], edgeSum = [0, 0, 0];
      let pixels = 0, edgePixels = 0;
      const firstY = Math.max(0, Math.ceil(Math.min(...polygon.map((p) => p[1])) - 0.5));
      const lastY = Math.min(image.height, Math.ceil(Math.max(...polygon.map((p) => p[1])) - 0.5));
      // Half-open scan lines assign each working-image pixel to exactly one pane.
      for (let y = firstY; regionNeeded && y < lastY; y += 1) {
        const intersections = [];
        for (let i = 0; i < polygon.length; i += 1) {
          const p = polygon[i], q = polygon[(i + 1) % polygon.length], row = y + 0.5;
          if ((p[1] <= row && q[1] > row) || (q[1] <= row && p[1] > row)) {
            intersections.push(p[0] + (row - p[1]) * (q[0] - p[0]) / (q[1] - p[1]));
          }
        }
        if (intersections.length < 2) continue;
        const left = Math.max(0, Math.ceil(Math.min(...intersections) - 0.5));
        const right = Math.min(image.width, Math.ceil(Math.max(...intersections) - 0.5));
        for (let x = left; x < right; x += 1) {
          const index = (y * image.width + x) * 3;
          for (let channel = 0; channel < 3; channel += 1) sum[channel] += image.lab[index + channel];
          pixels += 1;
        }
      }
      for (let i = 0; boundaryNeeded && i < polygon.length; i += 1) {
        const p = polygon[i], q = polygon[(i + 1) % polygon.length];
        const length = Math.hypot(q[0] - p[0], q[1] - p[1]);
        const steps = Math.ceil(length);
        for (let j = 0; j < steps; j += 1) {
          const t = (j + 0.5) / steps;
          const value = sample(image, p[0] + t * (q[0] - p[0]), p[1] + t * (q[1] - p[1]));
          const weight = length / steps;
          value.forEach((v, channel) => { edgeSum[channel] += v * weight; });
          edgePixels += weight;
        }
      }
      // A subpixel region may contain no pixel centre at the working resolution.
      const region = pixels ? sum.map((v) => v / pixels) : centre;
      const boundary = edgePixels ? edgeSum.map((v, channel) => (v / edgePixels + centre[channel]) / 2) : centre;
      const x = Math.min(image.width - 1, Math.floor(point[0]));
      const y = Math.min(image.height - 1, Math.floor(point[1]));
      const offset = (y * image.width + x) * 4;
      const alpha = image.data[offset + 3] / 255;
      const result = { pixels };
      if (requestedModes.includes("point")) {
        result.point = [0, 1, 2].map((channel) => Math.round(image.data[offset + channel] * alpha + 255 * (1 - alpha)));
      }
      if (regionNeeded) result.region = labToRgb(region);
      if (boundaryNeeded) result.boundary = labToRgb(boundary);
      return result;
    });
  }

  const api = { modes, randomGenerator, sites, voronoi, rgbToLab, labToRgb, preparePixels, colours };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.StainedGlass = api;
})(typeof window === "undefined" ? globalThis : window);
