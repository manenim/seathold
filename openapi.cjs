const string = { type: "string" },
  time = { type: "string", format: "date-time" },
  uuid = { type: "string", format: "uuid" },
  number = { type: "integer" };
const object = (properties) => ({
  type: "object",
  properties,
  required: Object.keys(properties),
});
const array = (items) => ({ type: "array", items });
const seat = {
  type: "string",
  enum: ["A5", "A6", "A7", "A8", "B5", "B6", "B7", "B8"],
  example: "A7",
};
const buyer = {
  type: "string",
  pattern: "^[a-zA-Z0-9_-]{1,24}$",
  example: "Ada",
};
const state = {
  type: "string",
  enum: ["held", "cancelled", "expired", "confirmed"],
};
const hold = object({
  id: uuid,
  buyer,
  seat,
  createdAt: time,
  expiresAt: time,
  state,
});
const key = {
  name: "Idempotency-Key",
  in: "header",
  required: true,
  schema: { type: "string", pattern: "^[-_.a-zA-Z0-9]{1,96}$" },
  description:
    "Unique per event and operation. Retry the same input with the original key, including after a lost response.",
};
const id = { name: "id", in: "path", required: true, schema: uuid };
const content = (schema, example) => ({
  "application/json": { schema, example },
});
function op(summary, description, params, code, schema, example, body) {
  const responses = {
    [code]: { description: "Success", content: content(schema, example) },
  };
  for (const [n, err] of Object.entries({
    400: "invalid_hold_id",
    401: "session_expired_or_invalid",
    404: "hold_not_found",
    409: "seat_unavailable",
    429: "rate_limited",
    503: "temporarily_unavailable",
  })) {
    if (
      (n === "404" && !params.includes(id)) ||
      (n === "409" && !params.includes(key))
    )
      continue;
    const error = n === "409" && params.includes(id) ? "hold_not_active" : err;
    responses[n] = {
      description:
        n === "409" ? error + " or key_reused_with_different_request" : error,
      content: content(object({ code: string }), { code: error }),
    };
  }
  if (params.includes(key))
    responses[code].headers = {
      "Idempotency-Replayed": {
        schema: string,
        description: "true on a replay",
      },
    };
  return {
    summary,
    description,
    parameters: params,
    responses,
    ...(body
      ? { requestBody: { required: true, content: content(body) } }
      : {}),
  };
}
const nullable = (x) => ({ ...x, nullable: true });
const paths = {
  "/v1/sessions": {
    post: {
      ...op(
        "Create a demo event",
        "Copy the returned token into Authorize. Each bearer controls one eight-seat event for 30 minutes. Use synthetic buyer aliases only.",
        [],
        201,
        object({
          eventId: uuid,
          token: string,
          sessionExpiresAt: time,
          holdSeconds: number,
          seats: array(seat),
        }),
      ),
      security: [],
    },
  },
  "/v1/event": {
    get: op(
      "Inspect availability and history",
      "Latest 50 committed transitions, newest first. Expiry is visible immediately and logged on the next seat write.",
      [],
      200,
      object({
        eventId: uuid,
        now: time,
        seats: array(
          object({
            seat,
            state: string,
            holdId: nullable(uuid),
            buyer: nullable(string),
            expiresAt: nullable(time),
          }),
        ),
        history: array(
          object({ id: uuid, seat, buyer, recorded: time, state }),
        ),
      }),
    ),
  },
  "/v1/holds": {
    post: op(
      "Reserve a seat",
      "Try Ada on A7 with key ada-1. Try Ben with ben-1 on the same seat for an intentional 409. Retry Ada with the original key for a replay.",
      [{ ...key, example: "ada-1" }],
      201,
      hold,
      undefined,
      object({ seat, buyer }),
    ),
  },
  "/v1/holds/{id}": {
    get: op(
      "Read a hold",
      "Use the ID from a successful reservation. A replayed receipt can differ from the current state.",
      [id],
      200,
      hold,
    ),
    delete: op(
      "Release a hold",
      "Only the current, unexpired hold can be released.",
      [id, { ...key, example: "release-1" }],
      200,
      hold,
    ),
  },
  "/v1/holds/{id}/confirm": {
    post: op(
      "Confirm a hold",
      "Final within the event. A stale ID cannot confirm a replacement hold.",
      [id, { ...key, example: "confirm-1" }],
      200,
      hold,
    ),
  },
  "/v1/clock": {
    post: op(
      "Advance demo time",
      "Adds 121 seconds to this event only. Affects all its seats. Repeated calls are cumulative. Session expiry follows real time.",
      [],
      200,
      object({ offsetSeconds: number }),
    ),
  },
  "/health": {
    get: {
      ...op(
        "Check PostgreSQL readiness",
        "Verifies a live connection.",
        [],
        200,
        object({ status: string, database: string }),
      ),
      security: [],
    },
  },
};
for (const route of ["/v1/sessions", "/health"])
  delete Object.values(paths[route])[0].responses[401];
module.exports = {
  openapi: "3.0.3",
  info: {
    title: "SeatHold",
    version: "1.0.0",
    description:
      "Start with POST /v1/sessions. Authorize with the token, then hold A7. Sessions are disposable. For the guided race, [open the lab](/).",
  },
  components: {
    securitySchemes: { bearer: { type: "http", scheme: "bearer" } },
  },
  security: [{ bearer: [] }],
  paths,
};
