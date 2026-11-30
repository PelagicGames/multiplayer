<!-- Copyright (C) 2026 Pelagic Games -->

# Stained Glass image sources

The image bank is stored locally; gameplay and the direct-access comparison do not hotlink third-party
images. The downloaded versions are 960-pixel-wide Wikimedia Commons thumbnails.
Stained-glass versions are generated locally in the browser, not by an image
generation service. The original aspect ratios are preserved.

| Local asset | Work / photographer | Source and rights |
| --- | --- | --- |
| [Mona Lisa](./assets/questions/5f223c31ba0a477eb7cbe5e5f959d822cbfc46081b19b96498cbd5601d9ac81d.jpg) | Leonardo da Vinci, *Mona Lisa*, c. 1503-1519; C2RMF reproduction, retouched by Dcoetzee | [Commons source](https://commons.wikimedia.org/wiki/File:Mona_Lisa,_by_Leonardo_da_Vinci,_from_C2RMF_retouched.jpg): PD-Art / Public Domain Mark; retouching released into the public domain. |
| [The Starry Night](./assets/questions/70ddc5f0b95875823ddf261ad749b0faaaa5405b5cfcfdd803628c28da847137.jpg) | Vincent van Gogh, *The Starry Night*, 1889; Google Art Project reproduction | [Commons source](https://commons.wikimedia.org/wiki/File:Van_Gogh_-_Starry_Night_-_Google_Art_Project.jpg): PD-Art / Public Domain Mark. |
| [The Great Wave](./assets/questions/7a3276c40bc60c2eefb061bf81ae682b6cc82e13df70413fa0cf457b95e53649.jpg) | *The Great Wave off Kanagawa*, after Katsushika Hokusai, c. 1831 | [Commons source](https://commons.wikimedia.org/wiki/File:The_Great_Wave_off_Kanagawa.jpg): PD-Art / Public Domain Mark. Commons identifies this particular print as by unknown Japanese copyists after Hokusai. |
| [Earth (The Blue Marble)](./assets/questions/16eaa54446f761a80ee8de604107b66432a1e6b489aa99d4777dc92765fae80a.jpg) | NASA / Apollo 17 crew, *The Blue Marble*, 7 December 1972, AS17-148-22727 | [Commons source](https://commons.wikimedia.org/wiki/File:The_Earth_seen_from_Apollo_17.jpg): PD-USGov-NASA, U.S. government work. |
| [Statue of Liberty](./assets/questions/a60d97676663d44c9102823725e5d9943cb2d0ebd5aacfea88d34ea8ca005bae.jpg) | National Park Service Digital Image Archives; Statue of Liberty National Monument, STLI2258 | [Commons source](https://commons.wikimedia.org/wiki/File:Statue_of_Liberty_National_Monument_STLI2258.jpg): PD-USGov-NPS, U.S. government work. The sculpture by Frederic Auguste Bartholdi was dedicated in 1886. |

These five original subjects are retained in the same 125-question bank as the
other artworks, landmarks, animals, food and objects.
See [complete bank credits](./BANK-ATTRIBUTION.md).

The underlying historical artworks are public domain. Commons treats faithful
two-dimensional reproductions as public domain in the United States; see its
[jurisdiction-specific reuse guidance](https://commons.wikimedia.org/wiki/Commons:Reuse_of_PD-Art_photographs).
NASA/NPS public-domain statements concern U.S. government works, not every
image found on their websites. No endorsement by NASA, NPS, museums, artists
or Wikimedia is implied.

No modern album covers, film posters or TV promotional artwork are bundled.
The proposals are retained in [Proposed categories](./PROPOSED-CATEGORIES.md).
Any additions need an explicit rights review, including photographic rights
for sculptures and landmarks where applicable.

## Algorithm reference

Perceptual colour conversion follows Bjorn Ottosson's
[OKLab description and conversion matrices](https://bottosson.github.io/posts/oklab/).
Voronoi polygons use perpendicular-bisector clipping; no third-party
rendering code or library is bundled.

## Decorative emoji artwork

Apple (`1f34e`), dog (`1f415`), sun (`2600`) and coffee (`2615`) are based on
[Twemoji 14.0.2](https://github.com/twitter/twemoji/tree/v14.0.2) graphics by
Twitter, Inc. and other contributors, licensed under
[Creative Commons Attribution 4.0 International](https://creativecommons.org/licenses/by/4.0/).
Unmodified source SVGs and the [full graphics license](./assets/twemoji/LICENSE-GRAPHICS)
are stored locally. The apple was downloaded from that upstream release;
the other three were copied from the repository's existing Twemoji assets.

The PNGs are adaptations: SVGs are rasterised at 192 pixels, recoloured into
1,024 point-sampled Voronoi panes, given dark leading and masked to their original
transparent silhouettes. These adaptations retain CC BY 4.0, independently of
the game's code license. The 768-pane landscape/window logo is original artwork
by Pelagic Games.
