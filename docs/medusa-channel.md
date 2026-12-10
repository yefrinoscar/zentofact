# Canal «Tienda Medusa»

Una tienda Medusa (v2) es un canal de Zentofact, igual que Falabella, Ripley o Mercado Libre. La tienda no lleva código de Zentofact: Zentofact usa el Admin API nativo de Medusa con una clave API secreta y, si la tienda la expone, la API de documentos de pedido (`docs/order-documents-api-v1.md`). Todo se configura desde la UI; no hay variables de entorno.

## Requisitos de la tienda

- Medusa v2 con el flag RBAC (`MEDUSA_FF_RBAC`) apagado: con RBAC, las claves secretas reciben 403.
- `payment_status = captured` debe significar pago aprobado. Zentofact solo ingiere pedidos `captured` o `partially_refunded` que no sean borrador.
- Número de pedido propio: la tienda lo guarda en `order.custom_display_id`. Si no, Zentofact usa `#display_id`.
- Documentos de pedido y confirmación: opcionales. Zentofact los usa solo si la tienda los anuncia en `GET /admin/integrations/capabilities` (`orderDocuments`, `orderConfirm`).

## Clave API

- Se crea en el admin de Medusa: **Configuraciones → Claves API Secretas → Crear**, con el nombre «Zentofact». Medusa muestra la clave (`sk_…`) una sola vez.
- Se guarda cifrada (AES-256-GCM, `integration/crypto.js`) y nunca vuelve al navegador: solo se muestra `sk_…abcd`. El header `Authorization` nunca va a los logs.
- Da acceso de administrador a toda la tienda (Medusa no tiene alcances). Si se filtra, se revoca en la tienda y se pega una nueva con **⋯ → Cambiar clave**.

## URL del backend

- Es la URL del backend de Medusa, por ejemplo `https://app.mi-tienda.pe`.
- Debe ser `https` a un host público; en producción además se resuelve el DNS y se rechazan IPs internas (`integration/url-guard.js`). Las llamadas no siguen redirecciones.
- Para cambiarla hay que volver a pegar la clave.

## Alta de la tienda

- Se agrega en **Empresas → empresa → Canales → Tiendas Medusa → Agregar tienda**, con la URL del backend y la clave. Una empresa puede conectar varias tiendas.
- **Probar** valida la clave con `GET /admin/stores`, `GET /admin/stock-locations` y `GET /admin/integrations/capabilities`, y muestra el nombre de la tienda, sus almacenes y lo que Zentofact le enviará.
- Al guardar se elige el almacén del que sale el stock y el modo de emisión.
- Una tienda nueva queda con el stock **en pausa**.

## Opciones de cada tienda

En la fila de cada tienda:

- **Emisión de comprobantes**: a pedido (el operador emite desde Pedidos) o siempre (al recibir un pedido pagado).
- **Nota de crédito automática**: si la tienda cancela un pedido con comprobante aceptado, Zentofact emite la nota de crédito 01. Apagado, la emite el operador.
- **Envío**: courier de la tienda para los productos Courier en Lima y para provincia. Los productos Express salen con nuestra movilidad en Lima. Con el Tipo de envío del producto, la Bandeja sugiere el transportista al marcar Enviado; el operador puede cambiarlo. Un pedido que mezcla productos Courier y Express no trae sugerencia.
- **Enviar stock**: espejo del stock de Zentofact hacia el almacén elegido. Conviene activarlo después de revisar **Comparar stock**.
- **Comparar stock**: diferencias entre la tienda y lo que Zentofact enviaría, sin escribir nada.
- **Probar**: vuelve a validar la clave y refresca el nombre y las capacidades.
- **⋯ → Cambiar clave**: pega una clave nueva (y, con ella, una URL nueva).
- **⋯ → Desconectar**: la cuenta queda inactiva. No entran pedidos y lo pendiente espera sin gastar reintentos; **Volver a conectar** lo retoma.

## Configuración global

La lectura de pedidos de todas las tiendas Medusa se enciende o apaga en **Configuración del sistema → Lectura de pedidos de Tiendas Medusa** (flag `medusa_sync`). No hay variables de entorno.

