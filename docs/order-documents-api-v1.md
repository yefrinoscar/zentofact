# Order Documents API v1 (store side, ERP-agnostic)

A Medusa store exposes this API so that an ERP can attach accounting documents (boletas, facturas, credit notes) to its orders. The store keeps the files, emails each new document once to the customer, and shows the documents on its order tracking page. Copy this file unchanged into every repository that implements or consumes it, as `docs/order-documents-api-v1.md`.

## Authentication

Any Medusa Admin credential. An ERP uses a Medusa **secret API key** (Settings → Secret API Keys) sent as `Authorization: Basic <sk_...>`. All routes are under `/admin`. Medusa answers 401 without a valid credential. Keep the Medusa RBAC feature flag off: with RBAC on, secret keys receive 403.

## Capabilities

`GET /admin/integrations/capabilities` → `200 { "orderDocuments": 1, "orderConfirm": 1 }`

- `orderDocuments: 1`: the routes below exist.
- `orderConfirm: 1`: `POST /admin/orders/:id/confirm` exists. It marks the order as confirmed by the merchant (`metadata.confirmed_at`) and sends the store's confirmation email once. It returns 200 and is safe to repeat.
- A store without this endpoint (404) supports neither capability. An ERP must then skip documents and confirmation and use only native Medusa routes.

## Order number

Stores that show customers their own order number set it in Medusa's native `order.custom_display_id`. ERPs display `custom_display_id` when present, else `#` + `display_id`.

## Documents

`externalId`: `^[a-z0-9_-]{1,20}:[A-Za-z0-9:_-]{1,79}$` (at most 100 characters). The prefix names the source, for example `zentofact:boleta:456`. It is unique per order.

### PUT /admin/orders/:orderId/documents/:externalId

Creates or updates the document. Idempotent. JSON body, at most 15 MB:

```json
{
  "kind": "boleta",
  "number": "B001-123",
  "status": "accepted",
  "issuedAt": "2026-11-30T15:00:00Z",
  "total": 124.80,
  "currency": "PEN",
  "affects": null,
  "notify": true,
  "file": { "filename": "B001-123.pdf", "contentType": "application/pdf", "contentBase64": "JVBERi0..." }
}
```

- `kind`: `boleta` | `factura` | `credit_note` | `other`.
- `status`: `accepted` | `voided` | `rejected`.
- `affects`: the `externalId` of the document a credit note modifies, else `null`.
- `notify`: defaults to `true`.
- `file`:
  - Required when the document is created with `status: "accepted"`. It may be omitted on later calls to change only the metadata, for example to mark it `voided`.
  - The content must start with `%PDF-`. `contentType` must be `application/pdf`.

Responses:
- `201 { "document": Document }`: created.
- `200 { "document": Document }`: updated, or no change (same fields and same file `sha256`).
- `404`: unknown order.
- `400 { "type": "invalid_data", "message": "..." }`: validation error.

### GET /admin/orders/:orderId/documents

`200 { "documents": [Document] }`, oldest `issuedAt` first. File content is never included.

### GET /admin/orders/:orderId/documents/:externalId/file

`200 application/pdf`, with `Content-Disposition: attachment; filename="<filename>"`. Returns 404 when the document or its file is missing.

### DELETE /admin/orders/:orderId/documents/:externalId

`204`. Removes the document and its file.

### Document

```json
{
  "externalId": "zentofact:boleta:456",
  "kind": "boleta",
  "number": "B001-123",
  "status": "accepted",
  "issuedAt": "2026-11-30T15:00:00Z",
  "total": 124.80,
  "currency": "PEN",
  "affects": null,
  "filename": "B001-123.pdf",
  "size": 48213,
  "sha256": "…",
  "emailedAt": "2026-11-30T15:00:04Z",
  "createdAt": "…",
  "updatedAt": "…"
}
```

## Store behavior

- When a document first becomes `accepted`, has a file and has `notify` not false, the store emails it **once** to the order's email with the PDF attached. The email is idempotent per document; `emailedAt` records it.
- The order tracking page lists `accepted` documents, `voided` ones marked as voided, and credit notes. Customers download them with the same access check as the tracking page.
- A `voided` or `rejected` document is never emailed.
- The store stores files privately and never exposes them through a public URL.
