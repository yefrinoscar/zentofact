# Zentofact Store Integration API v1 — contract (shared by Zentofact and Limbo)

Both sides MUST implement exactly this. Copy this file into each repo as `docs/store-integration-api-v1.md`.

## Conventions
- Base: `{ZENTOFACT_API_URL}/api/v1`. JSON, UTF-8. Money = number in PEN with 2 decimals, IGV included. Dates = ISO-8601 UTC.
- Errors: RFC 9457 `application/problem+json`: `{ "type": "https://zentofact.app/problems/<code>", "title": "...", "status": 409, "detail": "...", "code": "<code>", "retryable": false }`.
  Codes: `unauthorized`(401), `forbidden_scope`(403), `not_found`(404), `validation_failed`(400, plus `errors: [{path, message}]`), `stale_update`(409, retryable:false — ignore, newer data exists), `document_already_issued`(409), `order_already_shipped`(409), `idempotency_key_reused`(422), `idempotency_in_progress`(409, retryable:true), `internal`(500, retryable:true).
- Auth: `Authorization: Bearer zf_<env>_<keyId>_<secret>`; `<env>` is `live` in production, `test` elsewhere; a key whose env doesn't match the server env → 401. Keys are bound to one order channel account (the store). Scopes: `orders:write`, `orders:read`, `documents:read`, `inventory:read`, `policy:read`.
- Body limit 256 KB.

## Endpoints

### GET /policy  (policy:read)
```json
{ "version": "2026-11-28T15:00:00Z#3",
  "issuance": { "mode": "on_request" },              // "on_request" | "always"
  "documentTypes": ["boleta", "factura"],
  "boletaIdRequired": false, "anonymousMaxAmount": 700,
  "creditNoteOnCancel": "auto",                       // "auto" | "manual"
  "series": { "boleta": "B001", "factura": "F001" } }
```

### PUT /orders/{externalId}  (orders:write)
`externalId` = store's immutable order id (Medusa `order_...`). Create or update. Versioned by `updatedAt`: if `updatedAt` is older than the stored one → 409 `stale_update`. Response 201 (created) / 200 (updated) with the Order resource (see GET).
Store owns: orderNumber, customer, document request, items, amounts, payment, fulfillment type/address. A hold returns 409 `order_cancellation_pending` on updates. Zentofact owns fulfillment progress and documents; PUT never changes them. After a document is issued/accepted, changes to items/amounts/document → 409 `document_already_issued` (contact/address changes still allowed).
```jsonc
{
  "orderNumber": "L-DHZ2A7",            // human number, persisted once by the store, never recomputed
  "orderedAt": "2026-11-28T15:00:00Z",
  "updatedAt": "2026-11-28T15:00:05Z",
  "currency": "PEN",
  "payment": { "status": "paid", "paidAt": "2026-11-28T15:00:00Z", "method": "card", "provider": "mercado_pago", "reference": "123456789" },
  "customer": { "name": "Ana Pérez", "email": "ana@example.com", "phone": "999999999" },
  "document": null,                      // or { "type": "boleta"|"factura", "customer": { "docType": "DNI"|"CE"|"PASSPORT"|"RUC", "docNumber": "...", "name": "...", "address": "..." } }
  "fulfillment": {
    "type": "delivery",                  // "delivery" | "pickup"
    "zone": "lima",                      // "lima" | "provincia" | null (pickup)
    "address": { "recipient": "Ana Pérez", "line1": "...", "line2": "...", "district": "...", "department": "cusco", "reference": "...", "phone": "..." }
  },
  "items": [ { "id": "ordli_...", "sku": "ABC-1", "description": "Producto X - Rojo", "quantity": 2, "unitPrice": 59.90, "discount": 10.00, "total": 109.80 } ],
  "shipping": { "description": "Envío Provincia", "total": 15.00 },   // total 0 allowed (free/pickup)
  "discountTotal": 10.00,                // informational
  "total": 124.80                        // MUST equal Σ items[].total + shipping.total (±0.005)
}
```
Rules: items with total ≤ 0 → 400. Unknown SKU → accepted, line flagged unmatched (never 4xx). Stock is committed in Zentofact on ingest (negative allowed for the store account).