## Modelo

- Cada tienda es una cuenta del canal `external` (`order_channel_accounts`) con `settings.source = 'medusa'` y `settings.integration = true`, más `backendUrl`, `storeName`, `stockSync` (`paused` | `on`), `stockLocationId`, `capabilities`, `issuanceMode`, `creditNoteOnCancel` y `keyHint`. `external_account_id` = `medusa:<host><ruta>`.
- La conexión vive en `integration_endpoints`: `url` = URL del backend, `secret_encrypted` = clave cifrada, `transport = 'medusa'`. Así el outbox existente (`integration_events` → `integration_deliveries`) alimenta la tienda.
- Estado de lectura, stock y publicaciones por tienda: `medusa_sync_state`. SKUs con stock por enviar: `medusa_stock_changes`.
- En Bandeja, Pedidos y Cancelados el canal se muestra como «Tienda Medusa · {tienda}».

## Pedidos (Medusa → Zentofact), `medusa/poller.js`

- Cada 60 s: `GET /admin/orders?updated_at[$gte]=<cursor − 10 min>&order=updated_at`, por páginas de 50 con paginación por clave (cada página pide `updated_at ≥ último leído` y salta los ya vistos con ese mismo `updated_at`), hasta 40 páginas por vuelta; lo que no entra sigue en la próxima desde el cursor. El cursor no pasa de un pedido que falló (de los últimos 3 días): se vuelve a leer.
- Cada 15 min: barrido por `created_at` de los últimos 3 días, del más nuevo al más viejo (`order=-created_at`), porque capturar el pago no cambia `updated_at`.
- El remote query de Medusa solo devuelve los campos pedidos: la cantidad de un ítem se pide como `items.detail.quantity` (`items.quantity` sola vuelve vacía).
- Lock por tienda (`pg_try_advisory_lock`): nunca hay dos lecturas de la misma tienda a la vez.
- El pedido se convierte al cuerpo del contrato de tienda (`medusa/payload.js`) y entra por `upsertStoreOrder`, como un pedido de la API propia. Esto conserva el despacho de Zentofact, la huella fiscal (no se cambian ítems ni montos con comprobante emitido) y la reserva de stock.
  - Totales de línea redondeados a 2 decimales; la diferencia de redondeo va a la línea positiva más grande para que Σ líneas + envío = total.
  - Las líneas con total 0 (regalos, 100 % de descuento) entran al pedido: reservan y descuentan stock como cualquier línea. No van al comprobante (no se emiten como operación gratuita) ni cuentan en la huella fiscal. Solo las Tiendas Medusa pueden mandar líneas en 0; la API propia sigue exigiendo `total > 0`.
  - Recojo en tienda: la opción de envío pertenece a un fulfillment set `pickup` (`GET /admin/shipping-options/:id`, cacheado por tienda).
  - Zona: Lima Metropolitana y Callao son `lima`; el resto, `provincia`.
- **Zentofact nunca toma el despacho de Medusa.** El `fulfillment_status` de Medusa va a `provider_status`. Si la tienda va más adelantada que Zentofact (alguien despachó desde el admin de Medusa), el pedido se marca (`metadata.medusaManualFulfillment`) y aparece un aviso «Tiendas Medusa requieren atención».
- Pedido cancelado en la tienda: se cancela en Zentofact (`cancelStoreOrder`), libera el stock y, con nota de crédito automática y comprobante aceptado, encola la nota de crédito. Si el pedido ya salió del almacén, no se libera nada y se avisa al operador. Si la tienda lo reembolsó (`payment_status = refunded`), el pago queda `refunded` en Zentofact.
- Reembolso total sin cancelar el pedido en la tienda: Zentofact no lo cancela solo. Deja el pago en `refunded`, registra `order.medusa_refunded` y marca el pedido para el aviso «Tiendas Medusa requieren atención»; el operador decide.
- Desde Zentofact no se cancela un pedido de una Tienda Medusa: «Cancela y reembolsa en la tienda». La cancelación llega con la siguiente lectura.

## Despacho y comprobantes (Zentofact → Medusa), `medusa/push.js`

