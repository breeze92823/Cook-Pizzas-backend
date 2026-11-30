# Cook Pizzas — BACKEND (game server)

Frontend (3D client): `../Cook-Pizzas` (its `src/net/`, `src/progress.js`). Colyseus 0.18 + MongoDB
for signed-in players' saves (`src/db.ts`: Bloxity hosting injects `MONGODB_URI`; unset/unreachable =
no persistence, the client keeps its localStorage save).

- Saves (`src/saves.ts` `SaveKeeper`, used by BOTH rooms; `src/save.ts`): the client sends `ready` once its handlers are bound;
  after the identity is verified the server answers `progress { save }` / `noProgress` / `serverError`
  (held until `ready`). `saveProgress { save: { profile, kitchen } }` is accepted only for a verified
  account whose load answered; `sanitizeSave` clamps numbers, keeps id slugs and drops unknown keys
  (**every client `profileDefaults()` / `kitchenDefaults()` key must be listed there**). A second
  session on the same account takes over saving (the older one gets `serverError`). Guests are
  never saved. Each room loads the save again on join (lobby -> kitchen -> lobby are new connections);
  the client treats a second load as a rejoin and pushes its newer copy. Tests: `test/Save.test.ts`
  (fake collection via `__setPlayersForTest`).
- Leaderboards (`src/leaderboards.ts`, must match the client's `LEADERBOARDS`): sold + earned (weekly
  sums of what accepted saves gained) and bestnight + rebirths (bests), flushed every 15 s to
  `/v1/leaderboards/hosted/{gameId}/report`; no-op without `BLOXITY_REPORT_TOKEN`.

- `npm start` (tsx watch, port 2567), `npm run build` (tsc -> `build/`), `npm test` (mocha +
  `@colyseus/testing`, one shared booted server in `test/server.ts`; the Bloxity API is faked with
  `setVerifierForTest`). Node >= 22. `/health` for Bloxity hosting; `/monitor` + playground dev-only.
- ONE room, `lobby` (`src/rooms/LobbyRoom.ts`, state classes in `src/rooms/schema/PizzeriaState.ts`,
  shared player code in `src/players.ts`), **max 20** (`ROOM_MAX_CLIENTS` = `LOBBY_MAX_CLIENTS`): the
  night street, the team pads AND every team's kitchen. The client joins through the Bloxity matchmaker:
  `Legion.SDK.net.resolveEndpoint("cook-pizzas")` -> `new Client(endpoint).joinOrCreate("lobby", { token, name, pfp, title, avatar, pose })`.
  - **Never add a second room for teams.** Bloxity relays each connection to one room: a room made with
    `matchMaker.createRoom`, or one a client `create`s through a second `resolveEndpoint`, answers
    "room not found" (that bug once left every player in one shared kitchen). Teams live in
    `src/teams.ts` (`Teams`): a pad start makes its members a team (`PlayerState.team` = team id,
    `seat` = pad order, `LobbyState.teams[id]` = `TeamState { size, ovens, goalDone, goalCount }`) and
    sends each `start` { pad, team, size, members }. Clients draw only players with their own team in
    the kitchen and only `team ""` on the street. `leaveTeam` (the kitchen's LOBBY button) or leaving
    for good takes a chef off the team; the last one out deletes it. A chef on a team gets `padRefused`
    "kitchen" on a pad and `solo` is ignored. Team messages (`sale`, `skipIntro`, `prepStage`,
    `ovenLoad` / `ovenPull` / `ovenTake`) act on the sender's team, and team broadcasts (`teamGoal`,
    `introSkip`, `ovenPulled`) go to its members only. Tests: `test/Oven.test.ts`, `test/Team.test.ts`,
    `test/Rooms.test.ts` (`test/teams.ts` `formTeam` helper).
- Identity (`src/auth.ts`): the join `token` (Legion.SDK.auth.getToken()) is verified with
  `POST {BLOXITY_API_URL}/v1/auth/game-token/verify` `{ gameSlug }`. Only the API's `user._id` /
  name / pfp are used; no token, a 401 or an unreachable API = guest (`userId` ""). A client-sent id
  is never trusted. `identify` re-verifies after a sign-in / sign-out mid-session.
- Progression extras: `PlayerState.hat` (cosmetic hat id, join option `hat` + `hat { hat }` message,
  `applyHat`). Team goal: `TeamState.goalDone` / `goalCount` (= `TEAM_GOAL_PER_SEAT` x size); each
  member's `sale` counts once per `SALE_MIN_MS`; reaching it sends the team `teamGoal { count }` once.
  Intro cutscene SKIP: `skipIntro` (once per member) sends the team `introSkip { votes, total }`; the client skips when votes >= total (a member leaving re-sends). `save.ts` keeps the client's achievements / book / quests / cosmetics / counters / rating /
  tutorial / dayStats fields (bounded). Tests: `test/Team.test.ts`.
