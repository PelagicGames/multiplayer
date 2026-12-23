<!-- Copyright (C) 2026 Pelagic Games -->

# Make your own game

Use your own questions, photographs or maps, or material you have permission to
use **and share with the other players**. Loading a pack does not grant copyright
or redistribution rights. The downloadable templates contain only original
example text; supply your own pictures.

## 1. Download and populate a template

Save a template using the game's **Download template** link (or save one below).
Edit it in a plain-text editor and save valid UTF-8 JSON, not a JavaScript file.
Keep the `version` and `game` fields unchanged and give the pack a `name`.

| Game | Template | What to fill in |
| --- | --- | --- |
| Anti-Affinity | [Question template](../anti-affinity/custom-template.json) | Question `id`, `prompt`, and 2-32 distinct text `options` |
| Stained Glass | [Image template](../stained-glass/custom-template.json) | Image `id`, `src`, `category`, `answer`, optional `aliases` and `credit` |
| Mapominoes | [Image-map template](../mapominoes/custom-template.json) | Region names, neighbours and marker positions, plus a map image |
| Mapominoes | [GeoJSON template](../mapominoes/geojson-template.json) | Region names/neighbours and Polygon/MultiPolygon outlines; no picture required |

Use distinct short IDs containing letters, digits, hyphens or underscores.
Do not add HTML, scripts or executable code: all names, questions and credits
are plain text. Unknown config fields are rejected.

### Mapominoes

Each region has an `id`, `name`, optional text `aliases`, and `borders` listing
neighbouring region IDs. Borders are reciprocal: if A lists B, B must list A.
You define permitted crossings in this graph; they are not inferred from the
picture or outlines. Make the graph large enough for the intended player count.

For an image map, replace `island.png` with your own PNG/JPEG/WebP file name.
Each region's `position` is `[x,y]`, measured from the picture's top-left corner:
`[0,0]` is top-left, `[1,1]` is bottom-right, and `[0.5,0.5]` is the centre.
The result screen stretches the picture to its map viewport and overlays the
region markers, route and legal choices. A roughly 2:1 image looks best.
Players type/select region names as usual; image maps do not require tracing
clickable region boundaries.

For a GeoJSON map, supply one feature per region. Its `properties.code` must
match the region's `id`. Coordinates are `[longitude,latitude]`; close each
ring by repeating its first point. For the D3 renderer, exterior rings run
clockwise and holes anticlockwise (reverse standard RFC 7946 winding when
exporting). These are geographic outlines, not pixel coordinates.

### Stained Glass

Each image is one question. The answer shortlist contains the answers and
aliases in that image's category. Put related subjects together in the same
category; a category with one answer makes the question trivial.
Names and aliases should be unambiguous within each category.

The host can instead choose **Built-in** and tick the desired categories under
**Categories for the next game**. Select at least one category with ready images.
Custom and built-in sets are alternatives, not mixed together. The host chooses
for everyone, and the same categories apply to every player's game.

## 2. Choose how players receive it

### Transfer file: no public hosting needed

1. Keep the JSON and its pictures together on your computer. Reference pictures
   by simple file name, e.g. `"src": "garden.jpg"` (no folders or `file://` URLs).
2. In Anti-Affinity or online Mapominoes, create a lobby first. In Stained Glass,
   use **Next game settings**; in solo/local Mapominoes use the setup screen.
3. Select **Custom: Transfer file**. Use the file picker to select **one JSON
   and all of its referenced images together**, then **Load selected content**.
4. Invite players normally. The browser sends the config and included images
   over the encrypted WebRTC game connections, directly or through TURN.
   The application backend does not receive, store or unpack the files.
5. Wait for content synchronization before starting. Later joiners receive the
   same pack; a new host retains it after host transfer.

Images referenced by public HTTPS URLs in a transferred config are fetched
by each player's browser instead of transferred. Use local image file names
when you want all image bytes included.

### File URL: only the config is shared

