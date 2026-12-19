# HookRelay

A self-contained, **zero-dependency** Node.js service for **reliable webhook delivery**.
It accepts events over a REST API, fans them out to subscriber endpoints, signs every
request with HMAC-SHA256, retries failures with exponential backoff + jitter, and parks
permanently failing deliveries in a **dead-letter queue** that you can inspect and replay.

> Built as a portfolio project to demonstrate production-minded backend engineering:
> idempotent APIs, at-least-once delivery, signature verification, dependency injection and
> deterministic testing of time-dependent async code.

## Features

- Subscriber CRUD (`url`, event type filters, auto-generated secret, active flag)
- `POST /events` with fan-out to matching subscribers and `Idempotency-Key` support
  (same key + same body = safe replay, same key + different body = `409`)
- HMAC-SHA256 signatures over `"<timestamp>.<raw body>"`, a receiver-side
  `verifySignature` helper, constant-time comparison (`timingSafeEqual`) and a replay window
- Exponential backoff with equal jitter; after `maxAttempts` a delivery is dead-lettered
- Dead-letter queue: list (`GET /dead-letters`) and replay (`POST /dead-letters/:id/replay`)
- Full attempt history per delivery (status code, duration, error) via `GET /deliveries`
- `AbortController` request timeouts; 5xx/network/timeout/408/429 are retried, other 4xx are permanent
- Dependency-free JSON-lines persistence behind a small `Collection` interface (swap in memory or SQLite)
- Injectable clock, scheduler, HTTP sender and RNG for fast, deterministic tests
- Strict input validation, one error envelope (malformed client input is always a 4xx, never a 500),
  graceful shutdown that never loses queued work

## Architecture

```mermaid
flowchart LR
    Client([API client]) -->|POST /events| HTTP[app.js<br/>HTTP routes]
    Admin([Operator]) -->|subscribers, deliveries,<br/>dead-letters| HTTP
    HTTP --> VAL[validation.js]
    HTTP --> SVC[Services<br/>subscriber / event / delivery]
    SVC --> REPO[Repositories]
    WORKER[DeliveryWorker<br/>poll loop] --> REPO
    REPO --> COL{{Collection interface}}
    COL --> MEM[(MemoryCollection)]
    COL --> FILE[(JsonlCollection<br/>*.jsonl)]
    WORKER --> SIGN[signature.js<br/>HMAC-SHA256]
    WORKER --> BACKOFF[backoff.js]
    WORKER --> SEND[http-client.js<br/>fetch + AbortController]
    SEND -->|signed POST| SUB([Subscriber endpoint])
    SUB -.->|verifySignature| SIGN
```

Delivery state machine:

```mermaid
stateDiagram-v2
    [*] --> pending: event fan-out
    pending --> in_flight: worker claims
    in_flight --> succeeded: 2xx
    in_flight --> pending: 5xx / timeout / network (backoff)
    in_flight --> dead: 4xx, or max attempts reached
    dead --> pending: POST /dead-letters/:id/replay
    succeeded --> [*]
```

Layers: **routes** (`src/app.js`) -> **services** (`src/services/*`) -> **repositories**
(`src/repositories.js`) -> **collections** (`src/storage/*`). Everything is wired together in
`src/runtime.js` (the composition root).

## Requirements

- Node.js **20+** (uses built-in `fetch`, `node:test`, `structuredClone`)
- No `npm install` needed: there are no dependencies

## Getting started

```bash
npm start            # listens on http://127.0.0.1:3000, data stored in ./data
npm test             # runs the whole suite with the built-in node:test runner
```

Configuration (environment variables, all optional):

| Variable | Default | Meaning |
|---|---|---|
| `HOOKRELAY_HOST` / `HOOKRELAY_PORT` | `127.0.0.1` / `3000` | Listen address |
| `HOOKRELAY_STORAGE` | `file` | `file` (JSON lines) or `memory` |
| `HOOKRELAY_DATA_DIR` | `./data` | Directory for `*.jsonl` files |
| `HOOKRELAY_MAX_ATTEMPTS` | `6` | Attempts before dead-lettering |
| `HOOKRELAY_BACKOFF_BASE_MS` / `HOOKRELAY_BACKOFF_MAX_MS` | `1000` / `300000` | Backoff bounds |
| `HOOKRELAY_REQUEST_TIMEOUT_MS` | `10000` | Per-attempt timeout |
| `HOOKRELAY_POLL_INTERVAL_MS` | `250` | Worker polling interval |
| `HOOKRELAY_CONCURRENCY` | `10` | Max simultaneous deliveries |
| `HOOKRELAY_MAX_BODY_BYTES` | `1048576` | Request body limit |
| `HOOKRELAY_SHUTDOWN_GRACE_MS` | `5000` | Force-close idle HTTP connections after this |

