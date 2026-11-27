<!-- Copyright (C) 2026 Pelagic Games -->

# Multiplayer

Little games for lovely company, by Pelagic Games.

## Games

- **[Mapominoes](./mapominoes/README.md)**: a country-chain memory game.
  Play with two to eight people on one device, connect online with WebRTC,
  or build a chain on your own. World countries and ten alternative maps
  are included.

## Running locally

The catalogue and games are static HTML, CSS, and JavaScript. No build step
is required. From the repository root, serve the site with Python 3:

```sh
python3 -m http.server 8000 --bind 127.0.0.1
```

Open <http://localhost:8000/>. Manual-code online play does not need an
application server. The experimental room-code mode uses the included
signaling server:

```sh
node mapominoes/signaling-server.js
```

See the [Mapominoes documentation](./mapominoes/README.md#online-multiplayer)
for connection setup, network limitations, and deployment guidance.

## Tests

With Node.js 18+:

```sh
npm --prefix mapominoes test
```

The tests do not require installing the map-generation development tools.
See [Mapominoes](./mapominoes/README.md#alternative-maps) to regenerate assets.

## Repository history

Mapominoes was extracted from
[PelagicGames/puzzles](https://github.com/PelagicGames/puzzles) using
`git filter-repo`, retaining `mapominoes/`, `LICENSE.md`, `.gitignore`, and
`.gitattributes`. Relevant commits retain their authors, dates, and messages;
commit hashes changed during filtering. The game remains in its original
subdirectory to preserve asset URLs and server paths.

The original puzzles repository was left unchanged during this migration.

## License

See [LICENSE.md](./LICENSE.md) and the
[Mapominoes asset attribution](./mapominoes/ATTRIBUTION.md).
