// Test helper: forms a team on pad 0 out of already-connected lobby clients (first = owner) and
// resolves with each client's `start` message.
type Any = any;
const sleep = (ms: number): Promise<void> => new Promise<void>((r) => setTimeout(r, ms));

export async function formTeam(clients: Any[]): Promise<Any[]> {
  const starts: Any[] = clients.map((): Any => null);
  clients.forEach((c, k) => c.onMessage("start", (m: Any) => (starts[k] = m)));
  clients[0].send("padEnter", { pad: 0 });
  await sleep(30);
  clients[0].send("padSize", { size: clients.length });
  await sleep(30);
  for (const c of clients.slice(1)) c.send("padEnter", { pad: 0 });
  await sleep(120);
  return starts;
}