## Usage

```bash
# 1. Register a subscriber (the secret is shown ONLY in this response)
curl -s -X POST localhost:3000/subscribers \
  -H 'content-type: application/json' \
  -d '{"url":"http://localhost:4000/hook","eventTypes":["order.*"]}'

# 2. Publish an event (idempotent thanks to the header)
curl -s -X POST localhost:3000/events \
  -H 'content-type: application/json' \
  -H 'Idempotency-Key: order-42-created' \
  -d '{"type":"order.created","data":{"orderId":42,"total":99.5}}'

# 3. Inspect deliveries and the dead-letter queue
curl -s 'localhost:3000/deliveries?status=pending&limit=10'
curl -s localhost:3000/dead-letters

# 4. Replay a dead-lettered delivery
curl -s -X POST localhost:3000/dead-letters/dlv_xxx/replay
```

### API summary

| Method & path | Description |
|---|---|
| `GET /health` | Liveness probe |
| `POST /subscribers`, `GET /subscribers`, `GET/PATCH/DELETE /subscribers/:id` | Subscriber management |
| `POST /events` | Ingest an event (`202` new, `200` deduplicated, `409` key reuse) |
| `GET /events/:id` | Fetch an event |
| `GET /deliveries?status=&subscriberId=&eventId=&limit=` | Delivery state + attempt history |
| `GET /deliveries/:id` | One delivery |
| `GET /dead-letters` | Deliveries that exhausted retries or failed permanently |
| `POST /dead-letters/:id/replay` | Re-queue a dead delivery |

Errors always look like `{ "error": { "code": "...", "message": "...", "details": [...] } }`.
Client mistakes are 4xx: validation (`400 validation_error`), bad JSON (`400 invalid_json`),
malformed percent-encoding in a path such as `/subscribers/%FF` (`400 bad_request`),
unknown route (`404`), wrong method (`405`), oversized body (`413`).

### Verifying signatures on the receiving side

Each webhook carries `x-hookrelay-timestamp`, `x-hookrelay-signature` (`v1=<hex>`),
`x-hookrelay-delivery-id` (stable across retries; use it for de-duplication) and
`x-hookrelay-event-type`.

```js
import http from 'node:http';
import { verifySignature } from './src/signature.js';

http.createServer((req, res) => {
  const chunks = [];
  req.on('data', (c) => chunks.push(c));
  req.on('end', () => {
    const body = Buffer.concat(chunks); // verify the RAW bytes, not re-serialised JSON
    const ok = verifySignature({
      secret: process.env.HOOKRELAY_SECRET,
      body,
      timestamp: req.headers['x-hookrelay-timestamp'],
      signature: req.headers['x-hookrelay-signature'],
    });
    res.writeHead(ok ? 200 : 401).end();
  });
}).listen(4000);
```

## Testing

```bash
npm test
```

The suite uses only `node:test`. Unit tests use a fake clock/scheduler/sender (no sleeping);
integration tests run the real server against a local fake receiver on an ephemeral port.
`test/routing.test.js` covers router edge cases (malformed percent-encoding, decoded ids).
No external service or API key is required.

## Design decisions and known limitations

- **At-least-once, not exactly-once.** A crash after the receiver processed a request but before
  the result was stored causes a re-delivery. Receivers should de-duplicate on the delivery id.
- `408` and `429` are retried even though they are 4xx: they describe transient conditions.
- Redirects are not followed, so a signed request cannot be bounced to another host.
- The JSONL store is single-process and synchronous (simple and ordered). For multiple workers or
  heavy load, implement the `Collection` interface on top of SQLite or a real database.
- Event + deliveries are not written atomically. The write order (event, deliveries, idempotency
  record) guarantees a crash can cause a duplicate, never a lost delivery.
- If a storage write fails while a delivery is being recorded, that delivery stays `in_flight`
  until the next restart (`recoverInterrupted`). A lease/timeout for `in_flight` would fix this.
- No authentication on the management API and no SSRF protection (subscriber URLs may point to
  private networks). Put it behind an authenticated gateway and add a URL allow/deny policy before
  exposing it publicly.

## Stretch goals

Circuit breaker per subscriber, per-subscriber rate limits, SQLite storage, secret rotation
(`buildSignatureHeader` already accepts several secrets), Prometheus `/metrics`, a small web UI,
OpenAPI-generated validation, JSON Schema validation per event type.

## License

MIT
