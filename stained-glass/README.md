<!-- Copyright (C) 2026 Pelagic Games -->

# Stained Glass

Recognise famous images and familiar subjects as random Voronoi panes become progressively more
detailed. Online multiplayer uses one device per player, with two or more
players; solo runs entirely in the browser. There is no same-screen multiplayer.

Open [the game](./index.html).
There is no build step or dependency installation:

```sh
python3 -m http.server 8000 --bind 127.0.0.1
node --test stained-glass/game-rules.test.js stained-glass/glass.test.js stained-glass/renderer.test.js stained-glass/bank.test.js shared/answer-input.test.js shared/peer-room.test.js
```

Visit <http://localhost:8000/stained-glass/>. Static assets are hosted locally;
solo makes no external requests. Source images load on demand: **keep the local
web server running while playing or comparing images**. Leaving a page open
does not cache images that have not been used yet. There is no service
worker/offline installation or cross-refresh save.
Online connections require HTTPS or localhost with WebRTC support.

If image preparation fails, the error includes the source path and either
the HTTP status, a decode failure, or advice to restart the local web server.
Restart the server with the command above and reload the page before retrying.

## Custom image sets and category selection

Under **Next game settings**, tick any built-in categories or load a custom
image set using **Transfer file** or **File URL**. The host selects for all
players; custom and built-in sets are not mixed.
[Download the template](./custom-template.json) and follow the
[custom-content instructions](../shared/CUSTOM-CONTENT.md) for supplying images,
local validation, multiplayer sharing and optional `?relay` room passwords.
Solo custom packs can load external images; the no-external-requests description
above applies to built-in solo play.

## Tuning and comparison

Configure **1-50 rounds** and **2-120 seconds per stage**. Defaults are four
rounds and 15 seconds. The game always uses **pixel-at-the-point colouring**
and the ten fixed pane counts **16, 24, 40, 64, 100, 160, 256, 512, 1,024,
2,048**. The original follows as an **eleventh scored stage**.

The comparison demo is available directly at `stained-glass/compare.html`, but
is deliberately not linked from any other page. It uses the same complete,
opaque image bank as the game, with no separate named image copies.
It shows all bank images, all three algorithms
and the original side by side. Its **ten selectable resolution levels** use
**16, 24, 40, 64, 100, 160, 256, 512, 1,024 and 2,048 panes**. Choose a level directly
or step through with **Less detail / More detail**; the seed stays unchanged.
Generate a new seed to compare another constellation.
The demo retains all three colour algorithms for visual tuning. High-detail
levels take longer because polygon construction
grows roughly quadratically with the number of panes.
The same constellation and black leading are used in all three columns,
so only the colour-selection algorithm differs.

The renderer uses random uniformly distributed points and intersects the image
rectangle with each point's perpendicular-bisector half-planes to construct
an exact, bounded Voronoi diagram. Increasing detail adds points from the same
seeded sequence. Existing sites remain, but pane boundaries change.

Colour algorithms:

1. **Point:** the source pixel at the generating point.
2. **Region:** mean OKLab colour of all working-image pixels whose centres
   lie inside the polygon.
3. **Boundary + point:** mean OKLab colour along the polygon perimeter,
   then a 50:50 OKLab blend with the generating point's colour.

