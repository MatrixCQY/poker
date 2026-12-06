// End-to-end check against a running host (wrangler dev, workers.dev or the real domain):
//   node packages/cf/test/live-flow.cjs wss://poker.matrixcqy.org      (run from the repo root)
// Creates a room, plays a few hands against bots, resumes by token, joins as a 2nd player, calls the APIs.
const { WebSocket } = require(process.cwd() + "/node_modules/ws");
const BASE = process.argv[2] || "ws://127.0.0.1:8788";
const HTTP = BASE.replace(/^ws/, "http");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function client(q, hello) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`${BASE}/ws${q}`);
    const c = { ws, msgs: [], state: null, welcome: null, pongs: 0, errors: [] };
    ws.on("open", () => ws.send(JSON.stringify(hello)));
    ws.on("message", (raw) => {
      const s = String(raw);
      if (s === "pong") { c.pongs++; return; }
      const m = JSON.parse(s); c.msgs.push(m);
      if (m.t === "welcome") { c.welcome = m; }
      if (m.t === "state") c.state = m;
      if (m.t === "error") c.errors.push(m.code);
      if ((c.welcome && c.state) || m.t === "error") resolve(c);
    });
    ws.on("error", reject);
    setTimeout(() => resolve(c), 8000);
  });
}
const ok = (label, cond, extra = "") => console.log(`${cond ? "PASS" : "FAIL"} ${label} ${extra}`);
(async () => {
  const A = await client("?create=1", { t: "hello", name: "A", create: true, seats: 6, settings: { sb: 5, bb: 10, startingStack: 1000, actionTimeoutMs: 90000, readyTimeoutMs: 0 } });
  const roomId = A.welcome?.roomId, token = A.welcome?.token;
  ok("create room", /^\d{6}$/.test(roomId || ""), `room=${roomId}`);
  A.ws.send("ping"); await sleep(400); ok("text ping auto-answered", A.pongs >= 1);
  A.ws.send(JSON.stringify({ t: "ping", ts: Date.now(), v: 0 })); await sleep(400);
  ok("json ping -> pong with serverTime", A.msgs.some((m) => m.t === "pong" && m.serverTime > 0));
  A.ws.send(JSON.stringify({ t: "addBot", seat: 1, profile: "balanced" }));
  A.ws.send(JSON.stringify({ t: "addBot", seat: 2, profile: "tight-aggressive" }));
  await sleep(400);
  A.ws.send(JSON.stringify({ t: "start" }));
  // play: whenever it's A's turn, check or call
  const meSeat = () => A.state?.view?.mySeat;
  let acted = 0;
  for (let i = 0; i < 60 && acted < 6; i++) {
    await sleep(250);
    const v = A.state?.view;
    if (v && v.toAct === meSeat() && v.legal) {
      A.ws.send(JSON.stringify({ t: "act", reqId: `r${i}`, turnSeq: v.turnSeq, action: v.legal.canCheck ? { kind: "check" } : { kind: "call" } }));
      acted++; await sleep(300);
    }
  }
  const handNo = A.state?.view?.handNo ?? 0;
  ok("hands are dealt and played", handNo >= 1 && acted >= 1, `hand#${handNo} myActions=${acted}`);
  ok("acks for actions", A.msgs.filter((m) => m.t === "ack").length >= 1);
  const seat = meSeat();
  A.ws.close(); await sleep(500);
  const A2 = await client(`?room=${roomId}`, { t: "hello", name: "A", token, roomId });
  ok("resume with token: same seat", A2.welcome?.resumed === true && A2.state?.view?.mySeat === seat, `seat=${A2.state?.view?.mySeat}`);
  const B = await client(`?room=${roomId}`, { t: "hello", name: "B", roomId });
  ok("second player joins by room number", B.welcome?.resumed === false && B.welcome?.roomId === roomId);
  const X = await client(`?room=999999`, { t: "hello", name: "X", roomId: "999999" });
  ok("unknown room -> no_room", X.errors.includes("no_room"));
  await sleep(4000); // let the room save (SAVE_MS) and finish a hand
  const sum = await (await fetch(`${HTTP}/api/summary`, { method: "POST", body: JSON.stringify({ rooms: [{ token, roomId }] }) })).json();
  ok("/api/summary", sum.rooms?.[0]?.roomId === roomId && Array.isArray(sum.rooms[0].ledger), `ledger=${sum.rooms?.[0]?.ledger?.length}`);
  const hands = await (await fetch(`${HTTP}/api/hands`, { method: "POST", body: JSON.stringify({ rooms: [{ token, roomId }], since: 0 }) })).json();
  ok("/api/hands", Array.isArray(hands.rooms?.[0]?.hands), `hands=${hands.rooms?.[0]?.hands?.length}`);
  for (const c of [A2, B, X]) c.ws.close();
  console.log("ROOM", roomId, "TOKEN", token);
  process.exit(0);
})();
