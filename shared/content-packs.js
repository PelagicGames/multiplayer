// Copyright (C) 2026 Pelagic Games
((root) => {
  "use strict";
  const maxConfig = 2 * 1024 * 1024, maxAsset = 4 * 1024 * 1024, maxTotal = 16 * 1024 * 1024;
  const object = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
  const text = (v, max = 200) => typeof v === "string" && v.trim().length > 0 && v.length <= max;
  const id = (v) => typeof v === "string" && /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(v);
  const check = (condition, message) => { if (!condition) throw new Error(message); };
  const schemas = new Map(), loading = new Map();
  function keys(value, allowed) {
    check(object(value) && Object.keys(value).every((key) => allowed.includes(key)), `Unexpected fields; allowed: ${allowed.join(", ")}.`);
  }
  function publicUrl(value) {
    check(typeof value === "string" && value.length <= 2048, "Use a public HTTPS URL.");
    let url;
    try { url = new URL(value); } catch { throw new Error("Use an absolute public HTTPS URL, not a local file URL."); }
    const host = url.hostname.toLowerCase();
    check(url.protocol === "https:" && !url.username && !url.password && !url.hash
      && !host.includes(":") && !/^[\d.]+$/.test(host)
      && host.includes(".") && !["localhost", "local", "internal", "test", "invalid"].some((suffix) =>
        host === suffix || host.endsWith(`.${suffix}`)),
    "Use a public HTTPS hostname without credentials, fragments, IP literals or local hostnames.");
    return url.href;
  }
  function assetRef(value) {
    check(text(value, 2048), "Each image needs a file name or public HTTPS URL.");
    if (/^https:/i.test(value)) { publicUrl(value); return; }
    check(/^[A-Za-z0-9][A-Za-z0-9_.-]{0,120}\.(png|jpe?g|webp)$/i.test(value) && !value.includes(".."),
      "Local image references must be simple PNG, JPEG or WebP file names, without folders.");
  }
  // Interprets a game's declarative content-schema.json. Schemas are data only; nothing in them is executed.
  const nodeTypes = {
    text: ["max"], number: ["min", "max"], const: ["value"], asset: [], "id-ref": ["records", "notSelf"],
    array: ["min", "max", "items", "distinct"], object: ["fields"], records: ["min", "max", "fields"],
    variant: ["on", "variants"], geojson: ["records", "key", "maxPoints", "maxPolygons", "maxRings", "maxRingPoints"]
  };
  const ruleTypes = {
    reciprocal: ["records", "field"], "required-when": ["when", "records", "field"],
    "unique-names": ["records", "names", "within", "groupBy"], connected: ["records", "field"], winding: ["field", "exterior"]
  };
  function checkSchema(schema) {
    const fail = (where) => { throw new Error(`Invalid content schema at ${where}.`); };
    const node = (n, where, depth = 0) => {
      if (depth > 12 || !object(n) || !Object.hasOwn(nodeTypes, n.type)) fail(where);
      if (!Object.keys(n).every((k) => ["type", "optional", "help", ...nodeTypes[n.type]].includes(k))) fail(where);
      if (n.items) node(n.items, `${where}.items`, depth + 1);
      if (n.fields) {
        if (!object(n.fields)) fail(where);
        for (const [k, v] of Object.entries(n.fields)) node(v, `${where}.${k}`, depth + 1);
      }
      if (n.type === "variant") {
        if (typeof n.on !== "string" || !object(n.variants)) fail(where);
        for (const [k, v] of Object.entries(n.variants)) node(v, `${where}.${k}`, depth + 1);
      }
    };
    if (!object(schema) || schema.schemaVersion !== 1 || typeof schema.game !== "string"
      || !Object.keys(schema).every((k) => ["$comment", "schemaVersion", "game", "fields", "rules"].includes(k))) fail("top level");
    node({ type: "object", fields: schema.fields }, "fields");
    if (!Array.isArray(schema.rules ?? [])) fail("rules");
    (schema.rules ?? []).forEach((r, i) => {
      if (!object(r) || !Object.hasOwn(ruleTypes, r.rule)
        || !Object.keys(r).every((k) => ["rule", "strict", "message", ...ruleTypes[r.rule]].includes(k))) fail(`rules[${i}]`);
    });
    return schema;
  }
  function register(schema) { schemas.set(checkSchema(schema).game, schema); }
  async function load(game) {
    if (schemas.has(game)) return;
    if (!loading.has(game)) {
      loading.set(game, (async () => {
        const response = await fetch("./content-schema.json", { cache: "no-cache", credentials: "same-origin" });
        check(response.ok, "Could not load this game's content schema. Reload the page and try again.");
        const schema = await response.json();
        check(schema?.game === game, "This page's content schema is for a different game.");
        register(schema);
      })().finally(() => loading.delete(game)));
    }
    await loading.get(game);
  }
  const at = (path, message) => new Error(`${path || "Config"}: ${message}`);
  function walk(value, n, path, ctx) {
    const fail = (message) => { throw at(path, n.help ? `${message} ${n.help}` : message); };
    switch (n.type) {
      case "text": if (!text(value, n.max ?? 200)) fail(`enter text of at most ${n.max ?? 200} characters.`); break;
      case "number":
        if (!Number.isFinite(value) || value < (n.min ?? -Infinity) || value > (n.max ?? Infinity)) fail(`use a number from ${n.min} to ${n.max}.`);
        break;
      case "const": if (value !== n.value) fail(`use ${JSON.stringify(n.value)}.`); break;
      case "asset":
        try { assetRef(value); } catch (error) { fail(error.message); }
        ctx.refs.add(value);
        break;
      case "id-ref":
        if (!ctx.ids(n.records).has(value)) fail(`use the id of an existing entry in ${n.records}.`);
        if (n.notSelf && value === ctx.record?.id) fail("an entry cannot refer to itself.");
        break;
      case "array": {
        const min = n.min ?? 0, max = n.max ?? 1000;
        if (!Array.isArray(value) || value.length < min || value.length > max) fail(`use ${min}-${max} entries.`);
        if (n.distinct && new Set(value).size !== value.length) fail("entries must be distinct.");
        value.forEach((v, i) => walk(v, n.items, `${path}[${i}]`, ctx));
        break;
      }
      case "records": {
        const min = n.min ?? 1, max = n.max ?? 1000;
        if (!Array.isArray(value) || value.length < min || value.length > max) fail(`use ${min}-${max} entries.`);
        if (!value.every((v) => object(v) && id(v.id)) || new Set(value.map((v) => v.id)).size !== value.length) {
          fail("each entry needs a unique id of letters and digits (hyphens and underscores allowed, 64 characters at most).");
        }
        value.forEach((v) => walk(v, { type: "object", fields: { id: { type: "const", value: v.id }, ...n.fields } },
          `${path}[${v.id}]`, { ...ctx, record: v }));
        break;
      }
      case "object": {
        if (!object(value)) fail("must be an object.");
        const allowed = Object.keys(n.fields);
        const extra = Object.keys(value).find((k) => !allowed.includes(k));
        if (extra !== undefined) fail(`unexpected field "${extra.slice(0, 40)}"; allowed: ${allowed.join(", ")}.`);
        for (const [k, field] of Object.entries(n.fields)) {
          if (value[k] === undefined) { if (!field.optional) fail(`missing required field "${k}".`); }
          else walk(value[k], field, path ? `${path}.${k}` : k, ctx);
        }
        break;
      }
      case "variant":
        if (!object(value) || !Object.hasOwn(n.variants, value[n.on])) fail(`set "${n.on}" to one of: ${Object.keys(n.variants).join(", ")}.`);
        walk(value, n.variants[value[n.on]], path, ctx);
        break;
      case "geojson": geojson(value, n, path, ctx, fail); break;
    }
  }
  function geojson(value, n, path, ctx, fail) {
    const ids = ctx.ids(n.records), key = n.key ?? "code", seen = new Set();
    if (!object(value) || Object.keys(value).some((k) => !["type", "features"].includes(k)) || value.type !== "FeatureCollection"
      || !Array.isArray(value.features) || value.features.length !== ids.size) {
      fail(`use a GeoJSON FeatureCollection with one feature per ${n.records} entry.`);
    }
    let points = 0;
    value.features.forEach((feature, i) => {
      const where = `${path}.features[${i}]`;
      const g = feature?.geometry;
      if (!object(feature) || feature.type !== "Feature" || !object(feature.properties) || !object(g)
        || Object.keys(feature).some((k) => !["type", "properties", "geometry"].includes(k))
        || Object.keys(feature.properties).some((k) => k !== key) || Object.keys(g).some((k) => !["type", "coordinates"].includes(k))
        || !ids.has(feature.properties[key]) || seen.has(feature.properties[key])) {
        throw at(where, `each feature needs a distinct properties.${key} matching an id in ${n.records}, and Polygon/MultiPolygon geometry.`);
      }
      seen.add(feature.properties[key]);
      if (!["Polygon", "MultiPolygon"].includes(g.type) || !Array.isArray(g.coordinates)) throw at(where, "only Polygon and MultiPolygon geometry is supported.");
      const polygons = g.type === "Polygon" ? [g.coordinates] : g.coordinates;
      if (polygons.length < 1 || polygons.length > (n.maxPolygons ?? 100)) throw at(where, `use 1-${n.maxPolygons ?? 100} polygons.`);
      polygons.forEach((polygon) => {
        if (!Array.isArray(polygon) || polygon.length < 1 || polygon.length > (n.maxRings ?? 20)) throw at(where, "invalid polygon rings.");
        polygon.forEach((ring) => {
          if (!Array.isArray(ring) || ring.length < 4 || ring.length > (n.maxRingPoints ?? 10000)) {
            throw at(where, `each ring needs 4-${n.maxRingPoints ?? 10000} coordinate pairs.`);
          }
          points += ring.length;
          if (points > (n.maxPoints ?? 50000) || !ring.every((p) => Array.isArray(p) && p.length === 2 && p.every(Number.isFinite)
            && Math.abs(p[0]) <= 180 && Math.abs(p[1]) <= 90) || ring[0][0] !== ring.at(-1)[0] || ring[0][1] !== ring.at(-1)[1]) {
            throw at(where, `invalid, unclosed or oversized geographic ring (at most ${n.maxPoints ?? 50000} points in total).`);
          }
        });
      });
    });
  }
  const pathValue = (config, dotted) => dotted.split(".").reduce((v, k) => (object(v) ? v[k] : undefined), config);
  const nameList = (record, names) => names.flatMap((k) => record[k] === undefined ? [] : [record[k]].flat());
  function applyRule(config, r, normalize) {
    const fail = (message) => { throw new Error(r.message || message); };
    const list = config[r.records];
    if (r.rule !== "winding") check(Array.isArray(list) && list.length > 0, `Invalid content schema rule: ${r.rule} needs records "${r.records}".`);
    if (r.rule === "reciprocal") {
      const byId = new Map(list.map((v) => [v.id, v]));
      for (const v of list) for (const other of v[r.field] ?? []) {
        if (!byId.get(other)?.[r.field]?.includes(v.id)) fail(`${r.records}[${v.id}].${r.field}: links must be reciprocal; if A lists B, B must list A.`);
      }
    } else if (r.rule === "required-when") {
      if (pathValue(config, r.when.field) !== r.when.equals) return;
      const missing = list.find((v) => v[r.field] === undefined);
      if (missing) fail(`${r.records}[${missing.id}]: "${r.field}" is required when ${r.when.field} is ${JSON.stringify(r.when.equals)}.`);
    } else if (r.rule === "unique-names") {
      const groups = new Map();
      for (const v of list) {
        const group = r.within === "record" ? v.id : r.groupBy ? v[r.groupBy] : "";
        if (!groups.has(group)) groups.set(group, new Map());
        const seen = r.within === "record" ? new Map() : groups.get(group);
        for (const name of nameList(v, r.names)) {
          const key = normalize(name);
          if (!key) fail(`${r.records}[${v.id}]: name has no searchable letters or digits: ${name}`);
          if (seen.has(key) && (r.within === "record" || seen.get(key) !== v.id)) fail(`${r.records}[${v.id}]: ambiguous name or alias: ${name}`);
          seen.set(key, v.id);
        }
      }
    } else if (r.rule === "connected") {
      const byId = new Map(list.map((v) => [v.id, v])), seen = new Set(), pending = [list[0].id];
      while (pending.length) {
        const next = pending.pop();
        if (seen.has(next)) continue;
        seen.add(next);
        pending.push(...(byId.get(next)[r.field] ?? []));
      }
      if (seen.size !== list.length) fail(`${r.records}: some entries are not connected through ${r.field}.`);
    } else if (r.rule === "winding") {
      const value = pathValue(config, r.field);
      if (value?.type !== "FeatureCollection") return;
      const clockwise = r.exterior === "clockwise";
      for (const feature of value.features) {
        const polygons = feature.geometry.type === "Polygon" ? [feature.geometry.coordinates] : feature.geometry.coordinates;
        for (const polygon of polygons) for (const [index, ring] of polygon.entries()) {
          const area = ring.slice(1).reduce((sum, p, i) => sum + ring[i][0] * p[1] - p[0] * ring[i][1], 0);
          if (!Number.isFinite(area) || area === 0 || ((index === 0) === clockwise ? area > 0 : area < 0)) {
            fail(`${r.field}: feature ${Object.values(feature.properties)[0]} needs nonzero ${clockwise ? "clockwise" : "anticlockwise"} exterior rings and opposite-direction holes.`);
          }
        }
      }
    }
  }
  function inspect(config, game, { strict = false, normalize } = {}) {
    check(object(config) && config.version === 1 && config.game === game && text(config.name, 100),
      `Use a version 1 ${game} JSON pack with a name.`);
    check(JSON.stringify(config).length <= maxConfig, "The JSON config exceeds 2 MiB.");
    check(schemas.has(game), "No content schema is loaded for this game.");
    const schema = schemas.get(game), cache = new Map();
    const ctx = { refs: new Set(), ids: (name) => {
      if (!cache.has(name)) cache.set(name, new Set(Array.isArray(config[name]) ? config[name].map((v) => v?.id) : []));
      return cache.get(name);
    } };
    const fields = { version: { type: "const", value: 1 }, game: { type: "const", value: game }, name: { type: "text", max: 100 }, ...schema.fields };
    walk(config, { type: "object", fields }, "", ctx);
    for (const r of schema.rules ?? []) if (!r.strict || strict) applyRule(config, r, normalize);
    return { config, refs: [...ctx.refs] };
  }
  const validate = (config, game, options) => inspect(config, game, options).config;
  const refs = (config) => inspect(config, config.game).refs;
  function imageType(bytes) {
    if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg";
    if ([137, 80, 78, 71, 13, 10, 26, 10].every((v, i) => bytes[i] === v)) return "image/png";
    if (String.fromCharCode(...bytes.slice(0, 4)) === "RIFF" && String.fromCharCode(...bytes.slice(8, 12)) === "WEBP") return "image/webp";
    throw new Error("Only PNG, JPEG and WebP image bytes are allowed; SVG and HTML are not supported.");
  }
  function imageInfo(bytes) {
    const type = imageType(bytes), view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const tag = (offset) => String.fromCharCode(...bytes.slice(offset, offset + 4));
    let width = 0, height = 0;
    if (type === "image/png") {
      check(bytes.length >= 33 && tag(12) === "IHDR", "Invalid PNG header.");
      width = view.getUint32(16);
      height = view.getUint32(20);
      for (let offset = 8; offset + 12 <= bytes.length;) {
        const length = view.getUint32(offset);
        check(offset + length + 12 <= bytes.length, "Truncated PNG chunk.");
        check(tag(offset + 4) !== "acTL", "Animated PNG is not supported.");
        if (tag(offset + 4) === "IDAT") break;
        offset += length + 12;
      }
    } else if (type === "image/webp") {
      check(bytes.length >= 25, "Invalid WebP header.");
      const uint24 = (n) => bytes[n] | bytes[n + 1] << 8 | bytes[n + 2] << 16;
      if (tag(12) === "VP8X") {
        check(bytes.length >= 30, "Invalid extended WebP header.");
        check(!(bytes[20] & 2), "Animated WebP is not supported.");
        width = uint24(24) + 1;
        height = uint24(27) + 1;
      } else if (tag(12) === "VP8L" && bytes[20] === 0x2f) {
        width = 1 + ((bytes[21] | bytes[22] << 8) & 0x3fff);
        height = 1 + ((bytes[22] >> 6 | bytes[23] << 2 | bytes[24] << 10) & 0x3fff);
      } else if (tag(12) === "VP8 " && bytes[23] === 0x9d && bytes[24] === 1 && bytes[25] === 0x2a) {
        check(bytes.length >= 30, "Invalid lossy WebP header.");
        width = view.getUint16(26, true) & 0x3fff;
        height = view.getUint16(28, true) & 0x3fff;
      }
    } else {
      for (let offset = 2; offset + 4 <= bytes.length;) {
        check(bytes[offset] === 0xff, "Invalid JPEG marker.");
        while (bytes[offset] === 0xff) offset += 1;
        const marker = bytes[offset++];
        if (marker === 0xda || marker === 0xd9) break;
        if (marker === 1 || (marker >= 0xd0 && marker <= 0xd7)) continue;
        check(offset + 2 <= bytes.length, "Truncated JPEG header.");
        const length = view.getUint16(offset);
        check(length >= 2 && offset + length <= bytes.length, "Truncated JPEG segment.");
        if ([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf].includes(marker)) {
          check(length >= 7, "Invalid JPEG frame.");
          height = view.getUint16(offset + 3);
          width = view.getUint16(offset + 5);
          break;
        }
        offset += length;
      }
    }
    check(width > 0 && height > 0 && width <= 8192 && height <= 8192 && width * height <= 16000000,
      "Image headers must describe at most 16 million pixels and at most 8192 pixels per side.");
    return { type, width, height };
  }
  async function fetchBytes(value, limit) {
    const url = publicUrl(value);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 20000);
    try {
      const response = await fetch(url, { signal: controller.signal, credentials: "omit", referrerPolicy: "no-referrer", redirect: "error" });
      check(response.ok && response.body, `Could not download ${url}: HTTP ${response.status}.`);
      const reader = response.body.getReader(), chunks = [];
      let size = 0;
      while (true) {
        const { done, value: chunk } = await reader.read();
        if (done) break;
        size += chunk.length;
        if (size > limit) { await reader.cancel(); throw new Error(`Download exceeds ${limit} bytes.`); }
        chunks.push(chunk);
      }
      const result = new Uint8Array(size);
      let offset = 0;
      for (const chunk of chunks) { result.set(chunk, offset); offset += chunk.length; }
      return result;
    } finally { clearTimeout(timer); }
  }
  async function fromUrl(url, game) {
    await load(game);
    const bytes = await fetchBytes(url, maxConfig);
    const config = validate(JSON.parse(new TextDecoder().decode(bytes)), game);
    refs(config).forEach(publicUrl);
    return { config, assets: [] };
  }
  async function fromFiles(files, game) {
    await load(game);
    const list = [...files], configs = list.filter((f) => /\.json$/i.test(f.name));
    check(configs.length === 1 && configs[0].size <= maxConfig, "Select exactly one JSON config (at most 2 MiB), together with its images.");
    const config = validate(JSON.parse(await configs[0].text()), game), assets = [];
    check(list.length <= 501 && new Set(list.map((f) => f.name)).size === list.length, "Too many files or duplicate file names.");
    let total = 0;
    for (const ref of refs(config)) {
      if (/^https:/i.test(ref)) continue;
      const file = list.find((f) => f.name === ref);
      check(file && file.size <= maxAsset, `Select ${ref}; each image must be at most 4 MiB.`);
      total += file.size;
      check(total <= maxTotal, "Selected images exceed the 16 MiB pack limit.");
      const bytes = new Uint8Array(await file.arrayBuffer());
      imageInfo(bytes);
      let binary = "";
      for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
      assets.push({ name: ref, data: btoa(binary) });
    }
    check(list.every((f) => f === configs[0] || assets.some((a) => a.name === f.name)), "Remove files not referenced by the config.");
    return { config, assets };
  }
  async function prepare(pack, game) {
    if (pack === null) return { config: null, resolve: (value) => value, dispose() {} };
    keys(pack, ["config", "assets"]);
    await load(game);
    const config = validate(pack.config, game), references = refs(config);
    check(Array.isArray(pack.assets) && pack.assets.length <= 500, "Invalid pack assets.");
    pack.assets.forEach((asset) => {
      keys(asset, ["name", "data"]);
      check(references.includes(asset.name) && !/^https:/i.test(asset.name)
        && typeof asset.data === "string" && asset.data.length <= Math.ceil(maxAsset / 3) * 4, "Unexpected or oversized pack asset.");
    });
    const urls = new Map(), created = [];
    let total = 0;
    const deadline = Date.now() + 90000;
    try {
      for (const ref of references) {
        check(Date.now() < deadline, "Preparing the image pack timed out; use fewer or smaller images.");
        let bytes;
        if (/^https:/i.test(ref)) bytes = await fetchBytes(ref, maxAsset);
        else {
          const matches = pack.assets.filter((a) => object(a) && a.name === ref);
          check(matches.length === 1 && typeof matches[0].data === "string" && matches[0].data.length <= Math.ceil(maxAsset / 3) * 4,
            `Missing or oversized image: ${ref}.`);
          const binary = atob(matches[0].data);
          bytes = Uint8Array.from(binary, (c) => c.charCodeAt(0));
        }
        total += bytes.length;
        check(bytes.length <= maxAsset && total <= maxTotal, "Images exceed the 4 MiB/image or 16 MiB/pack limit.");
        const { type } = imageInfo(bytes);
        const url = URL.createObjectURL(new Blob([bytes], { type }));
        created.push(url);
        const image = new Image();
        image.src = url;
        let timer;
        try {
          await Promise.race([image.decode(), new Promise((resolve, reject) => {
            timer = setTimeout(() => reject(new Error("Image decoding timed out.")), 10000);
          })]);
        } finally { clearTimeout(timer); }
        check(image.naturalWidth > 0 && image.naturalHeight > 0
          && image.naturalWidth * image.naturalHeight <= 16000000, "Images must contain at most 16 million pixels.");
        urls.set(ref, url);
      }
      check(pack.assets.every((a) => object(a) && references.includes(a.name) && !/^https:/i.test(a.name))
        && new Set(pack.assets.map((a) => a.name)).size === pack.assets.length, "Unexpected or duplicate pack assets.");
      return { config, resolve: (ref) => urls.get(ref), dispose: () => created.forEach((url) => URL.revokeObjectURL(url)) };
    } catch (error) { created.forEach((url) => URL.revokeObjectURL(url)); throw error; }
  }
  const api = { validate, refs, inspect, register, load, publicUrl, imageType, imageInfo, fromFiles, fromUrl, prepare, maxConfig, maxAsset, maxTotal,
  };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.ContentPacks = api;
})(globalThis);