1. Host the JSON and any images at public **HTTPS** URLs.
2. Every image `src` must be a complete HTTPS URL, not a relative path, local
   file, IP literal, localhost or private-network hostname.
3. The host must allow browser requests from the game site using CORS, e.g.
   `Access-Control-Allow-Origin: https://pelagicgames.github.io` (or `*` for
   genuinely public files). This applies to both JSON and images.
4. Use direct file URLs, not a web page showing a picture. Login/cookie-protected
   links and redirecting links are not supported. Requests omit credentials
   and referrer information.
5. Select **Custom: File URL**, paste the config URL, then
   **Load selected content**. The host shares the validated config; joining
   browsers fetch its images from the included URLs. The config URL itself
   does not need to be sent to each player.

Test links from another device without signing in. The browser can reject
obviously local URLs but cannot prove a domain resolves publicly for every
player, or guarantee its future availability. Image hosts see each player's
network requests. Use file transfer for content you do not want publicly hosted.

### Limits and errors

- Config: at most **2 MiB**; Anti-Affinity: 1-1,000 questions.
- Images/regions: at most **500** entries.
- Images: static **PNG, JPEG or WebP only**, at most **4 MiB each**, **16 MiB per
  pack**, **16 million pixels per image** and **8,192 pixels per side**.
  Header dimensions are checked before decoding. SVG/HTML and animated PNG/WebP
  are not accepted.
- GeoJSON: at most 50,000 coordinate pairs; bounded polygons/rings.
- Peer transfers use small acknowledged chunks with progress reporting and
  timeouts, rather than one large game message. Failed synchronization blocks
  starting/host transfer until the affected player reconnects or is removed.

Both host and recipients validate packs. Errors are displayed; invalid packs
are not installed. Keep all tabs open. Packs live only in browser memory:
reloads lose them, so save your originals separately.
Only change content between games; doing so clears the previous result.

## 3. Optional stronger local check

Download and extract the repository using GitHub's **Code -> Download ZIP**, or
use a local clone. Install Node.js 18 or newer (prefer current LTS). From the
repository's top folder, pass the game's schema and your config:

```sh
node shared/validate-content.mjs anti-affinity/content-schema.json /path/to/pack.json
node shared/validate-content.mjs stained-glass/content-schema.json /path/to/pack.json
node shared/validate-content.mjs mapominoes/content-schema.json /path/to/pack.json
```

Keep local images beside that config. The image templates name example pictures
(`garden.jpg`, `beach.jpg`, `island.png`) that are not supplied: replace them with
your own, or the validator reports them missing. No npm installation is required.
Each game's `content-schema.json` declares its pack format as data; the browser
and this validator both apply it. The validator also runs the schema's stricter
rules: ambiguous search names/aliases, duplicate questions/options, map graph
connectivity and GeoJSON ring area/winding. It also checks local asset
signatures/header dimensions/sizes and filesystem escape
through symlinks. It reads local files only, fetches no URLs and writes nothing.
A disconnected map is rejected by this stricter checker even though the browser
permits it, since disconnected islands can be intentional.

The browser additionally decodes pictures and checks their pixel counts.
Neither validator is a malware scanner, a complete GeoJSON topology checker,
a proof of universal URL accessibility, or a copyright checker. Keep browsers
up to date and only play with people/content you trust. Custom answers can be
inspected by participants; packs are not an anti-cheating mechanism.

## Optional passwords for room-code games

Open the game with `?relay`. When creating a room, tick
**Require a password to join** and enter 8-128 characters. Give players both
the room code/invite link and the password; the password is **not** put in the
link. They enter it alongside the room code. It stays in effect through host
transfer. Existing authenticated session resumes do not need to repeat it.

Manual invite/answer games remain unchanged and do not have room passwords.
Passwords cannot be changed within an existing room: create a fresh room.
The updated signaling backend must be deployed before using this feature;
the new client refuses to claim protection if the backend does not confirm it.
