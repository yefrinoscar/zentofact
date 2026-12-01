# Canal «Tienda Medusa»

Una tienda Medusa (v2) es un canal de Zentofact, igual que Falabella, Ripley o Mercado Libre. La tienda no lleva código de Zentofact: Zentofact usa el Admin API nativo de Medusa con una clave API secreta y, si la tienda la expone, la API de documentos de pedido (`docs/order-documents-api-v1.md`). Todo se configura desde la UI; no hay variables de entorno.

## Conectar una tienda

1. En la tienda (admin de Medusa): **Configuraciones → Claves API Secretas → Crear**, con el nombre «Zentofact». Copia la clave (`sk_…`); Medusa la muestra una sola vez.
2. En Zentofact: **Empresas → empresa → Canales → Tiendas Medusa → Agregar tienda**.
   - Escribe la URL del backend de Medusa (por ejemplo `https://mi-tienda-medusa.up.railway.app`) y pega la clave.
   - **Probar** valida la clave con `GET /admin/stores`, `GET /admin/stock-locations` y `GET /admin/erp/capabilities`. Muestra el nombre de la tienda, sus almacenes y lo que Zentofact le enviará.
   - Elige el almacén del que sale el stock y el modo de emisión (a pedido / siempre) y pulsa **Guardar tienda**.
3. La tienda queda conectada con el stock **en pausa**. Revisa **Comparar stock** y, si las cifras cuadran, activa **Enviar stock**.
4. La lectura de pedidos de todas las tiendas Medusa se enciende o apaga en **Configuración del sistema → Lectura de pedidos de Tiendas Medusa** (flag `medusa_sync`).

Una empresa puede conectar varias tiendas. Requisitos de la tienda:

- El flag RBAC de Medusa (`MEDUSA_FF_RBAC`) apagado: con RBAC, las claves secretas reciben 403.
- `payment_status = captured` debe significar pago aprobado. Zentofact solo ingiere pedidos `captured` o `partially_refunded` que no sean borrador.
- Para mostrar su propio número de pedido, la tienda lo guarda en `order.custom_display_id`. Si no, Zentofact usa `#display_id`.

En la fila de cada tienda:

- **Emisión de comprobantes**: a pedido (el operador emite desde Pedidos) o siempre (al recibir un pedido pagado).
- **Nota de crédito automática**: si la tienda cancela un pedido con comprobante aceptado, Zentofact emite la nota de crédito 01. Apagado, la emite el operador.
- **Enviar stock**: espejo del stock de Zentofact hacia el almacén elegido.
- **Comparar stock**: diferencias entre la tienda y lo que Zentofact enviaría, sin escribir nada.
- **Probar**: vuelve a validar la clave y refresca el nombre y las capacidades.
- **⋯ → Cambiar clave**: pega una clave nueva. Para cambiar la URL del backend hay que volver a pegar la clave.
- **⋯ → Desconectar**: la cuenta queda inactiva. No entran pedidos y lo pendiente espera sin gastar reintentos; **Volver a conectar** lo retoma.

La clave se guarda cifrada (AES-256-GCM, `integration/crypto.js`) y nunca vuelve al navegador: solo se muestra `sk_…abcd`. El header `Authorization` nunca va a los logs. La URL debe ser `https` a un host público; en producción además se resuelve el DNS y se rechazan IPs internas (`integration/url-guard.js`). Las llamadas no siguen redirecciones.

## Cómo funciona

### Modelo

- Cada tienda es una cuenta del canal `external` (`order_channel_accounts`) con `settings.source = 'medusa'` y `settings.integration = true`, más `backendUrl`, `storeName`, `stockSync` (`paused` | `on`), `stockLocationId`, `capabilities`, `issuanceMode`, `creditNoteOnCancel` y `keyHint`. `external_account_id` = `medusa:<host><ruta>`.
- La conexión vive en `integration_endpoints`: `url` = URL del backend, `secret_encrypted` = clave cifrada, `transport = 'medusa'`. Así el outbox existente (`integration_events` → `integration_deliveries`) alimenta la tienda.
- Estado de lectura y stock por tienda: `medusa_sync_state`. SKUs con stock por enviar: `medusa_stock_changes`.
- En Bandeja, Pedidos y Cancelados el canal se muestra como «Tienda Medusa · {tienda}».

### Pedidos (Medusa → Zentofact), `medusa/poller.js`

- Cada 60 s: `GET /admin/orders?updated_at[$gte]=<cursor − 10 min>&order=updated_at`, por páginas de 50.
- Cada 15 min: barrido por `created_at` de los últimos 3 días, porque capturar el pago no cambia `updated_at`.
- Lock por tienda (`pg_try_advisory_lock`): nunca hay dos lecturas de la misma tienda a la vez.
- El pedido se convierte al cuerpo del contrato de tienda (`medusa/payload.js`) y entra por `upsertStoreOrder`, como un pedido de la API propia. Esto conserva el despacho de Zentofact, la huella fiscal (no se cambian ítems ni montos con comprobante emitido) y la reserva de stock.
  - Totales de línea redondeados a 2 decimales; la diferencia de redondeo va a la última línea para que Σ líneas + envío = total. Las líneas con total 0 (regalos) no entran.
  - Recojo en tienda: la opción de envío pertenece a un fulfillment set `pickup` (`GET /admin/shipping-options/:id`, cacheado por tienda).
  - Zona: Lima Metropolitana y Callao son `lima`; el resto, `provincia`.