### POST /orders/{externalId}/cancel-hold (orders:write)
Place a hold before refunding the customer. Returns 204 when the hold is active or the order is already cancelled. The hold is safe to repeat. It blocks dispatch, order updates and new document issuance. Inventory and credit notes are handled by the final cancellation. A shipped or delivered order returns 409 `order_already_shipped`. A returned or failed order returns 409 `order_cannot_cancel`.

Once the store records the refund and cancels its order, call `/cancel`. If the refund fails, keep the hold and retry from the store's admin. Deploy support for this route in Zentofact before enabling the updated store client.

### POST /orders/{externalId}/cancel  (orders:write)  — header `Idempotency-Key` required
Body `{ "reason": "customer_request" | "payment_issue" | "out_of_stock" | "other", "note": "..." }`.
- 200 → order cancelled in Zentofact, hold removed and stock released; if a document was accepted and policy creditNoteOnCancel=auto → credit note emitted (async; `document.voided` event follows).
- 409 `order_already_shipped` if fulfillment is shipped/delivered (store must NOT cancel/refund).
- Same key + same body → replay of the stored response; same key + different body → 422.

### GET /orders/{externalId}  (orders:read)
```jsonc
{ "externalId": "order_...", "orderNumber": "L-DHZ2A7", "zentofactId": 123,
  "fulfillment": { "status": "pending"|"confirmed"|"ready"|"shipped"|"delivered"|"cancelled",
                   "confirmedAt": null, "readyAt": null, "shippedAt": null, "deliveredAt": null,
                   "carrier": "shalom"|null, "trackingNumber": null, "trackingUrl": null },
  "documents": [ { "id": "boleta:456", "kind": "boleta"|"factura"|"credit_note", "number": "B001-123",
                   "status": "issued"|"accepted"|"rejected"|"voided", "issuedAt": "...", "total": 124.80,
                   "affects": null /* for credit_note: "boleta:456" */ } ],
  "updatedAt": "..." }
```

### GET /documents/{id}/pdf  (documents:read)
`id` as in `documents[].id` (`boleta:456`, `factura:7`, `credit_note:9`). Returns `application/pdf`. Only for documents belonging to the key's account.

### GET /inventory?sku=A,B&cursor=&limit=200  (inventory:read)
`{ "items": [ { "sku": "ABC-1", "available": 12, "updatedAt": "..." } ], "nextCursor": null }`. Without `sku` → all products with a main SKU, paginated. `available` = on_hand − reserved − pending_return (can be negative; store should clamp to 0).

## Webhooks (Zentofact → store), Standard Webhooks v1.0
- POST to the endpoint registered for the account. Headers: `webhook-id` (unique event id), `webhook-timestamp` (unix seconds), `webhook-signature: v1,<base64(HMAC-SHA256(secret, "{id}.{timestamp}.{rawBody}"))>` (space-separated list during rotation). Secret format `whsec_<base64>`; HMAC key = base64-decoded part.
- Receiver: verify against raw body, reject |now − timestamp| > 300 s, dedupe by `webhook-id`, respond 2xx fast (process async). Non-2xx → retries at 5s, 5m, 30m, 2h, 5h, 10h, 14h, 20h, 24h; 410 disables the endpoint.
- Body (thin): `{ "type": "order.shipped", "timestamp": "2026-11-28T15:00:00Z", "data": { "externalId": "order_...", "orderNumber": "L-DHZ2A7", "sequence": 42, ... } }`. Receiver should GET the resource for current state; events may arrive out of order (use GET + monotonic transitions).

