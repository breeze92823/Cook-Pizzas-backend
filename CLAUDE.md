# Cook Pizzas — BACKEND (game server)

Frontend (3D client): `../Cook-Pizzas` (its `src/net/`). Colyseus 0.18, no database (the kitchen
saves in the browser's localStorage; nothing is persisted here).

- `npm start` (tsx watch, port 2567), `npm run build` (tsc -> `build/`), `npm test` (mocha +
  `@colyseus/testing`, one shared booted server in `test/server.ts`; the Bloxity API is faked with
  `setVerifierForTest`). Node >= 22. `/health` for Bloxity hosting; `/monitor` + playground dev-only.
- One room, `pizzeria` (`src/rooms/PizzeriaRoom.ts`, state `src/rooms/schema/PizzeriaState.ts`),
  **max 4 players** (`ROOM_MAX_CLIENTS` in `src/constants.ts`). The client joins through the Bloxity
  matchmaker: `Legion.SDK.net.resolveEndpoint("cook-pizzas")` -> `new Client(endpoint).joinOrCreate("pizzeria", { token, name, pfp, title, avatar, pose })`.
- Identity (`src/auth.ts`): the join `token` (Legion.SDK.auth.getToken()) is verified with
  `POST {BLOXITY_API_URL}/v1/auth/game-token/verify` `{ gameSlug }`. Only the API's `user._id` /
  name / pfp are used; no token, a 401 or an unreachable API = guest (`userId` ""). A client-sent id
  is never trusted. `identify` re-verifies after a sign-in / sign-out mid-session.
- Roster `PlayerState` (what every client draws, `src/net/remotePlayers.js`): `userId`, `name`,
  `signedIn`, `pfp`, `title` (role over the name tag), `avatar` (Bloxity look JSON
  `{ equipped, proportions, outfitKey }`, opaque, max `AVATAR_MAX_LEN`), `zone` ("lobby" | "kitchen":
  clients only draw players in their own zone), `x y z yaw speed vy grounded` (bounded by
  `POSE_BOUNDS`), `hold` ("" | "item" | "carry" | "gun"), `pad`, `team`.
  Messages: `pose` (~10/s, only when changed), `avatar` { avatar }, `title` { title }, `identify`.
- Lobby team pads (`PadState` x `PAD_COUNT` = 3, the client's LOBBY.pads 0..2; pad 3 is the solo
  PLAY pad, client-only). Phases `idle -> picking -> queue -> starting -> idle`:
  `padEnter` { pad } on an idle pad makes you the owner (`picking`, `PAD_PICK_SECONDS`, then the pad
  frees with `padRefused` reason "timeout"); the owner's `padSize` { size 1..4 } starts at once when
  the team is already that big (size 1 = solo), else `queue` (`PAD_QUEUE_SECONDS`; others may
  `padEnter`; full or out of time -> start). Start sends `start` { pad, team, members } to every
  member (they enter the kitchen together) and shows `starting` for `PAD_START_SECONDS`.
  `padFriends` { on, friends: [userId] } (owner; the client's SDK friend list) keeps non-friends out.
  `padLeave` (or walking into the kitchen) leaves; an owner leaving hands the pad to the next member
  (friends-only switches off). Refusals: `padRefused` { pad, reason: "busy" | "full" | "friends" |
  "kitchen" | "timeout" }. Tests: `test/Pizzeria.test.ts`.
- Dropped connections keep the seat `RECONNECT_SECONDS` (Colyseus auto-reconnect on the client).
- `src/constants.ts` must match the client's `NET` in `src/config.js` (room name, max players,
  pad count / sizes). A contract change goes in both projects.
- CI/CD: `.github/workflows/deploy.yml` tests on PRs and pushes to `main`/`dev`; pushes also build +
  push a GHCR image and deploy to Bloxity hosting (`main` = prod, `dev` = dev), sending
  `roomSize` and `seatCap` = `ROOM_MAX_CLIENTS` (4) read from `src/constants.ts`. Needs repo
  var/secret `LEGION_GAME_ID` (= `cook-pizzas`) and secret `LEGION_DEPLOY_TOKEN`. After the first
  push, make the GHCR package public.
