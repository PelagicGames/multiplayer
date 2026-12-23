<!-- Copyright (C) 2026 Pelagic Games -->

# Shared multiplayer networking

The reusable [peer-room.js](./peer-room.js), [peer-ice.js](./peer-ice.js) and
[connection-codes.js](./connection-codes.js) support manual WebRTC connections.
Load the codec and ICE helper before the room transport. Applications supply
their own game IDs, membership rules and state callbacks; shared utilities
do not import application code or contain application-specific names.

[answer-input.js](./answer-input.js) provides `window.AnswerSearch`: accent and
punctuation folding, bounded edit-distance search and a reusable accessible
combobox. Search records have `{ name, aliases }` plus any application-owned
identity fields. `search(records, query, limit)` returns `{ item, alias, score }`.
The `AnswerInput` controller takes `input`, `list`, `getItems`, `onChange` and
`onSelect` callbacks. It owns shortlist rendering, arrow/Enter/Escape handling,
pointer selection and accessible expansion state; applications own submission
and validation. `clear()` resets selection without emitting an edit callback.

The new [signaling-server.js](./signaling-server.js) is a **standalone Socket.IO
signaling service** with room codes, WebSocket transport and HTTP long-polling
fallback. Applications opt into this service separately from manual connections.

[relay-room.js](./relay-room.js) (`window.RelayRoom`) connects a `PeerRoom` to
that service: the host offers a WebRTC link to each relay member, so
players type a room code instead of exchanging invite/answer codes. WebRTC
prefers a direct path and can fall back to a separately configured TURN server.
`RelayRoom.fromPage({ room, onChange,
onError })` returns `null` unless the page URL contains `?relay`; the service
address comes from [relay-config.js](./relay-config.js). On loopback pages only,
`?relay=http://127.0.0.1:8766` overrides it for local testing. While a member's
tab stays open, the host re-offers automatically after a dropped link, including
after a host transfer. The PeerRoom game ID is also the signaling game ID.
See [Azure App Service step by step](#azure-app-service-step-by-step).

## Try it locally

Requires Node.js 18.2 or later and npm. For a new checkout:

```sh
npm --prefix shared ci
npm --prefix shared run dev
```

Open <http://127.0.0.1:8766/> in two or more tabs:

1. Choose the same game ID in each tab. The example defaults are `example-a` and
   `example-b`; configure your own IDs with `SIGNAL_GAMES`.
2. Create a room in one tab and join its eight-character code in the others.
3. Wait for "Direct WebRTC data channel opened", then send a direct ping.
4. Disconnect and reconnect a tab to resume its existing identity, or leave
   explicitly to revoke its session.
5. Leave with the creator. Remaining members still own usable room memberships;
   another tab can join without the creator.
6. Select "HTTP long-polling only" to test the fallback transport. Attempting to
   join the same code under a different game ID should fail.

The [diagnostic page](./signaling-demo.html) automatically negotiates a small
WebRTC mesh. Its ping messages travel directly between browsers, not through
the signaling service. It has no configured STUN/TURN servers: this is a local
connectivity test, not a guarantee of connectivity across different networks.
Resume credentials stay in page memory; refreshing the page requires a new join.
Peer departures may produce data-channel transport errors in Events without
closing the room or breaking other members' signaling connections.

Development mode binds only to loopback, generates fresh ephemeral admission
keys, and exposes a **local-only, unprotected** `/dev/ticket` issuer and demo.
Never publish it through a reverse proxy or tunnel. It refuses configured
production admission keys. Stop with Ctrl+C.

The service does not serve the games. To test a relay-enabled game, run the
service with that game's ID and serve the repository separately; local game
origins on port 8000 are allowed in development mode:

```sh
SIGNAL_GAMES=anti-affinity-v1 npm --prefix shared run dev
python3 -m http.server 8000   # in another terminal, from the repository root
```

Open
<http://localhost:8000/anti-affinity/index.html?relay=http://127.0.0.1:8766>
in three tabs: host in one, then join the displayed room code in the others.
Each IP address may hold five rooms at once, so close old test tabs.

```sh
npm --prefix shared test
```

Tests use real Socket.IO clients over ephemeral loopback ports, with a controlled
application clock for expiry tests. No external service is needed.

## What the service does and does not relay

It forwards bounded **WebRTC data-channel SDP offers and answers** between
authenticated members of one game-scoped room. It does not accept arbitrary
gameplay messages, host game state, store an SDP inbox, or relay media.

**Signaling is not TURN.** Across restrictive NATs/firewalls, signaling may
succeed while the game waits for a WebRTC connection. Configure the optional
[coturn fallback](#coturn-fallback-on-azure) to carry encrypted WebRTC traffic
when a direct connection is unavailable.

Rooms belong to the server, not a designated creator. Members may negotiate
connections with any connected member of their room. This makes future game
host replacement possible, but it does **not** elect an application host or
recover game state. Each game will still need those rules and recovery logic.
The demo mesh is not a recommendation for large games' network topology.

All rooms, sessions, limits and consumed-ticket records are **in memory**.
Restarting the process loses them; clients must create/join fresh rooms.

## coturn fallback on Azure

Keep the Socket.IO service on App Service. Run coturn on a separate Linux VM
with a static public IPv4 address and a DNS name (for example `turn.example.com`).
App Service's HTTPS endpoint is not a TURN listener and cannot expose coturn's
UDP relay ports.

1. Install your Linux distribution's `coturn` package. Set the VM's Azure NSG
   and OS firewall to allow **3478/UDP** and **443/TCP**, plus the
   **49152–49251/UDP** relay range from the internet. Restrict SSH to an
   administrator's IP. Use a publicly trusted TLS certificate for the TURN DNS
   name; configure certificate renewal and make the key readable only by the
   coturn service and its administrators.
2. Configure `/etc/turnserver.conf` on the VM. Substitute the DNS name,
   certificate paths, and Azure public/private IP addresses. Generate a separate
   random secret (for example with `openssl rand -hex 32`) and enter it where
   indicated. Keep the populated config outside the repository and readable
   only by the service and its administrators.

   ```ini
   listening-ip=<vm-private-ip>
   relay-ip=<vm-private-ip>
   external-ip=<vm-public-ip>/<vm-private-ip>
   listening-port=3478
   tls-listening-port=443
   min-port=49152
   max-port=49251
   realm=turn.example.com
   cert=<full-chain-pem-path>
   pkey=<private-key-pem-path>
   use-auth-secret
   static-auth-secret=<generated-secret>
   no-cli
   no-dtls
   no-tcp-relay
   no-multicast-peers
   denied-peer-ip=0.0.0.0-0.255.255.255
   denied-peer-ip=10.0.0.0-10.255.255.255
   denied-peer-ip=100.64.0.0-100.127.255.255
   denied-peer-ip=127.0.0.0-127.255.255.255
   denied-peer-ip=168.63.129.16-168.63.129.16
   denied-peer-ip=169.254.0.0-169.254.255.255
   denied-peer-ip=172.16.0.0-172.31.255.255
   denied-peer-ip=192.168.0.0-192.168.255.255
   user-quota=8
   total-quota=80
   ```

   Also deny any other internal address ranges reachable by the VM. Enable and
   start coturn; confirm it can bind TLS port 443 under its service account and
   monitor allocations and bandwidth. `no-tcp-relay` disables TCP **peer relay
   endpoints**, not the browser-to-coturn TLS listener.
3. Redeploy the signaling service with this version of the code. In its App
   Service settings, set `SIGNAL_TURN_URLS` to
   `turn:turn.example.com:3478?transport=udp,turns:turn.example.com:443?transport=tcp`
   and `SIGNAL_TURN_SECRET` to the same secret used by coturn. Restart the
   signaling service and reload the game pages. Leave both settings unset to
   retain STUN-only behavior.
4. Open a game with `?relay`. Switch Wi-Fi off on the phone and test both
   directions: host on cellular and join from Wi-Fi, then host on Wi-Fi and
   join from cellular. In each case verify a game action reaches the other
   player. Check coturn's traffic counters or the browser's WebRTC diagnostics
   for a **selected** ICE candidate pair of type `relay` on a restrictive
   network. An allocation alone doesn't show that TURN carried gameplay;
   a `host` or `srflx` pair can still win when a direct connection works.

Only admitted members receive TURN credentials, privately on their signaling
socket. Credentials expire after 24 hours and heartbeats refresh them for
future connections. The coturn secret is never sent to browsers. Because
public room admission is anonymous, apply TURN limits separately and don't
log these credentials or raw SDP.

## Room and session lifecycle

| Setting | Default |
| --- | --- |
| Application heartbeat interval | 20 seconds |
| Session lease without a valid application request | 90 seconds |
| Room without meaningful activity | 30 minutes |
| Empty room's reconnect/join grace | 2 minutes |
| Recipient signal acknowledgement timeout | 5 seconds |
| Expiry maintenance interval | 1 second |

Clients send acknowledged `heartbeat` requests. Engine.IO also has transport
ping/pong handling, but those automatic pings **do not renew the application
lease or room activity**.

Creation, successful new joins, valid signaling requests and explicit `activity`
requests renew room activity. Heartbeats and resume attempts do not. Future
games should report real lobby/game interactions through `activity`, not send it
on an automatic timer.

Disconnected members retain their identity for the remainder of their session
lease. Resuming replaces an older connection for that identity. When no members
are connected, the room enters its two-minute grace period. The **90-second
session lease still limits identity resumption**; after it expires, a new
authorized join can use the code while the room remains available.

Explicit `leave` revokes that member's session immediately. The room remains
available to other members, or enters empty-room grace. Session/room cleanup
runs periodically; admission also checks expiry, and expired rooms cannot be
revived by a late activity request.

## Preventing unauthorized third-party use

**An Origin/CORS allowlist is not authentication.** It discourages unwanted
browser pages, but a native client can omit or forge Origin. Likewise, a secret
embedded in a public static game is not secret.

The chosen policy is **IP-based limits, monitoring and an operator-maintained
blocklist, without CAPTCHA or accounts**. Per-user identity is deferred.
People sharing a public IP share its allowance; changing IPs can evade an
IP-based ban. This bounds anonymous use rather than proving which browser code
someone is running.

Production admission therefore requires a short-lived, **single-use,
game-scoped HMAC-signed JWT ticket**:

1. A trusted backend authenticates or otherwise authorizes the player and
   requested game/action. For anonymous admission, apply the block policy and
   issuer-side request quotas; no login or CAPTCHA is required.
2. That backend issues a `create` ticket or a `join` ticket bound to a specific
   game ID and room code, normally valid for 120 seconds.
3. The browser sends the ticket in Socket.IO's `auth` object, not a URL.
4. The signaling service verifies the signature/scope/expiry and consumes it
   once. It returns a private bearer resume token for that membership.

**The built-in anonymous issuer is opt-in.** With
`SIGNAL_PUBLIC_TICKETS=true`, `POST /ticket` accepts
`{ gameId, action, roomCode? }` from allowed browser origins and returns
`{ ticket }`. Each request counts against the per-IP handshake limit and
respects the blocklist and blocked games; `join` tickets require an existing
room. This authorizes nobody in particular: it only applies the same IP-based
policy before admission. Fully anonymous public games cannot prove that a
client is your original website. Replace it with your own trusted issuer if you
later add accounts or stronger checks.

The issuer can use [signaling-auth.js](./signaling-auth.js). For example, inside
an already-protected backend endpoint, **after** authorization:

```js
const { createAdmissionTicket } = require("./shared/signaling-auth.js");
const keys = JSON.parse(process.env.SIGNAL_ADMISSION_KEYS);

// These values must come from your server's authorization decision, not unchecked input.
const ticket = createAdmissionTicket({
  key: keys[authorizedGameId],
  gameId: authorizedGameId,
  action: authorizedAction,       // "create" or "join"
  roomCode: authorizedRoomCode,   // undefined for create
  ttlSeconds: 120
});
```

Each game's signing key must contain at least 32 bytes; generate a fresh random
key, do not use a human password. Store keys in a secret manager or protected
server environment, share them only with the trusted issuer, and never commit
them or put them in a browser bundle. Rotate a compromised key and restart the
service to discard its existing sessions.

Resume tokens are bearer credentials scoped to one room/game. Keep them private;
sharing a room code is not the same as sharing a session token. Tickets/resume
tokens are not included in public membership broadcasts or rejection logs.
Do not enable proxy/application logging of authentication bodies or raw SDP.

### Abuse limits and isolation

| Scope | Default limits |
| --- | --- |
| Global | 100 rooms, 1,000 sessions, 2,000 Socket.IO transport connections; 1,200 connection attempts and 6,000 application messages per minute |
| Each game | 50 rooms, 500 sessions, 3,000 application messages per minute |
| Each IP, across games | 5 created rooms, 20 leased sessions, 40 transport connections; 60 connection attempts and 600 application messages per minute |
| Each room/session | 256 sessions per room; 120 application messages per session per minute |

Development ticket requests also consume the IP and global connection-attempt
allowances. Message budgets include malformed payloads, missing acknowledgements
and unknown events from admitted sessions. Limits use one-minute windows.

Disconnected session leases still count toward session limits. Room quotas stay
charged to their **creator's IP until expiry**, even after the creator leaves,
so creating/leaving rooms cannot evade the quota. This is accounting, not room
ownership: other members can still use the room. A resumed session moving to a
different IP must fit that IP's session quota.

SDP is limited to 50,000 bytes, transport payloads to 64 KiB, and outstanding
signal deliveries to 128 globally/eight per recipient. Admission replay records
and tracked IPs are capped at 10,000 entries each. Saturated limits return errors,
not unbounded queues. A room code is random, not an authorization credential.

One service is reasonable for games under the same owner/trust boundary.
Game-specific keys, room namespaces and quotas provide logical isolation, **not
CPU/process isolation or protection from all denial-of-service attacks**.
Global limits can still be exhausted by other authorized games. Use external
edge rate limits, monitoring, issuer policy and appropriate global/per-game
budgets. For stronger isolation, run separate containers/services with distinct
keys, resource limits and OS identities, even on the same VM. A public TURN
service needs its own limits as well.

### Local blocklist and ad hoc revocation

Create a private JSON file **outside the repository/static web root**, for example:

```json
{
  "blockedIps": ["192.0.2.45", "2001:db8::123"],
  "blockedGames": []
}
```

These are documentation-only example addresses. Use actual offending source
IPs from your private logs when operating the service. Entries are exact IP
addresses, not CIDR ranges; equivalent IPv6 spellings and IPv4-mapped IPv6
addresses are normalized. `blockedGames` accepts configured game IDs.

Set `SIGNAL_BLOCKLIST_FILE` to the file's absolute path before starting:

```sh
SIGNAL_BLOCKLIST_FILE=/absolute/private/path/blocklist.json npm --prefix shared run dev
```

Use `start`, not `dev`, for production with the other required settings.
Only trusted operators should be able to edit the file. Put it on persistent
storage if blocks must survive redeployment.

The server reloads it every **five seconds** by default, without restarting:

- Adding an IP denies new connections and revokes its connected **and leased**
  signaling sessions, invalidating their resume tokens.
- Other members on unblocked IPs keep their rooms.
- Adding a game ID disables that entire game and removes its existing rooms.
- Removing a block allows fresh admission again; it does not restore revoked
  sessions or deleted rooms.

To unblock everyone, write `{}` or empty arrays; do not delete the file.
Prefer saving through a temporary file followed by an atomic replacement.
The file must be valid JSON, use only the two supported fields and be at most
64 KiB. An invalid/missing file prevents startup. A bad later edit retains the
last valid policy and logs the failure; restoring valid content logs recovery.
With no configured file, the blocklist starts empty.

These blocks revoke **signaling access**, not a person's identity. An IP change
can evade them, and shared-IP bans affect everyone on that network. The service
cannot forcibly close already-established direct WebRTC connections in an
uncooperative client. Later game integration will need application-level peer
removal if that is also required.

### Monitoring

Every **60 seconds**, `Signaling usage` logs a JSON snapshot containing:

- Global and per-game room/session counts, connected sessions and transports.
- Message/connection-window counts, pending deliveries and delivered signals.
- Cumulative rejection counts by code, revoked sessions and reload failures.
- Up to 20 busy source IPs with recent usage/rejections and current resource counts.
- Blocklist load time and any current reload error.

Request warnings identify the source IP, configured game when known, rejection
code and reason. By default, only the first 60 warnings per minute are logged,
followed by a summary notice. Suppressed warnings still contribute to rejection
totals. Requests receive
failure responses; unexpected server errors are logged separately.

Logs contain operational IP addresses: keep them private, apply retention limits,
and do not publish them with the static games. Tickets, resume tokens and raw
SDP are not logged. There is **no public metrics or admin HTTP endpoint**.
Trusted in-process callers can use the exported factory's `getMetrics()`.
Custom loggers must provide `info`, `warn` and `error` methods.

## Deployment

### Custom packs and room passwords

Custom pack loading, validation and file transfer happen in browsers over
WebRTC, not through this signaling service. The server never fetches pack URLs,
decodes images or extracts archives. See the [player/author guide](./CUSTOM-CONTENT.md).

Optional room passwords are verified before admitting a new socket to a room.
The server retains only a random salt and scrypt-derived verifier in memory;
passwords/verifiers are never put in tickets, room broadcasts, invite URLs,
game snapshots or logs. Resumes use the existing private session credential.
Password checks survive host changes because the signaling room owns them.
Restarting the server loses rooms and password verifiers as before.

Default new-admission limits are 12 attempts/IP/minute and a 10-minute
temporary admission block after five failed room/password guesses within
one minute. Fresh sockets and tickets do not reset those budgets; authenticated
resumes remain separate. Existing global/IP handshake and message limits
continue to apply. At most four scrypt jobs run at once; excess requests fail
explicitly. Limits are per server process, not a distributed ban service.
Clients sharing a public IP share its budgets. Configure the trusted client-IP
source correctly behind a proxy; arbitrary forwarding headers are not trusted.

Deploy this server update before enabling passwords on the updated clients.
Static game files and this backend require separate deployments.

Install with `npm --prefix shared ci --omit=dev`, configure the environment,
then run `npm --prefix shared start` under your host's process manager.
Production refuses to start without game keys and an explicit origin list.
Use a currently supported Node.js LTS release in production.

| Environment variable | Meaning/default |
| --- | --- |
| `SIGNAL_ADMISSION_KEYS` | Required production JSON object: game ID to private signing-key string |
| `SIGNAL_ALLOWED_ORIGINS` | Required production comma-separated exact origins; HTTPS, except loopback HTTP |
| `HOST` | Bind address, default `127.0.0.1`; managed hosts may require `0.0.0.0` |
| `PORT` | Listener port, default `8766`; use the host-assigned port on managed services |
| `SIGNAL_TRUSTED_PROXY_IPS` | Optional comma-separated exact proxy IPs; empty by default |
| `SIGNAL_CLIENT_IP_HEADER` | Optional header that the platform always overwrites with the client IP, for example `X-Client-IP` on Azure App Service; not with `SIGNAL_TRUSTED_PROXY_IPS` |
| `SIGNAL_PUBLIC_TICKETS` | `true` enables the anonymous `POST /ticket` issuer; off by default |
| `SIGNAL_TURN_URLS` | Optional comma-separated TURN URLs; requires `SIGNAL_TURN_SECRET` |
| `SIGNAL_TURN_SECRET` | Private coturn shared secret (at least 32 bytes); requires `SIGNAL_TURN_URLS` |
| `SIGNAL_BLOCKLIST_FILE` | Optional private JSON file; reloads without restarting |
| `SIGNAL_BLOCKLIST_RELOAD_MS` | `5000` |
| `SIGNAL_MONITOR_MS` | `60000` |
| `SIGNAL_REJECTION_LOGS_PER_MINUTE` | `60` |
| `SIGNAL_ADMISSIONS_PER_IP_PER_MINUTE` | `12` new room admissions per IP |
| `SIGNAL_FAILED_JOINS_BEFORE_BLOCK` | `5` incorrect room/password guesses per IP/window |
| `SIGNAL_JOIN_BLOCK_MS` | `600000` temporary new-admission block |
| `SIGNAL_MAX_PASSWORD_JOBS` | `4` concurrent scrypt jobs |
| `SIGNAL_GAMES` | Development-only game IDs; default `example-a,example-b` |
| `SIGNAL_HEARTBEAT_MS` | `20000` |
| `SIGNAL_SESSION_TIMEOUT_MS` | `90000`; must exceed heartbeat interval |
| `SIGNAL_ROOM_IDLE_MS` | `1800000` |
| `SIGNAL_EMPTY_GRACE_MS` | `120000` |
| `SIGNAL_MAX_ROOMS` / `SIGNAL_MAX_ROOMS_PER_GAME` | `100` / `50` |
| `SIGNAL_MAX_PEERS` / `SIGNAL_MAX_PEERS_PER_GAME` | `1000` / `500` |
| `SIGNAL_MAX_ROOMS_PER_IP` / `SIGNAL_MAX_PEERS_PER_IP` | `5` / `20` |
| `SIGNAL_MAX_CONNECTIONS` / `SIGNAL_MAX_CONNECTIONS_PER_IP` | `2000` / `40` Socket.IO transports |
| `SIGNAL_HANDSHAKES_PER_MINUTE` | `60` per IP |
| `SIGNAL_GLOBAL_HANDSHAKES_PER_MINUTE` | `1200` |
| `SIGNAL_MESSAGES_PER_MINUTE` | `120` per session |
| `SIGNAL_MESSAGES_PER_IP_PER_MINUTE` | `600` |
| `SIGNAL_MESSAGES_PER_GAME_PER_MINUTE` | `3000` |
| `SIGNAL_GLOBAL_MESSAGES_PER_MINUTE` | `6000` |

Game IDs match `[a-z][a-z0-9-]{0,63}`. The server reads process environment; it
does not automatically load `.env` files. Other limits can be supplied to the
exported `createSignalingServer` factory.
Environment/limit changes require a restart; blocklist content changes do not.

For a VM, keep the Node listener private and terminate HTTPS at a reverse proxy.
Forward both WebSocket upgrade requests and long-polling traffic on
`/socket.io/`; set proxy idle timeouts comfortably above the heartbeat/ping
window. Restrict direct access with firewall rules. `GET /healthz` is the
non-sensitive readiness endpoint. The service also serves the matching Socket.IO
browser client at `/socket.io/socket.io.min.js`; production serves no game
files or demo.

Forwarded IP headers are ignored by default. Trust only explicit proxy IPs and
ensure that proxy sanitizes/sets forwarding headers. Do not trust all addresses.
If a managed host cannot supply a stable trusted-proxy boundary, leave this
unset. Use `SIGNAL_CLIENT_IP_HEADER` only for a header that the platform's front
end always sets, overwriting any client-supplied value; otherwise players could
forge their address. Without either, the service rate-limits the proxy address,
potentially grouping many players.
The same trusted source-IP calculation is used for quotas, blocks and monitoring.
Tune IP budgets for expected shared networks; do not mistake one IP for one user.

Azure App Service (below) or a VM can run the Node process. Heroku is still available and supports WebSockets; a Node-hosting service
must support persistent connections, not merely short-lived request functions.
Place this package at the deployment root or configure its build/start directory.
Some free/serverless tiers sleep, restart, or limit connection durations: that
will lose these in-memory rooms, so check the provider's current offering.

Start with **one instance**. Multiple instances require sticky routing for
Socket.IO polling, a suitable shared Socket.IO adapter **and shared application
room/session/replay/rate-limit state**. Installing a Redis adapter alone does not
make these in-memory maps shared or persistent.

## Azure App Service step by step

This hosts the service for the games on `https://pelagicgames.github.io`. It
uses one Linux web app; nothing else in Azure is required.

**Choose a pricing tier.** Basic **B1** is recommended for real play: it allows
Always On, so rooms are not lost when the app idles. Free **F1** costs nothing
and suits a trial, but it sleeps when idle (dropping in-memory rooms), allows
only 5 WebSocket connections per instance and has daily CPU and bandwidth
quotas. Switching is quick: App Service plan, **Scale up**, choose a tier,
**Select**. It restarts the app, which ends open rooms.

### 1. Create the web app

1. In the [Azure portal](https://portal.azure.com), choose **Create a resource**,
   then **Web App**, then **Create**. Choose the plain **Web app**, not **Static
   web app** (it can't run a persistent server or hold WebSocket connections),
   **Custom web app** or **Web app for managed instance**.
2. **Basics**:
   - **Resource group**: **Create new**, for example `multiplayer-relay`.
   - **Name**: for example `pelagic-relay`.
   - **Publish**: **Code**. **Runtime stack**: the newest **Node LTS** offered.
     **Operating System**: **Linux**. **Region**: one near your players.
   - **Pricing plan**: **Create new** Linux plan, then pick **Basic B1** (or
     **Free F1** for a trial).
3. Don't create a database; the service keeps rooms in memory. Leave
   **Deployment** (no continuous deployment) and **Networking** (public
   access on) as they are. On **Monitoring**, Application Insights is optional.
4. **Review + create**, then **Create**. When it finishes, **Go to resource**.
5. On **Overview**, copy the **Default domain**, for example
   `pelagic-relay-abc123.westeurope-01.azurewebsites.net`. The service URL below
   is `https://` plus that domain, with no trailing slash.

### 2. Configure it

1. Generate one signing key per game. In the portal's **Cloud Shell** (the
   `>_` icon; choose **Bash**), run this once for each key you need:

   ```sh
   node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"
   ```

   Treat the output as a secret: don't commit it or paste it anywhere else.
2. **Settings, Environment variables, App settings**. Add each setting, then
   **Apply** and confirm the restart:

   | Name | Value |
   | --- | --- |
   | `HOST` | `0.0.0.0` |
   | `SIGNAL_ADMISSION_KEYS` | `{"anti-affinity-v1":"<Anti-Affinity key>","stained-glass-v2":"<Stained Glass key>","mapominoes-v1":"<Mapominoes key>"}` |
   | `SIGNAL_ALLOWED_ORIGINS` | `https://pelagicgames.github.io` |
   | `SIGNAL_PUBLIC_TICKETS` | `true` |
   | `SIGNAL_CLIENT_IP_HEADER` | `X-Client-IP` |

   Don't set `PORT`; App Service provides it. On an existing relay, preserve
   each current key and add the missing games with their own keys. Applying
   app settings restarts the server and closes existing rooms.
3. **Settings, Configuration, General settings**: turn **Always on** on (not
   available on F1), keep **HTTPS only** on, and select **Apply**.
   [WebSockets are always enabled on Linux App Service](https://learn.microsoft.com/en-us/troubleshoot/azure/app-service/faqs-app-service-linux-new),
   so there is no toggle. Under **Stack settings**, set **Startup Command**
   to `npm start` and apply the change.
4. Optional: **Monitoring, Health check**: enable it with path `/healthz`.
5. On the web app's **Overview**, check **Hosting**: **Instance Count** should
   be **1** with **Basic (B1)**. No scaling change is needed. Keep it at one
   instance because rooms live in one process's memory.

### 3. Deploy the service

After pushing this repository to GitHub, in **Cloud Shell** (Bash):

```sh
git clone --depth 1 https://github.com/PelagicGames/multiplayer.git
cd multiplayer/shared
npm ci --omit=dev
zip -qr ../relay.zip . -x '*.test.js'
az webapp deploy --resource-group multiplayer-relay --name pelagic-relay \
  --src-path ../relay.zip --type zip
```

Use your own resource group and app names. To redeploy later, run
`git -C ~/multiplayer pull` and repeat the last four commands.

If the portal says basic authentication is disabled, leave it disabled.
Azure CLI 2.48.1 or later supports `az webapp deploy` using Microsoft Entra
authentication, so this deployment does not require publishing-password
authentication.

If the command keeps printing `Starting the site...` but `/healthz` returns
`{"status":"ok"}` and Log stream shows `Signaling usage`, the app is running.
Press Ctrl+C to stop the CLI's status polling; the deployment is unaffected.
Add `--track-status false` to skip that polling next time.

### 4. Check it

1. Open `https://<default domain>/healthz`. It should show `{"status":"ok"}`.
   The first request after a restart can take a minute.
2. **Monitoring, Log stream** should show `Signaling server listening on
   0.0.0.0:…` and `Anonymous public ticket issuer is enabled`. If it shows an
   error, fix the named setting. (If prompted, enable **App Service logs,
   Application logging, File System** first.)

### 5. Point the games at it

1. Set the service URL in [relay-config.js](./relay-config.js):
   `url: "https://<default domain>"`. Commit and push.
2. Once GitHub Pages updates, test your game with at least the listed number
   of devices (ideally including one on mobile data):
   - [Anti-Affinity](https://pelagicgames.github.io/multiplayer/anti-affinity/index.html?relay): three.
   - [Stained Glass](https://pelagicgames.github.io/multiplayer/stained-glass/index.html?relay): two.
   - [Mapominoes](https://pelagicgames.github.io/multiplayer/mapominoes/online.html?relay): two.
   Host on one device; join with the room code on the others. Play a round,
   then test a host transfer in the lobby.

The service URL is public once committed. The service's origin allowlist,
limits and blocklist still apply.

### Running costs and cleanup

B1 is billed hourly while the plan exists, even if stopped; F1 is free.
Bandwidth for signaling is small because gameplay doesn't pass through the
service. To remove everything, delete the `multiplayer-relay` resource group.
To pause public access without deleting, stop the web app; games then show the
relay as unreachable and manual invite codes still work.

## Protocol for later integration

Use Socket.IO 4.x, default namespace and `/socket.io/` path. Register handlers
before connecting (`autoConnect: false`). Handshake `auth`:

```js
{ gameId, action: "create", ticket }
{ gameId, action: "join", roomCode, ticket }
{ gameId, action: "resume", roomCode, resumeToken }
```

Room codes are uppercase. After admission, `welcome` contains `gameId`, `code`,
`peerId`, the private `resumeToken`, `heartbeatMs`, `sessionTimeoutMs`, and the
public room fields. Set subsequent reconnect authentication to `resume`, rather
than reusing a consumed ticket. If the lease expired or the server restarted,
obtain a new admission ticket.

`room` broadcasts contain `{ gameId, code, peers: [{ id, connected }],
idleExpiresAt, emptyExpiresAt }`. `session-ended` contains `{ reason }`.
Socket.IO handshake `connect_error` includes `error.data.code` for application
admission failures, including a blocked game. Transport/Origin/IP-block and
transport-capacity failures may instead be generic connection errors.

All application requests need an acknowledgement callback, for example
`socket.timeout(8000).emitWithAck("heartbeat", {})`. Successful replies contain
`{ ok: true }`; failures contain `{ ok: false, code, error }`. Missing callbacks
produce `request-error`. Unknown events are rejected, not forwarded.

| Request | Payload | Additional successful reply fields |
| --- | --- | --- |
| `heartbeat` | `{}` | `leaseExpiresAt` |
| `activity` | `{}` | `idleExpiresAt` |
| `leave` | `{}` | None; disconnect after the reply |
| `signal` | `{ to, negotiationId, description: { type, sdp } }` | None |

Signal descriptions must be complete, non-trickle `offer` or `answer` SDP with
an application m-line. Negotiation IDs are 1-80 ASCII letters, digits, `_` or `-`.
The server supplies authenticated `from` and forwards only the description and
negotiation ID to the connected recipient. The recipient must acknowledge
`{ ok: true }`; sender success means **received for handling**, not that WebRTC
finished connecting.

Delivery is not durable or exactly-once. Clients must handle duplicate/stale
negotiations, delivery errors and disconnects; restart negotiation when needed.
Do not rely on Socket.IO replaying a missed SDP message. The diagnostic page
shows one simple pattern, not a production game-recovery implementation.

## References and acknowledgements

- [Socket.IO: transports and operation](https://socket.io/docs/v4/how-it-works/)
- [Socket.IO: multiple nodes, polling and sticky sessions](https://socket.io/docs/v4/using-multiple-nodes/)
- [Heroku WebSocket support](https://devcenter.heroku.com/articles/websockets)
- [Azure App Service configuration](https://learn.microsoft.com/en-us/azure/app-service/configure-common)
- [Azure App Service: deploy a ZIP package](https://learn.microsoft.com/en-us/azure/app-service/deploy-zip)
- [Azure App Service limits](https://learn.microsoft.com/en-us/azure/azure-resource-manager/management/azure-subscription-service-limits#app-service-limits)

GitHub Copilot assisted with implementation, documentation and testing.
The repository [license](../LICENSE.md) applies.
