import { schema, t, type SchemaType } from "@colyseus/schema";

// One player in the lobby room: who they are (verified on the server), how they look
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
    pad: t.int8().default(-1), // the team pad the player stands in, -1 = none
    // The team (LobbyState.teams key) this chef cooks with, "" = on the street. Clients draw only
    // the players with their own team: on the street the ones with "", in a kitchen their team.
    team: t.string().default(""),
    seat: t.int8().default(-1), // in a team: 0..size-1, picks this chef's prep spot on the island
    prep: t.string().default(""), // in a team: the stage of the pizza on their prep spot ("" = none)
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

// One pizza spot in a team's shared oven (TeamState.ovens; teams.ts oven* messages, tickOvens). The pizza's
// look and quality travel with it, so whoever pulls or takes it out can rebuild it.
//   idle -> load (peel in, OVEN_LOAD_S) -> bake (`bake` s) -> done (pull it! after
//   OVEN_OVERDONE_S it burns) -> unload (peel out, OVEN_UNLOAD_S) -> ready (on the shelf) -> idle
export const OvenSlot = schema(
  {
    state: t.string().default("idle"),
    t: t.float32().default(0), // seconds in this state
    tag: t.string().default(""), // the loader's id for this pizza (matches their own copy)
    owner: t.string().default(""), // sessionId of who put it in
    ownerName: t.string().default(""),
    golden: t.boolean().default(false),
    recipe: t.string().default("plain"), // recipe id ("plain" = cheese only)
    prepTime: t.float32().default(0), // hand prep seconds (quality stars)
    bake: t.float32().default(6), // seconds to bake (the loader's oven perks)
    bakeScore: t.float32().default(0), // set when pulled: 1 = perfect, OVEN_OVERBAKE later, 0 burnt
    burnt: t.boolean().default(false),
    puller: t.string().default(""), // sessionId of who pulled it out ("" = it burnt)
    pullerName: t.string().default(""),
    reserve: t.float32().default(0), // ready: seconds left that only the owner may take it
  },
  "OvenSlot",
);
export type OvenSlot = SchemaType<typeof OvenSlot>;

// One team's kitchen run (LobbyState.teams), made when a pad starts (LobbyRoom.startTeam).
export const TeamState = schema(
  {
    size: t.uint8().default(1), // the team size picked on the pad (seats)
    ovens: t.array(OvenSlot), // the shared oven: one pizza spot per seat
    // Team goal: pizzas sold by everyone on the team (`sale`), goal = TEAM_GOAL_PER_SEAT x size.
    goalDone: t.uint16().default(0),
    goalCount: t.uint16().default(0),
  },
  "TeamState",
);
export type TeamState = SchemaType<typeof TeamState>;

// The `lobby` room: everyone on the night street, the team pads, and every team cooking in its
// kitchen (players stay in this one room; see PlayerState.team).
export const LobbyState = schema(
  {
    players: t.map(PlayerState), // keyed by sessionId
    pads: t.array(PadState),
    teams: t.map(TeamState), // keyed by team id
  },
  "LobbyState",
);
export type LobbyState = SchemaType<typeof LobbyState>;
