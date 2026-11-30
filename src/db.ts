import { MongoClient, type Collection } from "mongodb";

// Bloxity hosting injects MONGODB_URI per game + channel (an isolated database with scoped
// credentials). A local `npm start` normally has no Mongo, so a missing or unreachable URI degrades
// to "no persistence" instead of crashing the room.

// One signed-in player's save: { profile, kitchen } (client src/progress.js), bounded by save.ts.
export interface PlayerDoc {
  _id: string; // verified Bloxity user id (guests are never saved)
  username?: string; // display name as of the last save
  save?: Record<string, unknown>;
  version: number;
  updatedAt: Date;
}

let client: MongoClient | null = null;
let players: Collection<PlayerDoc> | null = null;

export async function connectDb(): Promise<void> {
  const uri = process.env.MONGODB_URI;
  if (!uri) {
    console.warn("[db] MONGODB_URI not set -- player progress will not persist on the server");
    return;
  }
  try {
    client = new MongoClient(uri, { serverSelectionTimeoutMS: 8000 });
    await client.connect();
    // No dbName: the injected URI already points at this game + channel's database.
    players = client.db().collection<PlayerDoc>("players");
    console.log("[db] connected to MongoDB");
  } catch (err) {
    console.warn("[db] connect failed -- player progress will not persist on the server:", err);
    client = null;
    players = null;
  }
}

// Null whenever Mongo is unset / unreachable: callers treat that as "skip persistence".
export function getPlayers(): Collection<PlayerDoc> | null {
  return players;
}

// Test-only: an in-memory fake collection.
export function __setPlayersForTest(fake: Collection<PlayerDoc> | null): void {
  players = fake;
}
