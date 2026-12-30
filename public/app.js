const by = (id) => document.getElementById(id);
let token,
  chosen = "A7",
  seats = [],
  busy = false,
  offset = 0;
const winners = new Map();
function showClock() {
  const s = seats.find((x) => x.seat === chosen);
  const seconds =
    s?.state === "held"
      ? Math.max(
          0,
          Math.ceil((Date.parse(s.expiresAt) - Date.now() - offset) / 1000),
        )
      : 120;
  by("time").textContent =
    s?.state === "confirmed"
      ? "Sold"
      : [Math.floor(seconds / 60), seconds % 60]
          .map((n) => String(n).padStart(2, "0"))
          .join(":");
  if (seconds === 0 && !busy) {
    run(refresh);
  }
}
function paint() {
  by("selected").textContent = chosen;
  for (const b of by("map").children) {
    const s = seats.find((x) => x.seat === b.textContent);
    b.className = s?.state || "available";
    b.setAttribute("aria-pressed", b.textContent === chosen);
    b.setAttribute("aria-label", b.textContent + " " + b.className);
    b.disabled = busy;
  }
  const state = seats.find((s) => s.seat === chosen)?.state;
  for (const id of ["confirm", "cancel", "expire"])
    by(id).disabled = busy || state !== "held";
  by("retry").disabled = busy || !winners.has(chosen);
  by("reset").disabled = busy;
  by("race").disabled = busy || (!!state && state !== "available");
}
for (const name of ["A5", "A6", "A7", "A8", "B5", "B6", "B7", "B8"]) {
  const b = document.createElement("button");
  b.textContent = name;
  b.onclick = () => {
    chosen = name;
    paint();
    showClock();
  };
  by("map").append(b);
}
function log(label, status, data) {
  const d = document.createElement("details"),
    sum = document.createElement("summary"),
    code = document.createElement("b"),
    pre = document.createElement("pre");
  d.className = "entry";
  code.textContent = status;
  code.className = status >= 400 ? "conflict" : "";
  sum.append(code, document.createTextNode(label));
  pre.textContent = JSON.stringify(data, null, 2);
  d.append(sum, pre);
  by("log").querySelector("p")?.remove();
  by("log").prepend(d);
}
async function send(route, method, label, key, payload) {
  const headers = {};
  if (token) headers.authorization = "Bearer " + token;
  if (key) headers["idempotency-key"] = key;
  if (payload) headers["content-type"] = "application/json";
  const response = await fetch("/v1/" + route, {
    headers,
    method,
    body: JSON.stringify(payload),
  });
  const data = await response.json();
  if (label)
    log(label, response.status, {
      method,
      route,
      key,
      payload,
      response: data,
      replayed: response.headers.has("idempotency-replayed"),
    });
  if (!response.ok && response.status !== 409)
    throw Error(data.code || "Request failed");
  return { status: response.status, data };
}
async function start() {
  token = null;
  winners.clear();
  seats = [];
  by("log").replaceChildren();
  by("history").textContent = "No transitions yet.";
  const { data } = await send("sessions", "POST");
  token = data.token;
  by("event").textContent = "Event " + data.eventId.slice(0, 8);
}
async function refresh() {
  const { data } = await send("event", "GET");
  seats = data.seats;
  offset = Date.parse(data.now) - Date.now();
  by("history").replaceChildren(
    ...data.history.map((h) => {
      const el = document.createElement("div");
      el.textContent = [
        h.recorded.slice(11, 19) + " UTC",
        h.seat,
        h.buyer,
        h.state,
      ].join(" · ");
      return el;
    }),
  );
}
async function run(work) {
  if (busy) return;
  busy = true;
  paint();
  by("feedback").textContent = "Waiting for the API…";
  try {
    const msg = await work();
    if (work !== refresh) await refresh();
    by("feedback").textContent =
      msg || "Inventory refreshed. Choose an available seat to race again.";
  } catch (e) {
    by("feedback").textContent = e.message + ". Reset the demo to try again.";
    seats = [];
    token = null;
    winners.clear();
  } finally {
    busy = false;
    paint();
    showClock();
  }
}
const make = (buyer) => ({
  key: crypto.randomUUID(),
  payload: { seat: chosen, buyer },
});
const reserve = (r, label) =>
  send(
    "holds",
    "POST",
    label || r.payload.buyer + " · " + chosen,
    r.key,
    r.payload,
  );
by("race").onclick = () =>
  run(async () => {
    if (!token) await start();
    const pair = [make("Ada"), make("Ben")],
      results = await Promise.all(pair.map((p) => reserve(p)));
    if (results.filter((r) => r.status === 201).length !== 1)
      throw Error("Unexpected race outcome");
    const i = results.findIndex((r) => r.status === 201);
    winners.set(chosen, pair[i]);
    return (
      pair[i].payload.buyer +
      " holds " +
      chosen +
      ". Expand a response to inspect it, or retry with the same key."
    );
  });
by("reset").onclick = () =>
  run(async () => {
    chosen = "A7";
    await start();
    return "Fresh workspace ready. Select a seat and race two buyers.";
  });
by("retry").onclick = () =>
  run(async () => {
    await reserve(winners.get(chosen), "Replay · " + chosen);
    return "The original response was replayed. The hold deadline did not change.";
  });
const current = () => seats.find((s) => s.seat === chosen).holdId;
by("expire").onclick = () =>
  run(async () => {
    const old = current();
    await send("clock", "POST", "Advance event by 121s");
    const r = make("Charlie");
    await reserve(r);
    winners.set(chosen, r);
    const check = await send(
      "holds/" + old + "/confirm",
      "POST",
      "Late confirmation",
      crypto.randomUUID(),
    );
    return check.status === 409
      ? "The event clock advanced for all seats. Charlie holds " +
          chosen +
          ". The old confirmation was rejected."
      : "Unexpected confirmation. Inspect the response.";
  });
for (const id of ["confirm", "cancel"])
  by(id).onclick = () =>
    run(async () => {
      const confirm = id === "confirm";
      const r = await send(
        "holds/" + current() + (confirm ? "/confirm" : ""),
        confirm ? "POST" : "DELETE",
        confirm ? "Confirm" : "Release",
        crypto.randomUUID(),
      );
      return r.status === 409
        ? "The hold is no longer active."
        : confirm
          ? "Seat confirmed. It stays sold even after the deadline."
          : "Seat released. Race again to reserve it.";
    });
paint();
setInterval(showClock, 1000);