- **Zentofact nunca toma el despacho de Medusa.** El `fulfillment_status` de Medusa va a `provider_status`. Si la tienda va más adelantada que Zentofact (alguien despachó desde el admin de Medusa), el pedido se marca (`metadata.medusaManualFulfillment`) y aparece un aviso «Tiendas Medusa requieren atención».
- Pedido cancelado en la tienda: se cancela en Zentofact (`cancelStoreOrder`), libera el stock y, con nota de crédito automática y comprobante aceptado, encola la nota de crédito. Si el pedido ya salió del almacén, no se libera nada y se avisa al operador.
- Desde Zentofact no se cancela un pedido de una Tienda Medusa: «Cancela y reembolsa en la tienda». La cancelación llega con la siguiente lectura.

### Despacho y comprobantes (Zentofact → Medusa), `medusa/push.js`

Las entregas del outbox con `transport = 'medusa'` no son webhooks: llaman al Admin API. Cada entrega lee el estado actual del pedido en Zentofact y en Medusa y hace solo lo que falta, así repetir una entrega es seguro y el orden no importa:

| Evento | En la tienda |
|---|---|
| `order.confirmed` | `POST /admin/orders/:id/confirm`, solo si la tienda anuncia `orderConfirm` |
| `order.ready` | `POST /admin/orders/:id/fulfillments` con los ítems pendientes, sin `location_id` |
| `order.shipped` | `POST …/fulfillments/:fid/shipments`; con `labels` solo si hay guía: `{tracking_number, tracking_url: url o '#', label_url: '#'}` |
| `order.delivered` | `POST …/fulfillments/:fid/mark-as-delivered` (recojo: sin shipment) |
| `document.accepted` / `document.voided` | `PUT /admin/orders/:id/documents/zentofact:<kind>:<id>` con el estado actual y el PDF, solo si la tienda anuncia `orderDocuments` |
| `order.received`, `order.cancelled`, `inventory.updated` | nada |

Una nota de crédito aceptada (total o parcial) se sube como documento propio con `affects`; el original pasa a `voided` solo cuando la nota anula (motivo 01).

Errores: red, timeout, 5xx, 408, 409 y 429 se reintentan con el calendario de webhooks (5 s … 24 h). Un 400/404/422 marca la entrega `failed` con el mensaje de Medusa. Un 401/403 desactiva el endpoint («Clave rechazada»); **Cambiar clave** lo reactiva y reenvía lo detenido de los últimos 7 días. Las entregas fallidas y las claves rechazadas generan el aviso «Tiendas Medusa requieren atención» y se ven en la fila de la tienda.

### Stock (Zentofact → Medusa), `medusa/stock.js`

Solo con **Enviar stock** activo, en el almacén elegido:

- `stocked = max(0, disponibleZentofact − R_ajenas) + R_medusa`.
  - `R_medusa`: reservado de Medusa del ítem en el almacén.
  - `R_ajenas`: reservas (`GET /admin/reservations`) cuyo `line_item_id` no es una línea que Zentofact ya reservó o descontó (pedidos aún no pagados o no leídos, reservas manuales).
- Incremental cada 30 s: los cambios de inventario anotan el producto en `medusa_stock_changes` (las tiendas Medusa no reciben `inventory.updated`). Se envían por lote con `POST /admin/inventory-items/location-levels/batch` (`update` si el nivel existe, `create` si no).
- Conciliación completa cada 15 min y al activar el stock.
- Se cruza por SKU: `inventory_item.sku` de Medusa = `products.main_sku` de Zentofact. Ítems sin SKU, sin producto en Zentofact o con `manage_inventory=false` se ignoran.

## Rutas del API de Zentofact

Todas exigen el permiso `companies`:

- `GET /companies/:id/medusa-stores`
- `POST /companies/:id/medusa-stores/test` (URL + clave, antes de guardar)
- `POST /companies/:id/medusa-stores`
- `PATCH /companies/:id/medusa-stores/:accountId`
- `POST /companies/:id/medusa-stores/:accountId/test`
- `POST /companies/:id/medusa-stores/:accountId/stock-preview`
- `POST /companies/:id/medusa-stores/:accountId/disconnect`

## Riesgos conocidos

- La clave secreta da acceso de administrador a toda la tienda (Medusa no tiene alcances). Revócala en la tienda si se filtra.
- Latencia: un pedido pagado llega a la Bandeja en 1–2 min, o hasta 15 min si el pago se capturó después de crear el pedido.
- El despacho hecho a mano en la tienda no se bloquea; solo se avisa.
