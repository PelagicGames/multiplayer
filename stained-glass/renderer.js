// Copyright (C) 2026 Pelagic Games
(() => {
  "use strict";
  const glass = window.StainedGlass;
  const sources = new Map(), frames = new Map();
  const sourceKey = (id) => `${id}:${window.StainedGlassImages.find((image) => image.id === id)?.src}`;

  async function load(id) {
    const cacheKey = sourceKey(id);
    if (sources.has(cacheKey)) return sources.get(cacheKey);
    const entry = window.StainedGlassImages.find((image) => image.id === id);
    if (!entry) throw new Error("Unknown source image.");
    const title = entry.title || "mystery image";
    let response;
    try { response = await fetch(entry.src); }
    catch (cause) {
      throw new Error(`Could not fetch ${title} (${entry.src}). Keep the local web server running and reload the page.`, { cause });
    }
    if (!response.ok) throw new Error(`Could not load ${title} (${entry.src}): HTTP ${response.status}. Check the asset path.`);
    const image = new Image();
    const url = URL.createObjectURL(await response.blob());
    image.src = url;
    try { await image.decode(); }
    catch (cause) { throw new Error(`Could not decode ${title} (${entry.src}). Check that the asset is a valid image.`, { cause }); }
    finally { URL.revokeObjectURL(url); }
    const scale = Math.min(1, 480 / Math.max(image.naturalWidth, image.naturalHeight));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
    const context = canvas.getContext("2d", { willReadFrequently: true });
    if (!context) throw new Error("Canvas rendering is unavailable.");
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    const pixels = glass.preparePixels(context.getImageData(0, 0, canvas.width, canvas.height));
    const result = { image, pixels };
    if (sources.size >= 8) sources.delete(sources.keys().next().value);
    sources.set(cacheKey, result);
    return result;
  }

  async function panes(id, count, seed, requestedModes = glass.modes) {
    const key = `${sourceKey(id)}:${count}:${seed}:${requestedModes.join(",")}`;
    if (frames.has(key)) return frames.get(key);
    const { pixels } = await load(id);
    await new Promise((resolve) => setTimeout(resolve, 0));
    const cells = glass.voronoi(pixels.width, pixels.height, glass.sites(pixels.width, pixels.height, count, seed));
    const colours = glass.colours(pixels, cells, requestedModes);
    const result = {};
    for (const mode of requestedModes) {
      const canvas = document.createElement("canvas");
      canvas.width = pixels.width;
      canvas.height = pixels.height;
      const context = canvas.getContext("2d");
      if (!context) throw new Error("Canvas rendering is unavailable.");
      context.fillStyle = "#263441";
      context.fillRect(0, 0, canvas.width, canvas.height);
      context.lineWidth = 1.2;
      context.lineJoin = "round";
      context.strokeStyle = "#263441";
      cells.forEach(({ polygon }, index) => {
        context.beginPath();
        polygon.forEach(([x, y], i) => { if (i === 0) context.moveTo(x, y); else context.lineTo(x, y); });
        context.closePath();
        context.fillStyle = `rgb(${colours[index][mode].join(",")})`;
        context.fill();
        context.stroke();
      });
      result[mode] = canvas;
    }
    if (frames.size >= 8) frames.delete(frames.keys().next().value);
    frames.set(key, result);
    return result;
  }

  async function prepare(view) {
    const result = [];
    for (const count of view.settings.panes) {
      result.push((await panes(view.imageId, count, view.seed, [view.settings.mode]))[view.settings.mode]);
    }
    const { image } = await load(view.imageId);
    result.push(image);
    return result;
  }

  function draw(target, source) {
    target.width = source.naturalWidth || source.width;
    target.height = source.naturalHeight || source.height;
    const context = target.getContext("2d");
    if (!context) throw new Error("Canvas rendering is unavailable.");
    context.drawImage(source, 0, 0);
  }

  window.StainedGlassRenderer = { load, panes, prepare, draw, clear() { sources.clear(); frames.clear(); } };
})();