Las entregas del outbox con `transport = 'medusa'` no son webhooks: llaman al Admin API. Cada entrega lee el estado actual del pedido en Zentofact y en Medusa y hace solo lo que falta, así repetir una entrega es seguro y el orden no importa:

| Evento | En la tienda |
|---|---|
| `order.confirmed` | `POST /admin/orders/:id/confirm`, solo si la tienda anuncia `orderConfirm` |
| `order.ready` | `POST /admin/orders/:id/fulfillments` con los ítems pendientes, sin `location_id`; uno por grupo (ver abajo) |
| `order.shipped` | `POST …/fulfillments/:fid/shipments`; con `labels` solo si hay guía: `{tracking_number, tracking_url: url o '#', label_url: '#'}` |
| `order.delivered` | `POST …/fulfillments/:fid/mark-as-delivered` (recojo: sin shipment) |
| `order.sync` | convergencia completa (la encola Zentofact al reconectar la tienda) |
| `document.accepted` / `document.voided` | `PUT /admin/orders/:id/documents/zentofact:<kind>:<id>` con el estado actual y el PDF, solo si la tienda anuncia `orderDocuments` |
| `order.received`, `order.cancelled`, `inventory.updated` | nada |

Una nota de crédito aceptada (total o parcial) se sube como documento propio con `affects`; el original pasa a `voided` solo cuando la nota anula (motivo 01).

- Lo pendiente sale de `items.detail.quantity − items.detail.fulfilled_quantity` (por línea, así un kit no se cuenta de más). Si la tienda no devuelve esas cantidades la entrega falla en vez de darse por hecha.
- Medusa no acepta en un mismo fulfillment ítems con y sin envío, ni ítems de otro perfil de envío que la opción usada. Zentofact arma un fulfillment por grupo (sin envío / perfil de envío) y, si el pedido tiene varios métodos de envío, manda el `shipping_option_id` cuyo perfil coincide.
- Lock por pedido (`pg_try_advisory_lock`): si otra entrega del mismo pedido está en curso (réplica, lease vencido), la entrega se reprograma en 20 s sin gastar intentos.
- Guía: va en el shipment (`labels`). Medusa v2 no permite agregar etiquetas a un shipment ya creado, y en Zentofact la guía se carga al marcar «Enviado» (después no se edita); un envío marcado sin guía queda sin etiqueta en la tienda.
- Al reconectar (clave rechazada → **Cambiar clave**, o tienda desconectada → **Volver a conectar**), Zentofact crea las entregas de los eventos ocurridos mientras tanto (`integration_emit_event` solo crea entregas para endpoints activos) y encola un `order.sync` por pedido con despacho tocado en ese tiempo.
- Si la tienda empieza a anunciar `orderDocuments` u `orderConfirm` (**Probar**, **Cambiar clave**, reconexión), se reabren las entregas que se dieron por hechas con la nota «la tienda no anuncia …».

Errores: red, timeout, 5xx, 408, 409 y 429 se reintentan con el calendario de webhooks (5 s … 24 h). Un 400/404/422 marca la entrega `failed` con el mensaje de Medusa. Un 401/403 desactiva el endpoint («Clave rechazada»); **Cambiar clave** lo reactiva y reenvía lo detenido de los últimos 7 días. Las entregas fallidas y las claves rechazadas generan el aviso «Tiendas Medusa requieren atención» y se ven en la fila de la tienda.

## Stock (Zentofact → Medusa), `medusa/stock.js`

Solo con **Enviar stock** activo, en el almacén elegido:

- `stocked = max(0, disponibleZentofact − R_ajenas) + R_medusa`.
  - `R_medusa`: reservado de Medusa del ítem en el almacén.
  - `R_ajenas`: reservas (`GET /admin/reservations`) cuyo `line_item_id` no es una línea que Zentofact ya reservó o descontó (pedidos aún no pagados o no leídos, reservas manuales).
