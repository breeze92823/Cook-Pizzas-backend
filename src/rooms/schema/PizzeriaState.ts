import { schema, t, type SchemaType } from "@colyseus/schema";

// One player in the room: who they are (verified on the server), how they look (Bloxity avatar)
// and where they are, so every client draws the others (client src/net/remotePlayers.js).
export const PlayerState = schema(
  {
    userId: t.string().default(""), // verified Bloxity account id, "" = guest (friends-only pads, chat bubbles)
    name: t.string().default(""), // display name (verified for signed-in players)
    signedIn: t.boolean().default(false),
    pfp: t.string().default(""), // http(s) profile picture URL, "" = none
    title: t.string().default(""), // the role over the name tag ("CHEF", ...)
    avatar: t.string().default(""), // Bloxity look JSON { equipped, proportions, outfitKey }, "" = default
    zone: t.string().default("lobby"), // "lobby" | "kitchen": clients only draw players in their own zone
    x: t.float32().default(0), // feet position, metres
    y: t.float32().default(0),
    z: t.float32().default(0),
    yaw: t.float32().default(0), // facing, rad
    speed: t.float32().default(0), // horizontal m/s (walk / run cycle)
    vy: t.float32().default(0), // vertical m/s (jump / fall pose)
    grounded: t.boolean().default(true),
    hold: t.string().default(""), // what the hands carry ("" = nothing; "dough", "pizza", "gun", ...)
    pad: t.int8().default(-1), // the lobby pad the player stands in (team), -1 = none
    team: t.string().default(""), // the team they last entered the kitchen with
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

export const PizzeriaState = schema(
  {
    players: t.map(PlayerState), // keyed by sessionId
    pads: t.array(PadState),
  },
  "PizzeriaState",
);
export type PizzeriaState = SchemaType<typeof PizzeriaState>;
