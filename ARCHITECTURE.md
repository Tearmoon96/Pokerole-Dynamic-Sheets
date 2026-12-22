# Architecture

How the app is put together, and where to find each piece.

The repository holds the app in two sibling folders, with the sources and
tooling that produce them alongside. None of the tooling ships.

```
Pokerole Dynamic Sheets React/
├── PDS React Develop/    ← the app, tracked. Copy it anywhere and it runs.
├── PDS React Deploy/     ← generated + gitignored. The clean copy Pages publishes.
├── src/                  ← TypeScript + React sources
├── scripts/              ← build driver, deploy assembler, verification harnesses
├── legacy/               ← the three original inline-HTML pages, kept as reference
├── public/               ← copied verbatim into the build (PWA icons, index.html)
├── worker/               ← the rolling table's relay. Deployed separately, not to Pages.
├── .github/workflows/    ← the GitHub Pages deployment
├── vite.config.ts        ← build and dev-server configuration
├── tsconfig*.json        ← three configs: solution, app, node-side tooling
└── package.json
```

**Develop is the working copy; Deploy is what goes on the web.** Develop may
hold real trainer sheets, personal photos and rulebook PDFs — all gitignored.
Deploy is assembled from an allowlist, so none of that can reach the site, and
it is wiped and rebuilt on every `npm run deploy`; never edit it by hand.

## The stack

