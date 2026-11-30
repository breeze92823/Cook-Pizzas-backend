// Cook Pizzas server tunables. Keep the contract values in step with the client's src/config.js
// (NET) by hand.

// Players per room, the local player included. The deploy workflow sends this as `roomSize`
// (Bloxity matchmaker: 2..100), so every room the matchmaker opens holds at most 4.
export const ROOM_MAX_CLIENTS = 4;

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

// Where a player is: the night lobby or inside the pizzeria (KITCHEN, far from the lobby).
export const ZONES = ["lobby", "kitchen"] as const;
export type Zone = (typeof ZONES)[number];
// |x|, |z| up to `xz` m (the kitchen sits at x 400), y between yMin and yMax; speed in m/s.
export const POSE_BOUNDS = { xz: 2000, yMin: -200, yMax: 500, speed: 200, vy: 200 };

// Lobby team pads (client LOBBY.pads: the first PAD_COUNT are team pads, the last one is the solo
// PLAY pad, which never talks to the server). A player stepping on an empty pad owns it and picks
// a team size; the others in the room step on to join; when the team is full, or the queue clock
// runs out, the whole team enters the kitchen together.
export const PAD_COUNT = 3;
export const TEAM_SIZE_MAX = ROOM_MAX_CLIENTS;
export const PAD_PICK_SECONDS = 20; // the owner has this long to pick a size, else the pad frees
export const PAD_QUEUE_SECONDS = 20; // after picking: wait this long for the team to fill
export const PAD_START_SECONDS = 2; // "Starting!" before the pad is free again
// Friends-only pads: the owner's Bloxity friend ids (client SDK.social.getFriends()).
export const FRIENDS_MAX = 500;
export const USER_ID_MAX = 64;
