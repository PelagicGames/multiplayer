<!-- Copyright (C) 2026 Pelagic Games -->

# Multiplayer

This is a generic repository for multiplayer game prototypes.

## Games

- **[Mapominoes](./mapominoes/README.md)**: a country-chain memory game.
  Play with two to eight people on one device, connect online with WebRTC,
  or build a chain on your own. World countries and ten alternative maps
  are included.
- **[Anti-Affinity](./anti-affinity/README.md)**: an online-only preference game
  for three or more players. Choose differently from the crowd to preserve
  your score, with shared questions, private votes, and manual WebRTC connections.

## Shared networking

See [shared/README.md](./shared/README.md) for the standalone room-code signaling
service, localhost test page, and deployment/access-control guidance.
The games still use manual WebRTC codes; signaling integration is future work.

## Acknowledgements

GitHub Copilot assisted with development and testing of the games in this repository.
Anti-Affinity and its catalogue card use CC BY 4.0 Twemoji graphics;
see [visual attribution](./anti-affinity/ATTRIBUTION.md#emoji-illustrations).

## License

See [LICENSE.md](./LICENSE.md) and the `ATTRIBUTION.md` files in subdirectories.
