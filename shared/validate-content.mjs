// Copyright (C) 2026 Pelagic Games
// Game-agnostic offline pack validator: applies a game's content-schema.json, including its strict-only rules.
import fs from "node:fs/promises";
import path from "node:path";
import packs from "./content-packs.js";
import search from "./answer-input.js";

async function readJson(file, limit, label) {
  const stat = await fs.stat(file);
  if (!stat.isFile() || stat.size > limit) throw new Error(`${label} must be a regular JSON file no larger than ${limit} bytes.`);
  return JSON.parse(await fs.readFile(file, "utf8"));
}
async function validate(schemaFile, file) {
  const schema = await readJson(schemaFile, 256 * 1024, "The schema");
  packs.register(schema);
  const config = await readJson(file, packs.maxConfig, "The config");
  const { game } = schema;
  if (config?.game !== game) throw new Error(`This schema is for ${game} packs, but the config says "${String(config?.game).slice(0, 40)}".`);
  const { refs } = packs.inspect(config, game, { strict: true, normalize: search.normalize });
  const directory = await fs.realpath(path.dirname(file));
  let total = 0, remote = 0;
  for (const ref of refs) {
    if (/^https:/i.test(ref)) { packs.publicUrl(ref); remote += 1; continue; }
    const asset = await fs.realpath(path.join(directory, ref)).catch((error) => {
      if (error.code === "ENOENT") throw new Error(`Missing image ${ref}: put it in the same folder as the config (${directory}).`);
      throw error;
    });
    if (path.dirname(asset) !== directory) throw new Error(`Image resolves outside the config directory: ${ref}`);
    const stat = await fs.stat(asset);
    total += stat.size;
    if (!stat.isFile() || stat.size > packs.maxAsset || total > packs.maxTotal) throw new Error(`Image or pack size exceeded: ${ref}`);
    packs.imageInfo(await fs.readFile(asset));
  }
  console.log(`Valid: ${config.name} (${game}). Local images: ${total} bytes. Remote references: ${remote}.`);
  console.log("No URLs were fetched. Browser loading also checks image decoding, pixel limits and CORS. This is not a malware or copyright scanner.");
}
if (process.argv.length !== 4) {
  console.error("Usage: node shared/validate-content.mjs <game>/content-schema.json /path/to/pack.json");
  process.exitCode = 1;
} else {
  try { await validate(path.resolve(process.argv[2]), path.resolve(process.argv[3])); }
  catch (error) { console.error(`Invalid pack: ${error.message}`); process.exitCode = 1; }
}
