import { Counter } from "k6/metrics";
const won = new Counter("winners"),
  conflicts = new Counter("conflicts");
import http from "k6/http";
import { check } from "k6";
export const options = {
  scenarios: {
    race: { executor: "per-vu-iterations", vus: 100, iterations: 1 },
  },
  thresholds: {
    checks: ["rate==1"],
    winners: ["count==1"],
    conflicts: ["count==99"],
  },
};
const base = "http://127.0.0.1:3100/v1/";
export function setup() {
  return http.post(base + "sessions").json("token");
}
export default function (token) {
  const result = http.post(
    base + "holds",
    JSON.stringify({ seat: "A7", buyer: "b" + __VU }),
    {
      headers: {
        Authorization: "Bearer " + token,
        "Idempotency-Key": "k" + __VU,
        "Content-Type": "application/json",
      },
      responseCallback: http.expectedStatuses(201, 409),
    },
  );
  won.add(Number(result.status === 201));
  conflicts.add(Number(result.status === 409));
  check(result, {
    "expected seat response": (r) =>
      r.status === 201 ||
      (r.status === 409 && r.json("code") === "seat_unavailable"),
  });
}