- Incremental cada 30 s: los cambios de inventario anotan el producto en `medusa_stock_changes` (las tiendas Medusa no reciben `inventory.updated`). Se envían por lote con `POST /admin/inventory-items/location-levels/batch` (`update` si el nivel existe, `create` si no).
- Conciliación completa cada 15 min y al activar el stock. Los listados paginan con `order=id`.
- Carrera: si la tienda crea un fulfillment entre la lectura y la escritura de un SKU, el valor enviado puede quedar corrido. Para acotarlo, cada fulfillment que crea Zentofact vuelve a anotar los SKUs del pedido (se recalculan en la próxima vuelta de 30 s) y la conciliación de 15 min corrige el resto. Un fulfillment hecho a mano en la tienda solo lo corrige la conciliación.
- Se cruza por SKU: `inventory_item.sku` de Medusa = `seller_sku` de una publicación `medusa` de esa tienda (asociación, ver abajo) o, si no hay, `products.main_sku` de Zentofact. Ítems sin SKU, sin producto en Zentofact o con `manage_inventory=false` se ignoran. Al asociar una variante, su producto se anota para la próxima vuelta de 30 s.

## Publicaciones (pestaña «Publicaciones» del producto), `medusa/listings.js`

Cada variante con SKU de la tienda es una publicación más del producto, como las de Falabella:

- Fila de `product_listings` con `channel_code = 'medusa'`: `company_id` = empresa de la tienda, `channel_account_id` = la tienda, `seller_sku` = SKU de la variante, `shop_sku` = id de la variante, `external_product_id` = id del producto de Medusa. Título: el del producto, más ` · {variante}` si tiene varias.
- `status` = `active` si el producto está `published` en la tienda; si no, `inactive`. `marketplace_quantity` = disponible en el almacén elegido (stocked − reservado), o vacío si no se sabe.
- `metadata`: `source: 'medusa'`, `storeName`, `isPublished`, `isSellable` (publicado y con stock, o publicado si no se sabe el stock), `status` y `marketplaceStatus` (estado de Medusa), `soldOutDraft` (`sold_out_draft` de la tienda), `price` (soles, si hay), `url` (`{tienda}/producto/{handle}`) y `handle`. La URL pública es `settings.storefrontUrl` o, si no está, la del backend sin el primer label `app.`/`api.`/`admin.` (`https://app.limbo.pe` → `https://limbo.pe`).
- Lectura cada 10 min por tienda (`medusa_sync_state.last_listings_sync_at`, worker `medusa-publicaciones`) y con «Actualizar publicaciones» (`POST /catalog/refresh-listing-snapshots`). La variante se asocia al producto por su publicación existente (la asociación manual manda) o, si no hay, por `products.main_sku`. Una publicación desasociada no se vuelve a asociar sola. Una variante que ya no está en la tienda queda `inactive` (`marketplaceStatus: 'not_found'`). Si el mismo SKU de la empresa ya es de otra tienda, se omite.
- **Asociar**: `GET /product-listings/association-candidates` incluye el canal `medusa` (también por defecto). Cada candidata trae `channelAccountId`; `POST /product-listings/link` y `/link-batch` lo exigen para `medusa` y validan que sea una tienda Medusa de la misma empresa. Una tienda que no responde no bloquea los demás canales.
- **Pedidos**: una línea de la tienda se cruza primero con la publicación `medusa` de esa tienda (`seller_sku`) y después con `products.main_sku`. Así un SKU de la tienda distinto del de Zentofact descuenta stock del producto asociado.
- **Switch de publicación** (`PATCH /product-listings/:id/publication` con `{ visible }`): para `medusa` no usa el flag de escritura de Falabella ni encola un job. Pasa el producto a `draft` o `published` en la tienda y borra `sold_out_draft` (así la tienda no vuelve a publicar sola un borrador manual), deja igual todas las publicaciones de ese producto y responde 200 con `{ queued: false, applied: true, status: 'draft' | 'published', listingIds }`. El stock de una publicación `medusa` no se edita a mano: lo envía el espejo de stock.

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

- Latencia: un pedido pagado llega a la Bandeja en 1–2 min, o hasta 15 min si el pago se capturó después de crear el pedido.
- El despacho hecho a mano en la tienda no se bloquea; solo se avisa.