- Kitchen co-op stations (`test/Oven.test.ts`): `PlayerState.seat` (pad order 0..3 when the team starts = the chef's prep spot) and `prep` (`prepStage` { stage }, `PREP_STAGES`). The shared oven `TeamState.ovens` (`OvenSlot` x size, `src/teams.ts`, ticked every `OVEN_TICK_MS` by `stepSlot`: idle -> load -> bake -> done -> unload -> ready): `ovenLoad` { slot, tag, golden, recipe, prepTime, bake } into an idle slot (else `ovenRefused` { kind: "load", tag }); `ovenPull` { slot } by anyone on the team while done (bake score: perfect within `OVEN_PERFECT_S`, else `OVEN_OVERBAKE`; sends the team `ovenPulled`); after `OVEN_OVERDONE_S` it burns by itself (`ovenPulled` { burnt: true }); `ovenTake` { slot } when ready by the owner, or anyone once `reserve` (`OVEN_RESERVE_S`) ran out or the owner left -> `ovenTaken` with the pizza's data to the taker. Keep the `OVEN_*` values in step with the client's `KITCHEN.quality` / `ovenShare`.
- Classes: the lobby rolls class spins (`classSpin { id, count 1|3 }` -> `classSpinResult { id, rolls }`,
  `rollClass` in `players.ts`, weights `CLASS_ODDS` in hundredths of a percent, one request per
  `CLASS_SPIN_MIN_MS`); the client pays the Wins. `PlayerState.outfit` = the worn class outfit (join
  option `outfit` + `outfit { outfit }`, known ids only). `save.ts` keeps `outfitOn`.
  Tests: `test/Classes.test.ts`.
- Roster `PlayerState` (what every client draws, `src/net/remotePlayers.js`): `userId`, `name`,
  `signedIn`, `pfp`, `title` (role over the name tag), `avatar` (Bloxity look JSON
  `{ equipped, proportions, outfitKey }`, opaque, max `AVATAR_MAX_LEN`), `x y z yaw speed vy grounded`
  (bounded by `POSE_BOUNDS`), `hold` ("" | "item" | "carry" | "gun"), `pad`, `team` / `seat` / `prep`
  (teams above). Messages: `pose` (~10/s, only
  when changed), `avatar` { avatar }, `title` { title }, `identify`, `ready`, `saveProgress`.
- Lobby team pads (`PadState` x `PAD_COUNT` = 3, the client's LOBBY.pads 0..2; pad 3 is the solo
  PLAY pad: it sends `solo` -> a 1-seat team). Phases `idle -> picking -> queue -> starting -> idle`:
  `padEnter` { pad } on an idle pad makes you the owner (`picking`, `PAD_PICK_SECONDS`, then the pad
  frees with `padRefused` reason "timeout"); the owner's `padSize` { size 1..4 } starts at once when
  the team is already that big (size 1 = solo), else `queue` (`PAD_QUEUE_SECONDS`; others may
  `padEnter`; full or out of time -> start with whoever is in). Start sends each member `start`
  (above: the host opens the kitchen) and shows `starting` for `PAD_START_SECONDS`.
  `padFriends` { on, friends: [userId] } (owner; the client's SDK friend list) keeps non-friends out.
  `padLeave` (or leaving the lobby room) leaves; an owner leaving hands the pad to the next member
  (friends-only switches off). Refusals: `padRefused` { pad, reason: "busy" | "full" | "friends" |
  "timeout" }. Tests: `test/Rooms.test.ts`.
- Open Rooms (Bloxity game page list with Join buttons): `src/roomReporter.ts` `installRoomReporter()`
  (called in `index.ts` after `listen`) posts every 2 s `POST {MATCHMAKER_REPORT_URL}/{BLOXITY_GAME_ID}/rooms`
  (Bearer `BLOXITY_REPORT_TOKEN`) with `{ podName, players, rooms: [{ colyseusRoomId, name, clients,
  maxClients, locked, private, started, metadata }] }` from `matchMaker.query({})` (the lobbies; a lobby
  count includes the chefs cooking in its team kitchens). Missing env = off, and the
  pod log says which variable is missing (`[rooms] Open Rooms reporter off (not set: ...)`). Without it
  the game page shows no rooms. Test: `test/RoomReporter.test.ts`.
- Dropped connections keep the seat `RECONNECT_SECONDS` (Colyseus auto-reconnect on the client).
- `src/constants.ts` must match the client's `NET` in `src/config.js` (room names, lobby size,
  team max, pad count / sizes). A contract change goes in both projects.
- CI/CD: `.github/workflows/deploy.yml` tests on PRs and pushes to `main`/`dev`; pushes also build +
  push a GHCR image and deploy to Bloxity hosting (`main` = prod, `dev` = dev), sending
  `roomSize` and `seatCap` = `ROOM_MAX_CLIENTS` (the lobby size, 20) read from `src/constants.ts`. Needs repo
  var/secret `LEGION_GAME_ID` (= `cook-pizzas`) and secret `LEGION_DEPLOY_TOKEN`. After the first
  push, make the GHCR package public.