| type | when | extra data |
|---|---|---|
| order.received | first successful PUT | — |
| order.confirmed | Bandeja "Confirmar" (fulfillment → confirmed) | — |
| order.ready | Bandeja "Listo" (ready to ship / ready for pickup) | — |
| order.shipped | Bandeja "Enviado" (delivery only) | carrier, trackingNumber, trackingUrl |
| order.delivered | Bandeja "Entregado"/"Recogido" | — |
| order.cancelled | cancel accepted | — |
| document.issued | boleta/factura created and sent (not yet accepted) | documentId, kind, number |
| document.accepted | SUNAT accepted | documentId, kind, number |
| document.rejected | SUNAT rejected (operator must act) | documentId, kind, number, reason |
| document.voided | credit note accepted for a document | documentId, creditNoteId, number |
| inventory.updated | available changed for a SKU | sku, available |
| integration.ping | "Probar webhook" in Zentofact's admin | accountId (no externalId). Receivers respond 2xx and may ignore it. |

Send each boleta or factura once SUNAT accepts it (`document.accepted`). The PDF endpoint returns `409 document_not_accepted` until the document is accepted. A credit note only voids the original document when SUNAT accepts a cancellation note (reason `01`).

## Connecting a store (Zentofact admin)
In Zentofact open **Empresas → company → Canales → Tienda web**. Enter the store's webhook URL and the issuance mode, then press "Conectar tienda". Zentofact creates the `external` channel account, an API key with all scopes and the webhook endpoint. Any company can connect its own store this way; the store only needs to implement this contract.

Zentofact shows a **connection code** once:

```
zfconn_v1_<base64url, no padding, of UTF-8 JSON>
{ "v": 1,
  "apiUrl": "https://api.example.com",       // base URL, no trailing slash, no /api/v1
  "apiKey": "zf_live_<keyId>_<secret>",
  "webhookSecret": "whsec_<base64>",
  "account": { "id": 12, "name": "Tienda web · LIMBO" } }
```

`apiUrl` is the "URL del API para la tienda" saved at the bottom of the same screen when set, else `https://${RAILWAY_PUBLIC_DOMAIN}` of the API service (set automatically by Railway), else the request origin. No environment variable configures it. The saved URL is global for the Zentofact installation (every company uses the same API); only an administrator can change it, with "Editar", and "Usar la automática" clears it. Zentofact accepts only an absolute `https` URL to a public host (on a `test` server also `http://localhost` and `http://127.0.0.1`), without user, password, query or fragment, stores it without a trailing slash or `/api/v1`, and before saving checks that `<url>/health` answers `200` with `"service": "zentofact-api"`. Codes already generated keep the URL they carry; after changing it, generate a new code. The store pastes the code in its admin, checks it with `GET /policy` and stores it encrypted. Whitespace inside the code is ignored.

Webhook URL rules: on a `live` server (production), the URL must use `https` and point to a public host. Zentofact rejects `localhost`, `*.localhost`, `*.local`, `*.internal` (including `*.railway.internal`), and IP literals in loopback, private, CGNAT, link-local, unique-local or IPv4-mapped ranges (IPv4 and IPv6). On a `test` server, `http://localhost`, `http://127.0.0.1`, `http://[::1]` and private hosts are also accepted for local testing. Zentofact checks the hostname as written and does not resolve DNS.

From the same screen the operator can change the webhook URL (the secret stays), the issuance mode and the credit note policy. The operator can also switch the integration off, send `integration.ping`, or generate a new code. While the integration is off, the API answers 401, `integration.ping` is refused and queued webhooks are held without using retry attempts; they resume when the integration is switched back on. If a `410` disabled the webhook, "Reactivar webhook" re-enables it with the same URL. Generating a new code revokes the previous keys and replaces the webhook secret. Webhooks still queued for the old endpoint move to the new one and are signed with the new secret.

### CLI (alternative)
`npm run integration:provision -- --account <channelAccountId> --webhook-url <url>` creates the key and the endpoint secret, each printed once. A store can also take them as env `ZENTOFACT_API_URL`, `ZENTOFACT_API_KEY` and `ZENTOFACT_WEBHOOK_SECRET`.

Change the issuance mode on an existing account while keeping its API key and webhook secret:

```sh
npm run integration:provision -- --account <channelAccountId> --policy-only --issuance-mode on_request
```

Use `always` to automatically issue for paid orders pending a document. Existing orders with no document request stay in that state. In `on_request`, an operator enters the fiscal data and issues the document.
