# Transaction design

The unit of ownership is one seat in one event. The unit of retry is one operation key in one event. These boundaries solve different problems.

```mermaid
erDiagram
  EVENTS ||--|{ SEATS : contains
  SEATS ||--o{ HOLDS : receives
  EVENTS ||--o{ RECEIPTS : scopes
  HOLDS ||--|{ HISTORY : records
```

## Why lock a seat that is already there?

An empty result from a lookup for an active booking provides no stable row to lock. Every seat exists before the first request. Lock that row, check the deadline and owner, then change ownership. Different seats remain independent. A partial unique index rejects a second held or confirmed row even if a writer ignores the lock convention.

```mermaid
sequenceDiagram
  participant Ada
  participant API
  participant PG as PostgreSQL
  participant Ben
  Ada->>API: Reserve A7 with key K
  API->>PG: Claim K and lock A7
  Ben->>API: Reserve A7 with key J
  API->>PG: Claim J and wait for A7
  PG-->>API: Commit H1, history and receipt K
  API--xAda: Response lost
  PG-->>API: A7 already held, record conflict J
  API-->>Ben: 409
  Ada->>API: Retry K
  API-->>Ada: 201 with original H1
```

## Lock order and recovery

Take a shared event lock, reserve the unique request key, then lock one seat. The demo clock takes an exclusive event update, so an advance cannot divide a write in half. Under READ COMMITTED the next statement after a blocked insert sees the committed response. If the transaction rolls back, the receipt disappears too. A retry uses the same key. Successful and conflicting results are retained for the session. The operation, seat and buyer or hold ID are normalised before fingerprinting. A key with different input is rejected.

```mermaid
stateDiagram-v2
  [*] --> Held
  Held --> Confirmed : active owner
  Held --> Cancelled : release
  Held --> Expired : deadline reached
  Confirmed --> [*]
  Cancelled --> [*]
  Expired --> [*]
```

## Time and durability

Read database wall time after locking. A transaction may begin before expiry and only acquire the seat afterwards. Availability excludes overdue holds immediately. The next mutation records expiry before granting a new hold. The history timestamp is when the transition was recorded. Replaying a receipt describes the original request. Obtain current status from the read endpoint.

The transaction protects one PostgreSQL database. A payment provider is outside it. Any extension to paid checkout must separately address duplicate provider calls and reconciliation. The UI uses two independent HTTP calls. The benchmark removes user timing by releasing all clients together.
