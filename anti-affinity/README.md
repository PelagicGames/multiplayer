<!-- Copyright (C) 2026 Pelagic Games -->

# Anti-Affinity

An online-only preference game for three or more players. Everyone receives the
same question and the same randomly selected options. Try to choose differently
from the other players and keep the highest score.

There is no configured player maximum. The host needs one WebRTC connection per
guest, so device resources and network conditions impose practical limits.

The pastel theme uses text-free emoji scenes about unusual preferences:
pineapple/mushroom pizza, chilli ice cream, pet snakes and rainy-day holidays.
Decorations sit beside the game on wide displays and form a compact header
strip on smaller screens. They are hidden from assistive technology and do not
alter the rules or question choices. See [visual attribution](./ATTRIBUTION.md#emoji-illustrations)
for the locally hosted Twemoji graphics and their license.

## Custom question sets and private rooms

Create a lobby, then use **Question set** to load a custom JSON file or a public
HTTPS config URL. [Download the template](./custom-template.json) and follow
the [custom-content instructions](../shared/CUSTOM-CONTENT.md) for editing,
local validation, multiplayer sharing and optional passwords in `?relay` mode.
Built-in questions remain the default. Changing sets between games clears
the previous result; all connected and later-joining players receive the set.

## Rules

- Each new game starts everyone on **4N points**, where N is the starting
  player count. Scores are reset when the host starts a new game.
- A round displays **up to `ceil(log2(n))` options**, where n is the number
  of players still in the game at the start of that round. A question with
  fewer valid options is allowed; there are always at least two choices.
- Lose one point for every **other** player who picked the same option.
- Being the only voter for an option normally changes your score by zero.
  Gain **1 point** only if that option is the **only** one with exactly one
  voter and **every displayed option** has at least one voter.
- The host chooses a **5, 10, 15, 30, 45, or 60 second** round timer.
  Everyone answers simultaneously. Locking is final; all locked answers
  reveal early. Otherwise the host reveals at the deadline.
- A selected but unlocked answer is submitted at the deadline. With no
  selection, lose `max(0, largest answered-player loss) + 1` points. If no
  player selected an answer, everyone loses n points.
- A disconnected player keeps their seat and score. At the deadline, an
  existing selection still counts; otherwise the host assigns a random option.
  They can reconnect from the same open tab using a fresh manual invite.
- The game ends when any score becomes **0 or lower**. Rank players from
  highest to lowest score, with tied scores sharing a rank.

For example, votes **2, 1** mean the pair each lose 1 and the lone voter
gains 1. Votes **2, 1, 1** mean the pair lose 1 and both lone voters change
by zero. Votes **3, 1, 0** mean the three lose 2 and the lone voter changes
by zero, because one option was unused.

The linear **4N** starting score targets about ten questions per game. Monte
Carlo sampling covered 140,000 games across 14 player counts from 3 to 64,
with separate fitting and validation seeds. It used the actual scoring code,
normalised option weights `1, 1/2, 1/4, ...`, the actual question-bank option
counts, and no repeated questions. Games ended when the first score reached zero.

Of the tested integer-coefficient linear formulas, **4N** was the best overall
fit. Independent validation averaged **8.86–10.87 questions**, with an RMS
error of **0.74 questions** from the ten-question target. A rounded fractional
fit, `round(4.47N - 2.25)`, was closer, but 4N keeps the rule strictly linear
and integer-valued for every player count, and is simpler to explain.
These estimates assume independent choices and no timeouts or departures;
strategic players who spread their votes may take longer.

Leaving removes a player from future voting; a departure during a round also
withdraws their vote before scoring. Starting scores are not recalculated.
If fewer than three players remain, the game is stopped rather than declaring
a normal winner. The existing scores remain visible.

## Lobby and connections

Host or join from [the game page](./index.html). Each device needs a secure
browser context (HTTPS or localhost) with WebRTC support.

1. The host enters a name, chooses a timer, and creates a lobby.
2. The host creates one fresh invite code per guest.
3. Each guest pastes the invite, creates an answer code, and sends it back.
4. The host accepts that answer. Once at least three players are connected,
   start the game.

Votes travel to the host over encrypted DataChannels. Other guests receive
only their own tentative choice and the list of locked players until reveal.
The host is trusted: a modified host can inspect answers or change scores.
Names and choices are rendered as text, not received HTML.

The **game-over screen is also the lobby**: keep the same connections, transfer
hosting, add or remove players, leave, change the next game's timer, or start
a new game. Between ordinary rounds, the host chooses **Next round**.
New players cannot join an active game; existing seats may reconnect.
Disconnected lobby players must reconnect or be removed before a new game.

Host transfer reuses the original host connection and relays replacement offers
and answers to the other connected guests. It commits only once all replacement
channels are ready. If it fails or times out, the original host remains in charge.
Unused invites are cancelled when a new game or host transfer starts.

The current host must remain connected until transfer finishes. Unexpected
host loss does not automatically elect a successor. Leaving as host closes
the room after a warning; transfer first to keep it open.

The [shared connection codec](../shared/connection-codes.js) uses the M3 format,
with legacy decoding support.
Invite IDs and the channel protocol identify Anti-Affinity so another game's
invite is rejected. Public Google STUN assists connection setup; there is no
signaling server, TURN relay, account, database, or browser-storage dependency.
Some restrictive firewalls and carrier-grade NATs cannot connect directly.
Invites contain connection metadata and should be shared only with intended
players. Reloading a tab loses its in-memory reconnect identity.

### Room codes through the relay

Opening the game with `?relay` replaces invite/answer codes with an
eight-character room code from the [shared signaling service](../shared/README.md).
The host shares the code or an invite link; joining players connect
automatically. A guest whose connection drops reconnects automatically while
both tabs stay open, including after a host transfer. If the relay connection
itself ends, the host can reopen it for a new code without ending the game.
Gameplay uses WebRTC and prefers a direct path. When configured, a separate
[TURN server](../shared/README.md#coturn-fallback-on-azure) can carry encrypted
game traffic if direct connectivity fails. The signaling service only
exchanges connection details; it does not see names, votes or scores.

## Questions

The bank contains **200 original preference questions**, inspired by familiar
online quiz and discussion topics. Each round chooses a question and samples
its valid options without replacement. Every player sees the same sampled
options in the same order. Another game may show a different subset.

Questions do not repeat within a game until the entire bank is exhausted,
when the used-question set is cleared. Starting a new game also clears it.
See [ATTRIBUTION.md](./ATTRIBUTION.md) for the topic sources and
[questions.js](./questions.js) to extend the bank. Append new entries to retain
the existing question IDs.

## Similar concepts

Anti-Affinity is not claimed to invent minority-choice games:

- Challet and Zhang's 1997 [minority game](https://arxiv.org/abs/adap-org/9708006)
  is a mathematical model in which players independently choose between two
  sides and those on the minority side win.
- Chow and Chau's [Multiple Choice Minority Game](https://arxiv.org/abs/cond-mat/0109166),
  first submitted in 2001, extends that mathematical idea to more than two choices.
- Wabiro's [Minority Wins](https://www.wabiro.com/games/minority-wins) is an online
  party game with secret agree/disagree votes and points for the smaller side.
  Its published rules describe two options regardless of player count.

These are related concepts, not the same complete ruleset. Anti-Affinity uses
preference questions with sampled options bounded by `ceil(log2(n))`, a
decreasing **4N** starting score, matching-player losses, and a conditional
unique-answer bonus. It is also distinct from Herd Mentality's majority-answer
objective.

## Development and tests

No build or dependency installation is needed. From the repository root:

```sh
python3 -m http.server 8000 --bind 127.0.0.1
node --test anti-affinity/game-rules.test.js shared/peer-room.test.js mapominoes/online.test.js
```

Open <http://localhost:8000/anti-affinity/>. Each player uses their own tab or
device. Manual code copying is required even for local testing.

## Acknowledgements and license

GitHub Copilot assisted with development, question-topic research, and testing.
See the repository [license](../LICENSE.md) and [topic attribution](./ATTRIBUTION.md).
