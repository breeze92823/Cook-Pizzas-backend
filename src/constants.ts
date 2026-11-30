// Cook Pizzas server tunables. Keep the contract values in step with the client's src/config.js
// (NET) by hand.

// Two kinds of room:
// - `lobby`: the shared night street. The deploy workflow sends ROOM_MAX_CLIENTS as `roomSize`
//   (Bloxity matchmaker: 2..100), so the matchmaker fills lobbies of this size and opens another
//   when one is full. Players form teams on the pads here.
// - `kitchen`: one PRIVATE room per team, sized to the team (1..TEAM_SIZE_MAX). When a pad starts
//   the lobby makes one ticket per member; the team's host creates the room with them (through the
//   Bloxity matchmaker, so the others can reach it through its relay) and only that team can join.
export const ROOM_MAX_CLIENTS = 20; // lobby size (keep the name: deploy.yml reads it)
export const LOBBY_MAX_CLIENTS = ROOM_MAX_CLIENTS;
export const TEAM_SIZE_MAX = 4; // players per kitchen, the local player included
// A kitchen nobody reaches within this time closes (the team's clients failed to join).
export const KITCHEN_JOIN_SECONDS = 30;
// The team's host opens the kitchen (client.create through a freshly resolved Bloxity endpoint) and
// tells the lobby where it is (`kitchenOpen` { team, where }); the lobby relays that to the other
// members. A host that has not answered within this time = the team cooks offline (`startFailed`).
export const KITCHEN_OPEN_SECONDS = 20;
// `where` = "<relayRoomId>~<colyseusRoomId>" on Bloxity, or the bare room id (local dev).
export const WHERE_PATTERN = /^[A-Za-z0-9_-]{1,64}(~[A-Za-z0-9_-]{1,64})?$/;
// Team goal in a kitchen: this many pizzas per seat, counted from every member's `sale`; a member
// may count at most one sale per SALE_MIN_MS (a pizza takes far longer than that).
export const TEAM_GOAL_PER_SEAT = 12;
export const SALE_MIN_MS = 2000;

// The team's shared oven (KitchenState.ovens, one pizza spot per seat). Keep in step with the
// client's KITCHEN.quality (perfect / overdone / overBake) and KITCHEN.ovenShare by hand.
// Anyone may pull a done pizza out (so a teammate can save it from burning); a ready pizza waits on
// the shelf for its owner for OVEN_RESERVE_S, then anyone may take it.
export const OVEN_TICK_MS = 100;
export const OVEN_LOAD_S = 1.55; // peel in
export const OVEN_UNLOAD_S = 1.1; // peel out
export const OVEN_PERFECT_S = 3; // pulled within this long after the ding = perfect
export const OVEN_OVERDONE_S = 9; // after the ding: burnt, the oven spits it out
export const OVEN_OVERBAKE = 0.55; // bake score of a pizza pulled late
export const OVEN_RESERVE_S = 20;
export const OVEN_BAKE_MIN_S = 1;
export const OVEN_BAKE_MAX_S = 30;
export const PREP_STAGES = ["", "dough", "rolled", "sauced", "cheesed"];

// The id the game is registered under on bloxity.io (client GAME_SLUG), for token verification.
export const GAME_SLUG = process.env.BLOXITY_GAME_SLUG || process.env.BLOXITY_GAME_ID || "cook-pizzas";
// Bloxity API (prod default). Bloxity hosting injects BLOXITY_API_URL per platform (prod / stage).
export const API_URL = (process.env.BLOXITY_API_URL || "https://api.bloxity.io").replace(/\/$/, "");
// How long a token check may take before the player is treated as a guest.
export const VERIFY_TIMEOUT_MS = 6000;

// Longest accepted strings.
export const NAME_MAX = 40;
export const TITLE_MAX = 24;
export const PFP_MAX_LEN = 512;
// The Bloxity look relayed for the others to draw ({ equipped, proportions, outfitKey } JSON).
export const AVATAR_MAX_LEN = 3000;
// Held item ids ("", "dough", "pizza", "gun", ...): short slugs.
export const ID_PATTERN = /^[A-Za-z0-9_-]{0,24}$/;

// Colyseus drops the connection for a WebSocket message above this.
export const MAX_PAYLOAD_BYTES = 32 * 1024;
// How long a dropped connection (WiFi blip, backgrounded tab) may come back to the same seat.
export const RECONNECT_SECONDS = 20;

// |x|, |z| up to `xz` m (the kitchen sits at x 400), y between yMin and yMax; speed in m/s.
export const POSE_BOUNDS = { xz: 2000, yMin: -200, yMax: 500, speed: 200, vy: 200 };

// Lobby team pads (client LOBBY.pads: the first PAD_COUNT are team pads; the last one is the solo
// PLAY pad, which sends `solo`). A player stepping on an empty pad owns it and picks a team size;
// others in the lobby step on to join; when the team is full, or the queue clock runs out, the
// lobby creates the team's private kitchen room and hands each member a ticket to it.
export const PAD_COUNT = 3;
export const PAD_PICK_SECONDS = 20; // the owner has this long to pick a size, else the pad frees
export const PAD_QUEUE_SECONDS = 20; // after picking: wait this long for the team to fill
export const PAD_START_SECONDS = 2; // "Starting!" before the pad is free again
// Friends-only pads: the owner's Bloxity friend ids (client SDK.social.getFriends()).
export const FRIENDS_MAX = 500;
export const USER_ID_MAX = 64;

// Class spin (client CLASSES / CLASS_SPIN in src/config.js; keep the ids and odds in step by hand).
// The lobby rolls it (`classSpin` { id, count } -> `classSpinResult` { id, rolls }): weights in
// hundredths of a percent, summing to 10000. The Wins price is paid client-side (Wins, never gems).
export const CLASS_ODDS: [string, number][] = [
  ["Deliverer", 5045],
  ["Chef", 3000],
  ["Pizza Guy", 1500],
  ["The Boss", 450],
  ["Master Chef", 5],
];
export const CLASS_SPIN_COUNTS = [1, 3]; // single spin, or the x3 spin
export const CLASS_SPIN_MIN_MS = 400; // at most one spin request per this long per player
// Classes you buy with Wins (never spun): only their ids matter here (outfits).
export const EXCLUSIVE_CLASSES = ["Gingerbread Man", "Penguin", "The Anomaly"];