Pixels are converted from sRGB through linear RGB to
[OKLab](https://bottosson.github.io/posts/oklab/), a perceptual colour space.
Colour coordinates are averaged, converted back to sRGB, and gamut-clipped.
The region mean is an area average, not a single averaged RGB value.
Boundary samples are spaced at approximately one pixel, weighted by segment
length; image-rectangle edges are included. Transparent input pixels are
composited on white. A subpixel pane without a pixel centre uses its point colour.

For bounded browser cost, colour sampling uses an uncropped working image
scaled to at most 480 pixels on its longest side. All algorithms use that same
working image; the final original uses the locally stored source image.
This is an explicit sampling approximation, not an average of every pixel in
the full archival source. Computed frames and source pixels use bounded
eight-entry caches; the current round retains its ten prepared frames.

## Rules and scoring

Both solo and multiplayer reveal the next stage automatically at the configured
interval. Each stage, including the original, gets a full interval. All connected
players prepare every stage before the host starts the round clock.
Multiplayer then schedules a shared start one second in the future; the picture
stays hidden until that time. A round-trip clock exchange estimates the host's
clock offset. Subsequent reveals use those scheduled timestamps locally, not
the arrival time of the next snapshot. A 30-second preparation timeout stops
the game explicitly if a connected device never becomes ready.
Between rounds, the solo player or multiplayer host chooses **Next round**.

The category is shown above the image as a hint. Type the subject's title or a
supported alias, then choose from its **125-answer category pool** using the
shared [fuzzy-answer combobox](../shared/answer-input.js).
Matching folds case, accents and punctuation and permits bounded spelling
errors. Arrows navigate the shortlist, Enter chooses, and the Guess button
submits the selected answer. Similar titles remain distinct choices; select
the appropriate artist-qualified name when needed.
Wrong guesses cost nothing and can be retried.
Each player can score once per round. Everyone solving ends the round early.
Otherwise, the answer is revealed after the original stage expires.

For **L** total stages (including the original), zero-based stage **s**, and
correct-answer order **n** across the entire round:

```text
points = floor(1000 * (L - s) / (L * n))
```

With eleven stages, first-correct values are
**1000/909/818/727/636/545/454/363/272/181/90**. The next correct player gets
half the unrounded value of their own stage. A first answer at stage 1 gets
1000; a second answer at stage 2 gets **454**. Fractional points are rounded
down once, after both factors.
The correct-answer count never resets when detail increases or a scorer leaves.

Scores are based on **stage and order**, not elapsed milliseconds. The host's
receipt order resolves simultaneous submissions. A guess carrying a stale stage
is explicitly rejected rather than credited at an unseen lower-value stage.
The highest total after the configured rounds wins; ties share a rank.

## Online lobby and lifecycle

1. Enter a name and choose **Host online**.
2. Create one fresh invite per guest.
3. Each guest chooses **Join online**, pastes the invite, and sends their
   generated answer code back.
4. Accept each answer, then start once at least two players are connected.

Alternatively, open [Stained Glass in room-code mode](./index.html?relay).
The host shares one room code or invite link; each guest enters their name
and joins without exchanging an answer code. The shared signaling service
introduces players, and both modes use [PeerRoom](../shared/peer-room.js) for
direct gameplay.
The host owns scoring, reveal timing and snapshots. Everyone uses identical
opaque image IDs, seeds, fixed pane counts and point colouring. Clients reject
snapshots with a different bank version. Selected answer IDs and wrong-answer
feedback go only to the host and submitting player.

The final screen also serves as the lobby: change settings, add/remove players,
transfer host or restart with scores reset. New players cannot join an active
game; a disconnected player can reconnect from the same open tab using a fresh
invite and keep their identity and score. Disconnected players do not earn
automatic guesses; stages continue. Explicit departures retain past scores,
but withdraw the seat from future guesses. Fewer than two remaining multiplayer
seats stops the active game. A preparation failure stops the game with an error.

Host transfer is available only between games. Unexpected host loss does not
elect a successor: keep the tab open and reconnect to the existing host.
Leaving as host closes the room unless hosting was transferred first.
There is no player maximum configured; host/device resources impose limits.

The browser game is a **trusted-client prototype**, not cheat-resistant.
Question records use opaque asset names and salted answer tokens, not plaintext
titles, answer IDs, aliases or source URLs. The separate answer pool contains
all 625 categorised choices without marking which ones are questions. Active snapshots and
image accessibility labels do not disclose the answer. This obstructs casual
page-source lookup; it is **obfuscation, not encryption or authentication**.
A determined user can enumerate the pool against the token, recognise originals,
inspect the attribution records, or alter the host. Preventing that would
require trusted server-side answer validation. Public Google STUN
helps establish peer links. In room-code mode (`?relay`), a configured
[TURN server](../shared/README.md#coturn-fallback-on-azure) can carry gameplay
if a direct link fails. Manual invites use STUN only and restrictive networks
may not connect. Invites contain connection metadata; share privately.
Reloading loses the in-memory game and reconnect identity.

Seeded geometry is deterministic for the same source dimensions and settings.
Browser image decoding, resizing, colour management and canvas anti-aliasing
can still produce small pixel-level differences between platforms; this is
not a promise of byte-identical rasters. Network latency and suspended tabs
also prevent an exact same-millisecond reveal guarantee.

## Initial performance measurements

Measured in desktop VS Code's Chromium 150 / Electron 43 browser, using the
480 x 480 Blue Marble working image. These are local prototype measurements,
not a low-end-phone guarantee. Per-stage results below are medians of seven
fresh-seed runs after warming up, with source pixels already converted to OKLab.
The three colour kernels were timed separately inside the shared implementation;
instrumentation overhead and sub-millisecond timer precision make them approximate.

| Panes | Shared Voronoi geometry | Point sampling | Region averaging | Boundary + point sampling | Complete frame set, all 3 methods |
| ---: | ---: | ---: | ---: | ---: | ---: |
| 40 | 0.3 ms | <0.1 ms | 1.8 ms | 0.4 ms | 7.8 ms |
| 100 | 0.6 ms | <0.1 ms | 1.8 ms | 0.2 ms | 10.0 ms |
| 250 | 3.3 ms | <0.1 ms | 3.8 ms | 0.7 ms | 12.9 ms |
| 512 | 12.5 ms | 0.1 ms | 3.2 ms | 0.9 ms | 23.1 ms |

Colour conversion of a fresh 480 x 480 image took about **49 ms**. Fresh source
preparation (load/decode/resize/conversion) for three other images measured
**50-56 ms** locally. Once source pixels were cached, generating all four
then-default glass stages **and all three colour methods** took **34-52 ms**
across the five starter images (medians of five fresh-seed runs).
Complete frame-set times include polygon construction, all colouring modes,
canvas fills/strokes and a scheduling yield; individual kernel columns do not.

With Chromium's **4x CPU throttling**, a complete three-method frame set took
approximately **38/41/91/144 ms** at **40/100/250/512 panes**. Fresh OKLab
conversion took **205 ms** and all four default stages took **225 ms** with
the source already cached. CPU throttling is a stress test, not an emulation
of a particular phone, GPU or browser.

A three-tab, real-WebRTC localhost test, with one player's preparation
artificially delayed by 700 ms, produced byte-identical first and second
stage canvases in the same Chromium build. The shared scheduled reveals
were **5 ms** apart at the first stage and **4 ms** at the second.
This verifies local coordination, not cross-browser pixel identity or WAN latency.

Region averaging scans polygon rows and visits each working-image pixel once
across all panes; it does not compare every pixel against every generating point.
Its main cost therefore scales with working-image area, while this simple
half-plane Voronoi construction grows roughly quadratically with pane count.
The current game renders only point-sampled frames; the comparison demo renders
all three modes. Comparisons share geometry and converted source pixels.
Frames are generated before the round, not at the instant a timed reveal occurs.

Test representative phones and additional browsers before choosing production
limits. If preparation or long main-thread tasks are too costly there, a worker,
smaller working resolution or pre-generated assets remain options. Offline
pre-generation is not currently necessary for these measured desktop sizes.

## Image bank

The curated selection has five categories: **Works of art** (including paintings,
sculptures and named photographs), **Landmarks**, **Animals**, **Food & drink**,
and **Everyday objects**. Each has **125 choices: 25 question answers and
100 distinct same-category decoys**, giving **125 questions and 625 choices**.
Selection targets broadly familiar images and subjects, not specialist knowledge.
Animals, food and objects are identified by subject rather than a particular famous
photograph. Reference lists and editorial familiarity are not a measured
public-recognition ranking.

Only questions with documented reusable local images enter play. The menu and
[bank attribution](./BANK-ATTRIBUTION.md) show ready/pending counts.
[Bank provenance](./bank-provenance.json) records exact asset digests
and image-specific rights. All five original test subjects remain included.

Deploy the same published bank to all players.
Images are shuffled without replacement until the bank is exhausted; a refill
avoids immediately repeating the previous image when possible.
The album-cover and film/TV-poster proposals are retained in
[Proposed categories](./PROPOSED-CATEGORIES.md), outside the playable bank and
choice pool, until appropriate image permissions are available. Both underlying
work and reproduction rights matter; photographs of animals, food and objects
also require reusable licences. All playable images must be available on each device.

## Decorative artwork

The catalogue card and game header use a locally generated, 256-pixel
stained-glass landscape/window logo and four 192-pixel emoji illustrations:
apple, dog, sun and coffee. The logo has 768 Voronoi panes; each emoji has 1,024
point-coloured panes, keeping small illustrations recognisable.
Transparent PNGs preserve the silhouettes and work against the page backgrounds.
These are decorations, not question-bank assets.

The SVG illustrations are rasterised before point sampling and masked to
their original transparent silhouettes.
See [artwork attribution](./ATTRIBUTION.md) for the Twemoji CC BY 4.0 credits.

## Acknowledgements

GitHub Copilot assisted with development and testing.
See the [repository license](../LICENSE.md); source images retain their documented
public-domain or Creative Commons terms separately from the game's code license.
