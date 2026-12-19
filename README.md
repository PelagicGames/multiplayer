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
- **[Stained Glass](./stained-glass/README.md)**: recognise famous images and familiar subjects through
  ten fixed point-coloured Voronoi levels and the original. Select fuzzy-matched
  answers from 125 choices in each of five curated categories. Only rights-cleared
  question images enter play. Play online with two or more
  players or solo locally.

## Shared networking

See [shared/README.md](./shared/README.md) for the standalone room-code signaling
service, localhost test page, and deployment/access-control guidance, including
step-by-step Azure App Service setup. The games use manual WebRTC codes by
default. Anti-Affinity, Stained Glass and Mapominoes can also use room codes
through the service by opening their online game pages with `?relay`.

## Acknowledgements

GitHub Copilot assisted with development and testing of the games in this repository.
Anti-Affinity and its catalogue card use CC BY 4.0 Twemoji graphics;
see [visual attribution](./anti-affinity/ATTRIBUTION.md#emoji-illustrations).
Stained Glass uses a rights-cleared question bank;
see [bank attribution](./stained-glass/BANK-ATTRIBUTION.md) and
[demo image attribution](./stained-glass/ATTRIBUTION.md).

## License

See [LICENSE.md](./LICENSE.md) and the `ATTRIBUTION.md` files in subdirectories.