| Layer | Choice |
|---|---|
| UI | React 18 |
| Language | TypeScript 5.7, `strict`, `verbatimModuleSyntax`, `noUnusedLocals` |
| Build | Vite 6, multi-page, one pass per page |
| Offline / install | `vite-plugin-pwa` 0.21 (`generateSW`), Workbox runtime caching |
| Styling | Plain CSS, no preprocessor and no CSS-in-JS |
| State | `useSyncExternalStore` over a mutable store |
| Persistence | File System Access API, `localStorage`, IndexedDB |
| Tests | No test runner — see [Verification](#verification) |

No component library, no router, no state-management dependency. Runtime
dependencies are React and React DOM, and nothing else.

## How it runs

Five independent pages, not a single-page app. Each is its own entry, its own
bundle, and its own browser tab:

| Page | What it is |
|---|---|
| `trainer-license.html` | The trainer sheet: stats, skills, team, PC storage, bag, equipment |
| `pokemon-card.html` | One Pokémon's card — a team member, a boxed one, or a wild |
| `gm-screen.html` | The GM board: roster, combat tracker, dice, NPC names, notes |
| `rolling-table.html` | A shared dice table. The only page that needs the network — see [The rolling table](#the-rolling-table) |
| `map-maker.html` | The World Builder: regions, the cities in them and the rooms inside — see [The Map Maker](#the-map-maker) |

They are linked by a shared working set in `localStorage` under
`pokerole_working`. The license writes it; the card reads the Pokémon it was
asked for out of it, edits in place, and writes back; the GM screen watches it
and redraws. So clicking a team slot opens a card in a new tab
([`src/lib/navigation.ts`](src/lib/navigation.ts)) and whatever changes there
lands back in the trainer's file. The GM screen keeps its own board state under
`pokerole_gm_screen`.

Because the pages are separate documents, `localStorage` is the only channel
between them — plus a one-second poll, since the `storage` event is not
guaranteed between `file://` documents. That is deliberate and is commented at
[`src/components/gm/GmApp.tsx`](src/components/gm/GmApp.tsx).

**Files on disk.** The app never uploads anything. "Open working folder" uses
the File System Access API to get a directory handle; the handle is kept in
IndexedDB ([`src/state/idb.ts`](src/state/idb.ts)) so the folder is remembered
between sessions, because a handle is structured-cloneable but cannot go in
`localStorage`. Trainers are plain `.json` files, and "Save All" writes them
straight back. Chromium browsers support this; Firefox and Safari can open files
but not save.

**Game data.** `PDS React Develop/app-data/` holds the Pokédex, moves, abilities, items,
natures, sprite framing and the two equipment icon catalogues as pre-built
`window.X = [...]` scripts, plus ~330 MB of sprites. They are injected as classic
scripts at boot ([`src/data/loadAppData.ts`](src/data/loadAppData.ts)) rather
than imported, so Vite never parses or bundles them. One line in each page shell
(`window.DATA_BASE`) says where the folder is.

## Where each piece lives

### `src/` — the sources

| Path | What is in it |
|---|---|
| `src/pages/` | The HTML shells, one per page. ~1.2 KB each: a `<div id="root">`, a script tag, and the `DATA_BASE` line |
| `src/main/` | One entry per page — mounts React and wires the providers |
| `src/components/license/` | Trainer sheet UI (30 files) |
| `src/components/card/` | Pokémon card UI (21 files) |
| `src/components/gm/` | GM screen UI (15 files) |
| `src/components/table/` | Rolling table UI |
| `src/components/map/` | Map Maker UI: the stage, tool rail, side panel, dialogs |
| `src/components/common/` | Shared widgets — toast, modal, pickers, sprites |
| `src/state/` | Trainer sheet store, working set, trainer file I/O, PC boxes, IndexedDB |
| `src/card/` | Card logic: pools, moves, evolution, type chart, weather, ailments, wild import |
| `src/gm/` | GM logic: entities and tokens, combat, ailments, dice, names, the random Pokémon generator with its habitat and generation tables, session files, folders |
| `src/table/` | Rolling table: crypto, identity, protocol, validation, transport, session, the relay's file store and clock, the shared map (`mapShare.ts`) and the music (`music/`) |
| `src/map/` | Map Maker logic: the map document, terrain and landmark catalogues, styles, contours, rendering, the store, map files |
| `src/data/` | Loading `app-data/`, and the context that serves it to components |
| `src/lib/` | Cross-page helpers: themes, sprites, colour, gear, file system, manuals, update check, device class, touch reordering, the rank table |
| `src/hooks/` | Small React hooks — theme, document title, drag ghosts, name fitting |
| `src/styles/` | All CSS, split by page (`license/`, `card/`, `gm/`, `shared/`), plus `responsive/` — the phone and tablet layer |
| `src/pwa/` | Service-worker registration |

### `PDS React Develop/` — the app

| Path | What it is |
|---|---|
| `*.html` + `assets/` | The built pages and their bundles |
| `app-data/` | Game database and sprites |
| `Trainers and Pokemons/` | The working folder — trainer `.json`, wild exports, custom images |
| `Pokerole Core Book/` | Where the rulebook PDFs go; the sheet's manual button opens them |
| `manifest.webmanifest`, `sw.js`, `workbox-*.js`, `pwa-icon-*.png` | PWA install and offline support |
| `README.md`, `LICENSE`, `NOTICE` | `NOTICE` is required: the monochrome icon pack is CC BY 3.0 and names its artists |

### `scripts/` — tooling

| Script | What it does |
|---|---|
| `build.mjs` | Runs Vite once per page, then publishes the result into `PDS React Develop/` |
| `compare-ui.sh` | Screenshots every view of both the original and the React build and counts differing pixels |
| `build-compare-pages.mjs` | Seeds both pages with identical data and drives them to a given view |
| `make-seed.mjs` | Builds that seed — a populated trainer and a populated GM board |
| `static-server.mjs` | Serves the comparison pages over HTTP |
| `verify-*.mjs` | Nine harnesses comparing ported logic against the original functions |

`.verify/responsive-audit.mjs` (gitignored) is the phone and tablet counterpart:
it drives each page at four viewport sizes and reports horizontal overflow,
content clipped away by `overflow: hidden`, controls too small to hit, and
fields that would trigger the iOS zoom.

## The Map Maker

Shown to users as the **World Builder** (2026-11-08); the file, the code and
the storage keys keep the old name. A map has a `kind` — `world`, `city` or
`interior` ([`src/map/world.ts`](src/map/world.ts)) — and they link: a
landmark's `link` names the map it opens, that map's `parent` names the
landmark it is entered from. The strip under the bar (`WorldStrip`) shows the
trail and the scene players see; double-click a linked landmark (Select or
Pan) to step in, `Esc` with nothing selected to step out. Each map keeps its
own undo history and view while another is open. Players see the **scene**:
"Show this scene" makes the map on screen the live map and puts it on show,
and the scene it replaces leaves the table (`image.show` / `image.replaces`);
live follows the scene by id, so moving around never changes what players see.

**The city builder** ([`src/map/world/`](src/map/world/)). Cities and interiors
hold `MapDoc.placed`: catalogue items ([`catalog.ts`](src/map/world/catalog.ts),
~200 of them: buildings, walls & fences, nature, street, furniture, kitchen & bath, shops;
every building in 2-3 `variants`, and an `era` for the Modern / Medieval sets) that
stand on a FOOTPRINT of whole cells and are drawn as a taller SPRITE anchored
to its bottom edge ([`placed.ts`](src/map/world/placed.ts)). Placed things and
tokens are drawn in one layer back to front by the footprint's bottom edge
(`depthOrder`), in the editor (`PlacedLayer.tsx`, one canvas each, redrawn
per zoom step) and in the picture (`exportPng`). All the art is vector:
painters ([`buildings.ts`](src/map/world/buildings.ts), `props.ts`, `props2.ts`,
`interior.ts`, `medieval.ts`, `modern.ts`, `garden.ts`, `estates.ts` and `housing.ts` for homes of
every class, `damage.ts` for ruined and burned ones) draw through a `Pen` that applies the map's LOOK
([`looks.ts`](src/map/world/looks.ts): Colorful, Ancient, Pastel, Night),
which also filters the ground under them. A building can open an interior
like a landmark (`link`/`parent`). Overlaps are allowed and shown in red.
Walls and fences can be dragged as a line, a rectangle, a circle or an ellipse
([`walls.ts`](src/map/world/walls.ts)): the run is stored as cell-long pieces,
each a placed thing with a `seg` (its line on the ground) and a shared `run`
id, so depth, pictures and undo treat them like any building; gates are one
piece and take out the wall they are drawn across.
An interior also has a floor plan, `MapDoc.room` ([`room.ts`](src/map/world/room.ts)):
an outline of corners on the grid, edited with the Room tool's handles
(`RoomLayer.tsx`); the edges with the room below them stand as wallpapered back
walls, the rest is floor, and outside it is dark — or a ground of its own
(`room.outside`: a lawn, a yard). The Room tool's other modes draw walls inside
(`room.walls`, unit edges of the grid; a horizontal one stands over the room
below it), paint floors cell by cell (`floorGrid` + `floorPaints`) and paper
single wall pieces (`wallPaints`), with a brush or a fill that stops at walls.

`map-maker.html` edits maps of any scale on one square grid: a cell means
whatever the map's scale label says. A map is one `MapDoc`
([`src/map/types.ts`](src/map/types.ts)): the terrain, plus lists of paths,
landmark stamps, tokens and labels, all positioned in cell units so no style,
zoom or grid setting ever moves anything.

- **Terrain** is a grid of samples finer than the cells — up to 16 a side,
  fewer on the largest maps ([`src/map/raster.ts`](src/map/raster.ts)) — stored
  run-length encoded. Brushes ([`src/map/brushes.ts`](src/map/brushes.ts))
  paint their exact shape into it at any size, and the renderer draws what is
  there without bending it. Maps from before the samples are converted on load,
  keeping their look.
- **Smart painting**: a terrain stroke can carry a guard (`Canvas.guard`) — a
  snapshot of what every sample looked like at the press, and a table of the
  terrains it may cover. Locked terrains and "stay on the terrain the stroke
  starts on" both build that table (`strokeGuard` in `MapCanvas.tsx`); a
  refused sample keeps every layer, its border look included.
- **Fog of war** ([`src/map/fog.ts`](src/map/fog.ts)): its own layer on the
  terrain's samples, `MapDoc.fog`, run-length encoded — dark grey or soft
  white at 5-100% strength in steps of 5, one byte a sample. The Fog and
  Clear fog tools paint it with the ordinary brushes and never touch the
  terrain. [`render/fog.ts`](src/map/render/fog.ts) turns it into one
  blurred picture that the page lays over every object (`FogLayer` in
  `MapCanvas.tsx`) and the PNG export draws last.
- **Painted fillers** ([`src/map/fillers.ts`](src/map/fillers.ts)): another
  layer on the terrain's samples, `MapDoc.fillers`, holding which terrain's
  markers (peaks, trees, flowers) go on top of the ground — a mountain range
  with flowers on it. The Paint tool's "Fillers only" mode paints it; the
  renderer draws only those markers, whole, over the ground's own
  (`drawFillers` in `render/terrain.ts`), and the eraser rubs them out with the
  terrain.
- **Shapes** ([`src/map/shapes.ts`](src/map/shapes.ts)): a line, rectangle,
  ellipse, triangle, diamond or hexagon dragged out corner to corner, filled
  or outlined, painted into the terrain or the fillers in one step. Alt makes
  it regular (a square, a circle, a line at 45° steps). The gesture repaints
  from the map as it was at the press on every move; `ShapePicker.tsx` holds
  its controls and the Alt tip.
- **Landmark labels** run over as many lines as typed, and can be set to
  show only while the pointer is over the landmark; a picture of the map (the
  PNG, the players' view) leaves those out.
- **Single fillers** ([`src/map/fillerStamps.ts`](src/map/fillerStamps.ts)):
  one of a terrain's markers — a peak, a tree — as a landmark
  (`filler:<terrain>` plus a `variant`), placed, sized and turned on its own.
  Placed from the Paint tool's "One filler" mode.
  Its art is the style's own marker redrawn at the size it is shown
  (`markerArt` in `render/patterns.ts`), so it stays sharp when enlarged.
- **Sketches** ([`src/map/sketch.ts`](src/map/sketch.ts)): freehand lines
  over the map — pen, marker, dashed, dotted, any colour, an optional
  arrowhead — kept as point lists in cells (`MapDoc.sketches`), drawn over
  the labels and under the tokens. The page's SVG and the export's canvas
  draw them from the same helpers; a sketch is one stroke, so a translucent
  marker never darkens where it crosses itself. They are objects like any
  other — selectable, movable, erasable — and the sketch tool has its own
  "rub out" mode that removes whole lines, and a Shape mode that draws the
  Shapes tool's shapes as sketches (`straight`: corners kept).
- **GM notes** ([`src/map/notes.ts`](src/map/notes.ts),
  [`NotesLayer.tsx`](src/components/map/NotesLayer.tsx)): descriptions for
  the GM alone, in one list `MapDoc.notes` — attached to a landmark, a placed
  thing or a whole wall run (`on`), or free over an area or a spot. The
  editor shows a marker on hover (or always, or never: a per-browser choice),
  found by geometry under every tool; a click opens the note. DOM only:
  the PNG export and the players' view never read them, and the live link
  does not resend a picture when only notes changed (`sameButNotes`).
- **The background** is a layer under the painting: a bare sample (stored as
  `_`) shows the map's `background` terrain, whatever it is at the time. The
  eraser paints bare samples, so rubbing out uncovers it, and swapping the
  background from sea to clouds swaps every bare patch at once.
- **The Ancient style**: sepia ink on aged parchment. Beyond the style data
  it adds the paper ([`render/paper.ts`](src/map/render/paper.ts)): a
  low-resolution sheet of stains, burnt edges and folds per map, plus a
  repeating grain, multiplied over the ground at the end of `drawTerrain` (so
  the editor, the PNG and the players' picture agree; a picture under the map
  is left untinted). Its mountains are the `hatch-peaks` painters, and a
  landmark with no art is an ink shield (`MapStyle.marker`).
- **A picture under the map** ([`src/map/picture.ts`](src/map/picture.ts)):
  a map drawn by hand or in another program, chosen in the background menu
  or with "Start from a picture" in the new map form (the rows then follow
  the picture's shape). `MapDoc.picture` holds only the picture's id (its
  hash) and where it lies, in cells; the bytes live in IndexedDB
  (`pokerole-map-pictures`), since a picture would not fit in localStorage.
  `drawTerrain` draws it first and then clips the terrain to
  `TerrainGeometry.painted` — everything painted, traced like the layers —
  so bare ground shows the picture, and everything else (objects, fog, the
  players' copy) works unchanged. A map file carries the picture as a data
  URL (`files.ts`). Pictures no map names are swept on a later visit, not at
  once, so Undo can bring one back.
- **Borders** ([`src/map/edges.ts`](src/map/edges.ts)): each edge between two
  terrains is drawn once, in one of four looks — the style's own, a line,
  none, or a soft blend. A painted border layer (a second sample raster, laid
  down by the terrain brush or the Borders brush) beats a terrain's own
  setting, which beats the map's. Soft edges are drawn by painting each
  terrain's ground through a blurred mask of where it lies; the masks add up
  to one, so the colours cross-fade without smearing; a terrain blends only
  with the ones it has a Soft edge to. Soft never joins land and water, nor
  anything and the background: those edges are drawn as None. The pixel
  styles dither the same blend instead of fading it.
- **Inland water** — Lake and River (`inland` in
  [`src/map/terrain.ts`](src/map/terrain.ts)) — gets none of the sea's
  shallows: the depth field counts it as neither water nor land, and the
  coastal wash is clipped out of it. Where the edge to land is left to the
  style it is drawn as a shoreline instead, in the style's `shore` look.
- **Markers** — trees, tufts, peaks, stones — are drawn whole or not at all
  ([`render/markers.ts`](src/map/render/markers.ts)). Each painter in
  [`render/patterns.ts`](src/map/render/patterns.ts) marks where a marker
  starts, so its tile can be split into ground texture and single markers;
  a marker stays only if all its ink lands on its own terrain. The tile is
  still used inside large areas, and only the markers near an edge are drawn
  one by one.
- **Styles** ([`src/map/styles.ts`](src/map/styles.ts)) are data: terrain
  colours and textures, edge treatment, path looks, label fonts. Hand-drawn and
  Anime trace the samples into smooth outlines (marching squares in
  [`src/map/geometry.ts`](src/map/geometry.ts), all layers in one pass); Town
  Map and Overworld draw them as blocks.
- **Rendering** is two layers: a viewport-sized canvas for the ground
  ([`src/map/render/`](src/map/render/)), and a world layer of real elements
  for everything placed on it, moved and scaled by one CSS transform.
  **Export** redraws both onto one canvas as a PNG
  ([`exportPng.ts`](src/map/render/exportPng.ts)); opened from the disk, its
  pictures are read from a folder the user picks, because a `file://` page may
  not read its own images back ([`exportImages.ts`](src/map/render/exportImages.ts)).
- **Art** is linked by file name: `app-data/images/MapSprites/<Style>/<slug>.png`,
  then `Common/`, then a drawn placeholder. [`MAP-SPRITES.md`](MAP-SPRITES.md)
  lists every name.
- **Storage**: each map under its own `localStorage` key, `pokerole_map_<id>`,
  with the list in `pokerole_maps`, so two tabs on two maps never overwrite
  each other. Save and Open write one map per `.json` file.
- **Map from a description** ([`src/map/recipe.ts`](src/map/recipe.ts)): a map
  written as JSON (terrain shapes, paths, landmarks, labels, tokens) for a chat
  assistant to produce. The page writes the assistant's instructions
  ([`recipeBrief.ts`](src/map/recipeBrief.ts)) from the same tables the parser
  checks against, and builds the result ([`recipeBuild.ts`](src/map/recipeBuild.ts))
  with the ordinary fill and brush code. A natural outline is a noise-warped
  lookup into an exact mask, so a coarse polygon comes out as a coastline.
  The page never contacts a service: the owner carries the text both ways.

## The rolling table

The one feature that cannot work from a `file://` page, and the only one with a
service behind it. Everything else in the app is local by design; a shared lobby
needs two browsers on two machines to agree on something, and GitHub Pages
serves files and runs no code.

`worker/` holds that service: a Cloudflare Worker with one Durable Object per
lobby, doing nothing but copying opaque messages between the sockets in a room.
It is deployed on its own (`wrangler deploy`), never to Pages, and
`worker/README.md` is the setup and local-testing guide.

**The relay cannot read a table.** Clients derive an AES-GCM key and a room
address from the lobby id and the password; the relay is told the address and
nothing else. Every payload is encrypted and signed before it leaves the
browser.

**Authority is cryptographic, not conventional.** The host rolls every die —
players send a request and the host publishes the result — and the lobby id *is*
the fingerprint of the host's signing key. So `sender === lobbyId` is a check any
client can make from the id it was given, with no trust-on-first-use step. A
player who patches their client to publish a result produces a message every
other browser drops.

**A table exists when its GM answers.** Since the relay only ever sees an
address, a wrong id or a wrong password is not refused — it is a different,
empty room. So a player joining from the form is let in only once a message
signed by the lobby id's key arrives (it decrypts, so the password is right
too); after 15 s with none they are turned away and nothing is kept. The saved
session then records that the GM answered, so a reload rejoins even while the
GM is away. A GM rejoining is checked against the room address kept beside
the host key.

**One tab per table in a browser.** Every tab of a browser profile is the same
person at a table — the same keys, the same saved session — so a second tab
used to be a second copy of them: for the GM, two hosts blind to each other
(a page drops what its own key signed) that both rolled every request. A tab
at a table holds a Web Lock named after it
([`tabLock.ts`](src/table/tabLock.ts)). The newest tab takes it, a reload
included, and the tab it came from stands down with a **Use it here** button,
saying no goodbye to the Map Maker or the GM screen: their links carry on
with the new tab. The GM's feed, hidden rolls included, is kept for the table
being hosted, so the new tab and a reload start with it. A player says hello
as soon as a GM page with a new session id speaks, so a GM page that has just
started knows the table at once rather than dropping their rolls until their
next heartbeat. A second browser or device is still a player: the host key
cannot leave the browser that made the table.

**The GM can lock the room** (the padlock in the Invite title). Locking keeps
the key fingerprints of everyone on the roster (`pokerole_table_lock`, so it
outlives a GM reload); a hello from any other key is answered with
`{k:'locked', id}` (one refusal per 1.5 s across the table) and gets no seat.
A kick while locked drops the key from the list. A waiting player counts as
let in only on a roster that lists them, never on just any GM message.
Locking decides who takes part, not who can read: the room key is the
password's, so only a new password stops a reader.

**The GM can change the password** (Change password in the Invite box, or
Lock & change password in the lock's warning). A new password is a new room —
address and key both come from it — so the table moves, and everyone at it
follows by themselves. Each player's page makes an ECDH pair when it joins
and announces the public half right after its hello (`key`, a message of its
own so an older GM's page still lets the player in); the GM's page seals the
new password to each member alone (`move`, crypto.ts `boxSeal`), so someone
kicked, still in the old room with the old key, can read nothing of it. A
player who was away at that moment comes back to the old room on their saved
session: for an hour the GM's page keeps a door open there
([`porter.ts`](src/table/porter.ts), `pokerole_table_moved`, kept across a
GM reload) and hands the current password, sealed the same way, only to the
members it carried over. The old password no longer makes anyone the GM
(`hostRoomAddr` moves with the table). Files are in the old room's store, so
the GM's page puts maps, tracks and pictures up again as they are needed;
players keep theirs by hash.

**A bad actor at the table is bounded, not trusted.** Anyone with the password
reads the whole table, by design. Someone the GM removes is kept out by
their key until the GM lets them back (`removed` in session.ts, shown under
the roster), so saying hello again does not undo a kick; they can still READ
while they hold the password, which only a new password ends, and a new key
is a new person (the room lock stops those).
Within that, a patched page cannot: take someone's name (the host numbers a
name already in use, its own above all, and rolls carry that name); push the
roster past the 16 every page accepts, however many keys it makes; turn hellos
into a flood of the host's replies (a roster at most once a second, a
newcomer's welcome once every three); send sheets, turn moves and music
reports past one shared allowance; make the GM's page ask the relay about
"missing" files more than once every 15 s; or grow the GM screen's saved
board — only a character in a fight has its copy there, a fight takes
characters from at most 15 table members, and a combatant holds 16 used-move
marks. The replay record never forgets the senders that matter (the GM on a
player's page, the table's members on the GM's), and a player drops anyone
else's message before checking it. From the GM, a shared picture is a raster
type only: an SVG is a document, and opened in a tab of its own ("Open image
in new tab") its scripts would run with this site's origin. The relay refuses
sockets and requests from other websites' pages (a browser always names the
page's origin), reads an upload to its end but keeps no more than a part of
it, and moves its idle alarm at most every five minutes.
`.verify/table-hostile.mjs` plays these bad actors against the real pages.

Dice come from [`src/gm/dice.ts`](src/gm/dice.ts), unchanged and unforked, so a
shared table and the solo GM board cannot drift on what a die does. Receivers
recompute a roll's total and successes from its faces rather than trusting the
summary — which is also why a GM's scripted roll fabricates real faces that add
up to the intended outcome instead of asserting a number.

**Clocks may be wrong.** A message is refused when it is over five minutes
old, and that is measured on the relay's clock ([`clock.ts`](src/table/clock.ts)
`wall()`), not on each computer's own: one set hours off used to have everything
it sent dropped in silence. A computer more than 26 hours out is not corrected.

**Pages say which build they are** (`ver`, `WIRE_REV` in protocol.ts). An older
page drops kinds it does not know without a word, so raise `WIRE_REV` with any
change to what goes on the wire: the GM is then told whose page is old, and a
player on an old page gets a Reload button.

**The connection, in the bar** ([`ConnectionStatus.tsx`](src/components/table/ConnectionStatus.tsx)):
the word opens a panel with the relay, the response time, the GM (or the
players), the interruptions, a wrong clock and old pages. It is not a
`role="dialog"`: the tours would take it for one.

**Whose roll it is** goes by the key that asked for it (`LocalRoll.by`, on the
GM's page only), not the name on it; and a name is held for half an hour after
its owner leaves.

### The shared map and the music

Both move files too big for a socket frame, so the relay also keeps a small
**file store** per room ([`blobs.ts`](src/table/blobs.ts)): a file is cut into
1 MB parts, each sealed with the room key, its index and the part count as
additional data (so the store cannot reorder, drop or swap them), and only a
reference — id, size and SHA-256 — travels on the socket, signed by the GM. The
store is still blind. Only the GM writes to it: the host's page claims the room
with a random upload key on connect, and the relay keeps only that key's hash.
An idle room's files are wiped after six hours, but the claim of a table that
has had two people at it is kept for 90 days more, so nobody else can take
the store between two sessions. A read never creates a room's storage, and
every room that holds anything is on the clock for the idle wipe. On a
password change the GM's page claims the new room before it tells anyone
the password that leads there.
Parts travel eight to a request, both ways, and the GM checks what survived with
one request for the whole room: the relay's free plan counts requests, not
bytes. A player keeps every file it has verified, by its SHA-256, in IndexedDB
([`fileCache.ts`](src/table/fileCache.ts), 400 MB, least recently used out
first), so a file met again — another table, another week, a new upload of the
same track — costs the relay nothing. The GM's page keeps the room's files
under its 256 MB itself (music 128 MB, maps 96 MB): past the quota the relay
drops the oldest files, and a dropped file used to be sent again, dropping
another, with every player downloading each one again, for as long as the
table was open.

**The maps** ([`mapShare.ts`](src/table/mapShare.ts)) are pictures the GM's
browser uploads as they arrive. The GM can hold up to twelve and shows at most
one — the active map; switching is instant, since every picture is already on
the relay. Only the active map is ever announced, so no player can fetch one
early, or learn that the others exist. The picture comes from an image file or from the Map
Maker in another tab of the same browser, over a same-origin `BroadcastChannel`
([`src/lib/tableLink.ts`](src/lib/tableLink.ts)): a one-off snapshot, or **live**,
where every finished edit is sent on its own ([`src/map/tableLive.ts`](src/map/tableLive.ts)).
A Map Maker map is one entry at the table however often it is sent; a live one
keeps up while another map is on show. Live follows its map by id, not the map
open in the editor, and **Show this scene** moves it to the map on screen and
puts that on show, taking the previous scene off the table.
The fog of war is enforced by what is drawn
([`playerView.ts`](src/map/render/playerView.ts)): the map data never leaves
the GM's browser, the fog is always drawn and sealed back to full strength
after its blur, objects anchored under full fog are not drawn at all, a live
change goes out when the GM presses **Sync** (or Ctrl+Enter), unless they
turned on automatic sync, which waits for the map to be still for their own
two waits — after any change, and after one that uncovers fog; an undo inside
the wait sends nothing — and an
update that uncovers more than a set share of the map, or clears it, is held
until the GM says yes. The GM can also keep a live map's landmarks, tokens and
labels off the players' picture, one by one or a whole kind, from the table's
map list: the choice rides the table's beat to the Map Maker, which draws the
picture players already have again without them — never the map as it is now,
which may hold edits not yet synced.
A live update sends only **what changed**: the Map Maker draws the players'
whole picture again (the terrain's geometry is kept between draws, so this
takes well under a second), compares it with the picture players have in
256 px squares, and sends the changed squares as pieces cut out of it. The
table uploads each piece as a file and announces the whole list over the
picture (`mapp`); players lay the pieces over their copy in order, so they see
the new picture pixel for pixel without downloading it again. The picture goes
whole when it is new to the table, when most of it changed, or after 48
pieces; a table that cannot lay the pieces (reloaded, or it lost the picture)
answers no, and the Map Maker sends the picture whole at once. Only pixels
travel either way.

**The music** ([`src/table/music/`](src/table/music/)) is never streamed. Every
browser holds its own copy of each track — a file reaches the relay and the
players once it is on a deck, or ahead of time if the GM preloads it (the
cloud on its row, `pre` on the wire); a WAV, FLAC or high-bitrate file is
re-encoded to Opus in WebM by the GM's own browser when it is added
([`compact.ts`](src/table/music/compact.ts), WebCodecs, with Cues so it seeks
at once); when the music's share is full the GM's page takes the least
recently used track off the relay, never one on a deck;
YouTube links in each player's own YouTube player, kept on the page for its
sound but never shown — and the GM publishes only
what the two decks (Background and Scene) are doing — a track is on one deck
at most, and its deck button pressed again takes it off: track, playing or not,
and "`pos` seconds in at table-clock time `ref`". The table clock is the relay's
([`clock.ts`](src/table/clock.ts)): every browser pings it NTP-style over its
socket, and the relay answers the sender alone. Each browser steers its own
player to where the clock says the deck should be — jumping when far out,
playing up to 5% faster or slower when a little out, and learning how late its
player starts so a jump lands on time. A YouTube player told to start is left to
load (a few seconds, longer each try) rather than told again, which would
restart its download — on a slow link it never got going — and one that
still cannot catch up after three jumps plays where it is, a few seconds
late, rather than stutter. A YouTube video's length is learnt only from the
player once it really holds that video. Starts are scheduled 1.2 s ahead, and a
**ready check** holds a start until every player has the track and has enabled
sound, or until the GM starts anyway. The media clock already counts the
output's own delay, so Bluetooth headphones need no setting of their own. A
track's title reaches the players only once the GM reveals it; until then it
goes out empty. A deck can fade: the fade travels in the deck's state as a
start time on the table clock and a length, so every browser sweeps its own
volume in step, and a fade-out ends in the pause or stop it was for.

### Characters and the fight

**A player's own character** sits in the side column
([`CharacterPanel.tsx`](src/components/table/CharacterPanel.tsx)): a trainer
from this browser's working set — the same `pokerole_working` the License and
the cards use on this origin — drawn with the GM roster's rows and the move
panel ([`MoveTip.tsx`](src/components/gm/MoveTip.tsx), shared with the GM
screen's `MovePanel`). Its quick rolls are ordinary requests to the GM, now
able to carry a `bonus` (initiative), `pain` and a target `need`; every
receiver still recomputes total, successes and net from the faces. The game
database is loaded only for this panel, after joining.

**The fight** is run in the GM screen's combat tracker, which keeps turns
([`src/gm/turns.ts`](src/gm/turns.ts)): five actions a Round, taken one turn
at a time in passes, a delay reordering one pass only. The GM puts one fight
on the table; the GM screen and the hosting table tab talk over a second
same-origin channel ([`src/lib/combatLink.ts`](src/lib/combatLink.ts)), and
the table ([`combatShare.ts`](src/table/combatShare.ts)) shows players a turn
strip — names, faces, order, whose turn, and counts only on their own
characters. Players enter with an initiative the host rolls; their characters
reach the GM screen as cut-down copies ([`slim.ts`](src/table/slim.ts),
`GmState.tablePcs`, the `p:<member>:<key>` token), kept in step both ways:
the player's sheet whenever it changes, the GM's edits as values with an id
the player acknowledges. A player may pass, delay or spend actions only for
combatants the strip marks as theirs, checked on the host and again in the
GM screen. One GM screen tab runs the link, under a Web Lock, and it is the
tab in use: a tab that becomes visible or takes focus steals the lock. Each
person picks a colour on joining ([`colors.ts`](src/table/colors.ts)) that
their name, rolls, strip portraits and GM-screen copies wear. Rolls from a
sheet are set up in the dice controls and thrown by Roll, on both pages, so a
modifier can still change the dice; a player's attack, Evasion or Clash in
the fight lights the GM's combat row ([`rollPings.ts`](src/gm/rollPings.ts)).
The relay is unchanged.

### The GM's sheets and gifts

**A roster trainer can be shared** with the table, whole, team included
([`npcShare.ts`](src/table/npcShare.ts)). The GM screen only writes who sees
it and who may change it (`GmState.npcShares`, the menu in
[`NpcShareMenu.tsx`](src/components/gm/NpcShareMenu.tsx)); the hosting table
in the same browser reads that, and the trainer, straight from localStorage.
What goes out is the trainer in pieces — the trainer itself, and each team
Pokémon by its uid — deflated ([`zpart.ts`](src/table/zpart.ts)), only the
pieces that changed, after 1.5 s without a further change. Nothing goes at
rest; someone arriving gets every shared trainer whole, and a copy that
missed a piece asks for it again (`npcwant`). Pictures go once through the
file store, by hash. PC boxes and bookmarks are never shared.

On a player's page each shared trainer is a working set of its own,
`pokerole_table_npc_<id>`, listed in `pokerole_table_npcs`
([`npcMode.ts`](src/state/npcMode.ts)). The License and the card opened with
`?npc=<id>` take that key as their `WORKING_KEY`, so they edit it with no code
of their own; read only, their stores refuse every change. A player allowed
to edit has their changes sent back the same way (`npcset`), and the GM's
table writes them into the GM's working set, where the GM screen, the
License and the cards see them — which is why the License now follows
`storage` events. A piece edited and not yet sent is never overwritten by
one arriving.

**A trainer shared with chosen players, a gift and a player's edits are sealed
to whoever they are for** ([`private.ts`](src/table/private.ts), kind `priv`):
the body under a key of its own, that key sealed to each recipient's ECDH
half. Everyone else sees that something was sent and to whom, never what. The
pictures on such a sheet are the exception: they are in the table's files,
under the room key.

**A wild Pokémon can be given** to a player (`GmState.gifts`, `gift`): they
pick a trainer and it goes to the first empty team slot, else a PC box
([`addMonToTrainer`](src/state/boxes.ts), which the License's Capture uses
too). The answer (`giftr`) is kept in `pokerole_table_gift_results` until the
GM screen applies it: accepted, the wild leaves the roster. The relay is
unchanged.

### The sheet watch

**The GM sees what players do to their own trainers**
([`watch.ts`](src/table/watch.ts), [`watchSheet.ts`](src/table/watchSheet.ts)).
A player's page sends the trainer it plays at the table (and the one in a
fight) as a cut-down copy — no pictures, notes or screen preferences —
deflated, in one or two `wsh` frames, after 3 s without a further change
(10 s at most), when the GM's page starts again, and before a Leave, which
now sends `bye`. Nothing goes at rest. The GM's table keeps the latest copy
of each in `pokerole_table_watch_sheets` and diffs every new one against it:
a rise is a warning unless the GM's own `pcop`, a potion spent (2 / 4 / 14
HP, a charge 1), a gift or a Mega Evolution explains it; a fall is
information. Each line says whether it happened in a fight (with its Round),
out of one, or away from the table — the first copy after a return is
compared with the last one seen. The log is `pokerole_table_watch`, forgotten
with Close table; the GM screen's bell ([`WatchBell.tsx`](src/components/gm/WatchBell.tsx))
reads it from storage. **Compare** sets a player's latest copy beside the
GM's roster trainer with the same id (else the same name, else the one the
GM picks); it also runs when a player arrives and when they leave. Players are shown nothing. **Sync**, from Compare,
writes the player's copy into the GM's trainer
([`watchSync.ts`](src/table/watchSync.ts)): only what came whole — a field
equal to the GM's is untouched, so pictures and notes stay; one that may have
been cut on the way is left and named; team Pokémon are matched by uid, and
one on only one team is named, not added or removed. The panel shows the log
as one folded row per trainer (name and count), scrolling inside past 18rem. The copy is the
player's browser's word: it catches edits made with the app, not an altered
page. The relay is unchanged.

The table's guided tour (one for the GM, one for players) is the shared one
described under [Guided tours](#guided-tours); its steps are in
[`tour/steps.tsx`](src/components/table/tour/steps.tsx), and the GM's map and
fight steps carry a live line that turns green once the Map Maker or the GM
screen reaches the table from another tab.

## The Contact Center

`contact-center.html`: bug reports, suggestions and requests, in three tabs.
The posts are the repository's **GitHub issues** — GitHub keeps them, everyone
reads them, anyone with an account writes one, and only the owner edits, labels,
closes or deletes someone else's. There is no database of ours.

- `src/contact/` — `config.ts` (repo, worker URL, the `?ghapi=&ghauth=&cworker=`
  test seam, inert off localhost), `github.ts` (the REST calls; the list is kept
  a minute in `pokerole_contact_cache`, since an anonymous reader has 60 calls an
  hour), `auth.ts` (sign-in), `sanitize.ts` (GitHub's `body_html`, filtered again
  by allowlist before it reaches the page), `categories.ts` (the three forms).
- `src/components/contact/` — the list, one post with its replies, the form.
- **Sign-in** is a GitHub App's web flow with PKCE. The code is traded for a
  token by `contact-worker/` (a Cloudflare Worker apart from the relay), the one
  place the App's client secret lives; it asks with `repository_id`, so a token
  reaches this repository only, and only issues. The token (8 h, renewed with a
  6-month refresh token) is in `pokerole_contact_auth`. Drafts survive the trip
  to GitHub and back (`pokerole_contact_draft_*`). Without the worker's secrets,
  or from `file://`, the page reads and links to GitHub's own forms instead.
- **Labels.** GitHub drops labels sent by a user without push access, so a post
  from the page carries `<!-- pds-contact:<kind> -->` in its body and is sorted
  by it; `.github/workflows/contact-labels.yml` on `main` turns it into the label.
  Posts from github.com get theirs from `.github/ISSUE_TEMPLATE/` (also `main`),
  whose questions and headings are the page's own, so both read alike.
- The owner, signed in, gets Mark resolved / Close, not planned / Reopen.

`contact-worker/README.md` has the App's settings and the harnesses.

## Homebrew Pokémon

A species made on the Pokémon card (the flask among the tools, or Create a
Homebrew Pokémon on the empty card): name, dex number, category, art, typing,
gender, attributes and limits, Base HP, the four ability slots, the learnset by
rank, evolutions, and moves and abilities of its own.

- `src/data/homebrew.ts` — the library (`pokerole_homebrew`), the cleaning of
  anything read from a file, and `attachHomebrew`, which the loader calls: each
  homebrew goes to the FRONT of `data.pokemon`, its moves and abilities into
  theirs. Every page then finds it by id or name like any other species, so
  nothing downstream knows the difference.
- **Ids start `hb-`**, and so does `Image` (`hb-….png`). `lib/sprites.ts` and
  the card's sprite panel ask `homebrewLook(image)`: each set (Home, Book, Box,
  Token) draws its own uploaded art (`Arts`, WebP data URLs, 256 px at most),
  else that set of the official species it borrows (`SpriteOf`), else another
  set's art, else a Poké Ball.
- `Tier` is the kind of Pokémon (Legendary, Mythical, Ultra Beast, Paradox, or
  '' for Normal), one at a time; `Legendary` is set for every tier but Normal,
  as the dex's own flag is.
- The editor's species, move and ability fields are `Combo`
  (`HomebrewFields.tsx`), the card's suggestion panel in a portal: a
  `<datalist>` opens as the browser's own grey box. Types are `TypePicker`.
- **Files carry their species.** `trainerJson` writes `homebrewSpecies` (every
  homebrew on the team and in the boxes, plus what they evolve from or into);
  `wildPayload` does the same; `normalizeState`, the wild import, the License's
  capture and the GM roster's import adopt them. The newer copy (`Updated`)
  wins. A homebrew the browser has never seen opens a notice on the card, never
  another species: a trainer's card would save that species over its slot.
- A name the official dex uses is refused by the editor and marked
  "(Homebrew)" when it arrives in a file, since evolutions go by name.
- `Number` is 0, so the GM's generator never rolls one.
- Not carried: the rolling table's messages (a player's homebrew shows as an
  unknown species to a GM in another browser) and the GM session file.

`src/components/card/HomebrewHub.tsx` is the library window,
`HomebrewEditor.tsx` the editor. Harnesses: `.verify/homebrew-test.mjs` (the
data layer in Node, bundle from `homebrew-entry.ts`), `homebrew-e2e.mjs`
(three browsers), `homebrew-license.mjs`, `homebrew-view.mjs [412 915]`.

## Guided tours

Every page has a spotlight tour of a minute or so — one part lit, the rest
dimmed and blurred, a card explaining it — weighted towards what is easy to
miss: the License's equipment and coin purse, the card's pinned moves and
social view, the GM board's rearranging and Shift-steps, the Map Maker's mouse
shortcuts and fog. It is offered the first time a page is opened and replayed
from the **?** beside each page's Home button.

- [`src/lib/tour.ts`](src/lib/tour.ts): the tour ids, the steps' type, the
  store, and whether to ask — this browser's own preference,
  `pokerole_tours` = `{ never: page[], seen: tour[] }`. "Not now" asks again on
  the next load; "Don't ask again" is per page. Headless Chrome is never asked
  (every harness and the pixel comparison run there), unless the page sets
  `__PDS_TOUR__`.
- [`src/components/common/Tour.tsx`](src/components/common/Tour.tsx):
  `GuidedTour` (the question and the overlay), `TourButton`, and
  `useFirstTimeTour`, which waits until no dialog of the page's own is open.
  The overlay is a click-proof shield, a blurred veil with the hole cut by an
  even-odd `clip-path`, and the card; a frame loop follows the target, since
  pages are live. While a tour runs no key reaches the page.
- Each page's steps sit beside its app: `license/tourSteps.tsx`,
  `card/tourSteps.tsx`, `gm/tourSteps.tsx`, `map/tourSteps.tsx`,
  `table/tour/steps.tsx`. A step names its target by selectors — the first
  VISIBLE match wins, or every match with `union` — and may hold a folded
  panel open (`unfold`), pick a view (`view`: the table's Map / Table, the GM
  board's tab on a phone), or be left out when its target is absent
  (`optional`). The step's id is on `<html>` as `data-tour-step`, so CSS can
  show what only a hover would (the License's Equipment button).
- [`src/styles/shared/tour.css`](src/styles/shared/tour.css), imported by every
  page, themed from the page's own tokens like the tooltip and the update bar.

## Phones and tablets

The three original pages were built for a window that could spare 60px of
padding at the top and 1240px across. They are also, increasingly, opened on a
phone at the table. `src/styles/responsive/` adapts them without a second
layout to maintain.

Everything keys off two attributes that [`src/lib/device.ts`](src/lib/device.ts)
stamps on `<html>` before React mounts:

| Attribute | Values | Answers |
|---|---|---|
| `data-device` | `phone` ≤640px · `tablet` ≤1180px · `desktop` | how much room there is |
| `data-pointer` | `coarse` · `fine` | what is doing the pointing |
| `data-orient` | `portrait` · `landscape` | which way up |

Splitting size from pointer is the point. A desktop window dragged narrow
should stack like a phone — that is a size question — but must **not** grow
finger-sized buttons, because the mouse is still a mouse. Keying both off one
breakpoint is why so many sites turn chunky when you resize them.

| File | Scope |
|---|---|
| `responsive/base.css` | All four pages: safe-area insets, the 16px input floor, touch hit areas |
| `responsive/sheets.css` | Trainer's License and Pokémon card |
| `responsive/gm.css` | GM screen, including the phone tab bar |
| `responsive/table.css` | Rolling table |

Three things it fixes that no amount of narrowing does on its own:

- **iOS zoom-on-focus.** Safari zooms the page in when a field with a font
  under 16px takes focus and never zooms back out. It is a property of the font
  size alone, and the fix is a 16px floor — not `maximum-scale=1`, which takes
  pinch-zoom away from people who need it.
- **Touch drag-and-drop.** HTML5 `draggable` never fires from a finger, so the
  GM board's panels, the card's move list and the PC storage boxes were inert
  on every phone and tablet. [`src/lib/touchDrag.ts`](src/lib/touchDrag.ts) adds
  a long-press route into the same `onReorder` the native path uses.
- **The GM board.** Six 390px panels side by side is right on a 10.5" tablet
  and wrong on a 412px phone, where five of them sit off-screen with nothing to
  say so. On a phone the board becomes one panel behind a tab bar
  ([`src/gm/phoneBoard.ts`](src/gm/phoneBoard.ts)); panels stay mounted and
  hidden so none loses its scroll position or a half-typed field.

## Stored data, checked and kept

Everything the app remembers is in the browser until it is written to a file,
and what is stored comes from places that promise nothing: files edited by
hand, session files from someone else, the rolling table.

- **Kinds are checked on load** ([`src/state/coerce.ts`](src/state/coerce.ts)).
  `normalizeState`, `normalizeCardSheet`, `normalizeGmState` and the GM
  screen's reading of the working set put every value the pages read to the
  kind they expect: a sound value is left exactly as it is, a convertible one
  converted, anything else dropped for the default. A sheet that was fine
  comes out identical, which keeps a loaded trainer equal to its own file.
  Data from another browser (a shared trainer's pieces, a gift) goes through
  the stricter `strictSheet` / `strictTrainerFields`: known fields only,
  bounded, and never a picture's address.
- **A page that cannot be drawn says so**
  ([`PageBoundary.tsx`](src/components/common/PageBoundary.tsx), around every
  page's root): a copy of the browser's data to download, a repair of the
  stored sheets, and the stored entries one by one. Before it, one bad value
  was an empty page on every reload.
- **A full storage is said out loud** ([`src/lib/storageUse.ts`](src/lib/storageUse.ts)).
  The stores' warnings reach a dialog on the License, the GM screen and the
  card. While the last write was refused, nothing is read back from storage
  (`storageBehind`), so Save All writes what is on screen. Custom art is
  embedded as WebP. `navigator.storage.persist()` is asked for once there is
  a trainer.
- **One file a trainer** ([`trainerIO.ts`](src/state/trainerIO.ts)). A new
  trainer cannot take a name already in the folder, and Save All never
  writes over a file that holds another trainer; two trainers found on one
  file are parted.
- **Opening a folder asks first** when the browser holds changes the files do
  not (`adopt` in [`SessionContext.tsx`](src/state/SessionContext.tsx)). Each
  stored trainer carries a mark of its last saved text (`StoredTrainer.saved`),
  which the cards, the GM screen and the table leave alone when they change
  its data — so "changed since its last save" can be told on any later visit.
- **The GM screen follows its other tabs** (`GmStore.syncFromStorage`): a
  stored board that is not this tab's own write is taken in, not written over.

## The store pattern

The original pages kept one mutable global and called a render function after
changing it. That shape is preserved rather than rewritten into reducers: the
editing logic ported across unchanged, and React subscribes through
`useSyncExternalStore` instead of the page calling `renderAll()` by hand. Each
store is a plain object plus a version counter; `store.update(fn)` mutates and
bumps it. See [`src/state/store.ts`](src/state/store.ts),
[`src/card/store.ts`](src/card/store.ts), [`src/gm/store.ts`](src/gm/store.ts).

Re-rendering the whole tree on every keystroke is well within budget — the pages
this replaces rebuilt entire panels with `innerHTML` on each one.

## Printing the sheets

The card and the License print a sheet made for paper, not the page
([`src/components/print/`](src/components/print/)). `PrintDialog` draws it into
`#print-root`, a direct child of `<body>`, while its dialog is open or, for
Ctrl+P, inside `beforeprint`; `styles/print/sheet.css` hides everything else in
print. Print waits for the pictures. The title becomes the PDF's file name for as
long as the print lasts. `PokemonPrint` is a pure function of a species and a
sheet, which is how the License prints each team member's too.
`.verify/print.mjs` reads the PDFs back.

## The build

```sh
npm install
npm run dev      # dev server; pages at /trainer-license.html
npm run build    # writes the three pages and assets/ into PDS React Develop/
npm run deploy   # builds, then assembles + audits PDS React Deploy/
```

`npm run build` runs Vite **once per page** and emits a **classic script**, not an
ES module. Both are forced by the same requirement: the app is opened by
double-clicking the `.html`, and a browser refuses to load an ES module over
`file://` on CORS grounds. A classic script has no such restriction, but Rollup
will not code-split an `iife` — hence one self-contained bundle per page, and
hence one pass each. A build plugin in [`vite.config.ts`](vite.config.ts) then
flattens the emitted path, rewrites the relative URLs, and swaps `type="module"`
for `defer` (a classic script is not deferred, so without it React would run
before `#root` exists).

`dist-pwa/` is only the staging folder the build assembles in. The product is
`PDS React Develop/`.

In dev, `/trainer-license.html` is rewritten onto `src/pages/trainer-license.html`,
so the dev server shows live sources rather than the built file sitting in
`PDS React Develop/`.

## Publishing

`npm run deploy` builds and assembles `PDS React Deploy/` here, on `dev-source`;
that folder is committed to the orphan `gh-pages` branch. The workflow there
(`.github/workflows/deploy-pages.yml`) runs on every push to `gh-pages` and only
uploads the committed folder as the Pages artifact: nothing is built on GitHub.
The repo's Pages **Source must be set to "GitHub Actions"**.

`scripts/make-deploy.mjs` copies by allowlist rather than copy-then-delete, so
anything new in the develop folder is excluded until it is named. It then
re-audits the finished folder and exits non-zero — deleting the output — if it
finds a PDF, a trainer `.json`, anything under `Custom Images/`,
`app-data/build/`, or a file under `vendor/` that is neither a font nor a
style sheet. A leak fails the workflow instead of reaching the web.

Two behaviours differ once hosted, both keyed off `isHostedOrigin()` in
[`src/data/paths.ts`](src/data/paths.ts): the update check goes silent, because
the service worker already fetches the new version on the next load; and the
manual buttons explain that the Core Book PDF is not part of the site instead of
opening a 404 tab. The comparison harness serves over http, so it sets
`window.__PDS_ASSUME_DISK__` on both pages to keep comparing like with like.

There is deliberately no `.nojekyll`: the Actions path never runs Jekyll, and
`upload-pages-artifact` drops dotfiles unless `include-hidden-files` is set, so
the file would vanish from the upload without a word.

## Verification

There is no test runner. Two harnesses stand in for one, both measuring the port
against `legacy/`, which holds the three original pages.

```sh
npm run verify       # logic: ~214k comparisons against the original functions
npm run compare-ui   # pixels: 22 views, original vs React
```

`verify` slices the original functions out of the legacy HTML with esbuild and
runs them beside the ported modules on the same inputs — pool maths, move totals,
the type chart, theme derivation, generated names, ailment text and cure rolls.

`compare-ui` seeds both versions with the same trainer and GM board, drives each
to a given view (opening dialogs, hovering a flag), screenshots both in headless
Chrome and counts differing pixels. Sprite compositing is not bit-for-bit
reproducible between runs, so each view measures its own noise floor by shooting
the original twice; a real regression measures in the tens of thousands of pixels
against a floor in the hundreds.

Both need only Node. `compare-ui` also wants Chrome and ImageMagick.
