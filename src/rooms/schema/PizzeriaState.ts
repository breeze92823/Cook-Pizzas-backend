import { schema, t, type SchemaType } from "@colyseus/schema";

// One player in a room (lobby or kitchen): who they are (verified on the server), how they look
// (Bloxity avatar) and where they are, so every client draws the others
// (client src/net/remotePlayers.js).
export const PlayerState = schema(
  {
    userId: t.string().default(""), // verified Bloxity account id, "" = guest (friends-only pads, chat bubbles)
    name: t.string().default(""), // display name (verified for signed-in players)
    signedIn: t.boolean().default(false),
    pfp: t.string().default(""), // http(s) profile picture URL, "" = none
    title: t.string().default(""), // the role over the name tag ("CHEF", ...)
    avatar: t.string().default(""), // Bloxity look JSON { equipped, proportions, outfitKey }, "" = default
    x: t.float32().default(0), // feet position, metres
    y: t.float32().default(0),
    z: t.float32().default(0),
    yaw: t.float32().default(0), // facing, rad
    speed: t.float32().default(0), // horizontal m/s (walk / run cycle)
    vy: t.float32().default(0), // vertical m/s (jump / fall pose)
    grounded: t.boolean().default(true),
    hold: t.string().default(""), // what the hands carry ("" = nothing; "item", "carry", "gun", "high5")
    hat: t.string().default(""), // cosmetic hat id ("" = none; client COSMETICS.hat)
    outfit: t.string().default(""), // worn class outfit = class id ("" = none; client CLASSES)
    pad: t.int8().default(-1), // lobby only: the team pad the player stands in, -1 = none
  },
  "PlayerState",
);
export type PlayerState = SchemaType<typeof PlayerState>;

// A lobby team pad (see constants.ts PAD_*).
export const PadState = schema(
  {
    phase: t.string().default("idle"), // idle | picking (owner chooses a size) | queue (filling) | starting
    owner: t.string().default(""), // sessionId of the player who picks the size
    size: t.uint8().default(0), // team size picked, 0 = not yet
    friendsOnly: t.boolean().default(false),
    seconds: t.uint8().default(0), // whole seconds left in this phase
    total: t.uint8().default(0), // the phase's full length (progress bar)
    members: t.array("string"), // sessionIds on the team, owner first
  },
  "PadState",
);
export type PadState = SchemaType<typeof PadState>;

// `lobby` room: everyone on the night street + the team pads.
export const LobbyState = schema(
  {
    players: t.map(PlayerState), // keyed by sessionId
    pads: t.array(PadState),
  },
  "LobbyState",
);
export type LobbyState = SchemaType<typeof LobbyState>;

// `kitchen` room: one team's private pizzeria.
export const KitchenState = schema(
  {
    players: t.map(PlayerState), // keyed by sessionId
    size: t.uint8().default(1), // the team size picked on the pad (seats in this room)
    // Team goal: pizzas sold by everyone in this kitchen (`sale`), goal = TEAM_GOAL_PER_SEAT x size.
    goalDone: t.uint16().default(0),
    goalCount: t.uint16().default(0),
  },
  "KitchenState",
);
export type KitchenState = SchemaType<typeof KitchenState>;
