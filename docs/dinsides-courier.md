# Courier Dinsides

Zentofact crea los envíos de Dinsides de los pedidos de la tienda web (limbo.pe), imprime su etiqueta y sigue su estado. Usa la [API para tiendas de Dinsides](https://dinsides.com/api) (`https://api-tiendas.dinsides.com/v1`) con la clave de API de la empresa. Es courier: Dinsides recoge en el almacén de la empresa. FULL (stock en el almacén de Dinsides) no está implementado; la cuenta de LIMBO tampoco lo tiene habilitado.

## Flujo

```mermaid
sequenceDiagram
  autonumber
  participant T as limbo.pe (Medusa)
  participant Z as Zentofact
  participant O as Operador (Bandeja)
  participant D as Dinsides

  T->>Z: Pedido pagado (poller Medusa / API de tienda)
  Z->>Z: Convención de envío: productos Courier + Lima + courier de Lima de la tienda = Dinsides
  O->>Z: «Dinsides» en la fila del pedido (solo si la convención lo manda a Dinsides)
  Z->>D: POST /envios/validar (sin crear nada)
  D-->>Z: válido, precio, fecha y turno finales
  Z-->>O: Diálogo: distrito, dirección, fecha, turno, tamaño y costo
  O->>Z: Crear envío
  Z->>D: POST /envios + Idempotency-Key zf-dinsides-<pedido>-<intento>
  D-->>Z: código (K7M2QX / TEST-…)
  Z->>Z: orders.metadata.dinsides + shipping.carrier = dinsides
  O->>Z: Etiqueta
  Z->>D: GET /envios/{codigo}/etiqueta (PDF)
  loop cada 10 min (solo cuentas live)
    Z->>D: GET /envios?desde&hasta (últimos 30 días)
    D-->>Z: estados
    Z->>Z: en_ruta → Enviado · entregado → Entregado
    Z->>T: outbox: fulfillment / shipment / delivered en Medusa
  end
```

1. **Configurar** (Empresas → empresa → Canales → Courier → Dinsides): se pega la clave. Zentofact lee `GET /cuenta`, `GET /catalogos/distritos` y `GET /catalogos/motivos-anulacion` y exige una marca con escritura, una dirección de recojo con cobertura y el método `no_cobrar`. Se elige la dirección de recojo y el turno por defecto. Un switch pausa Dinsides sin borrar la clave.
2. **Crear el envío** (Bandeja y detalle de Pedidos): el botón «Dinsides» aparece solo en los pedidos que la convención de envío manda a Dinsides (`shipping-courier.js`, ver *Tipo de envío* y *Courier de la tienda* en `CONTEXT.md`): todos sus productos son **Courier**, el destino es Lima o Callao y el courier de Lima de la tienda (Canales → tienda → Envío) es **Dinsides**, es decir `courierSuggestion = { carrier: 'dinsides', reason: 'courier' }`. Productos Express, pedidos que mezclan Courier y Express, productos sin Tipo de envío, provincia o una tienda con otro courier de Lima no muestran el botón, y el API rechaza el alta con el motivo. Además: envío a domicilio, antes de salir del almacén (`pending`, `preparing`, `ready_to_ship`), empresa con Dinsides activo y sin envío vigente. El diálogo valida con Dinsides cada vez que cambia una opción y muestra lo que se mandará y el costo. «Crear envío» se habilita solo si Dinsides lo valida.
3. **Etiqueta**: el ícono de impresora junto al código descarga el PDF por el API de Zentofact, porque la URL de Dinsides exige la clave.
4. **Anular**: ⋯ → «Anular envío Dinsides» con un motivo del catálogo. El pedido puede volver a crear un envío; el intento siguiente usa otra Idempotency-Key.
5. **Estados**: el worker `dinsides-estados` (cada 10 min, con `INTEGRATION_WORKERS_ENABLED`) avanza el despacho de Zentofact con Dinsides como transportista y el código como seguimiento; de ahí el outbox actualiza Medusa como cualquier despacho. Al ver un cambio lee el detalle del envío y guarda las horas reales de su línea de tiempo. `rechazado` solo se guarda: lo resuelve el operador.

## Envío automático

Con «Envío automático» activo (Empresas → Canales → Dinsides, activo por defecto), nadie toca «Marcar listo»: el worker `dinsides-automatico` (cada 60 s) crea el envío de cada pedido pagado de la tienda web que la convención manda a Dinsides, y el pedido queda Confirmado / listo para enviar. Dinsides lo recoge el día de reparto según el corte del turno.

- Solo pedidos que llegaron a Zentofact desde `auto_create_since` (cuando se activó): los pendientes que ya había no se tocan. Nunca uno que ya tuvo envío (si el operador lo anuló, decide él) ni uno retenido por reembolso.
- Si faltan datos de entrega, el pedido queda en la bandeja con el motivo en «Marcar listo». Si el reparto no corresponde a Dinsides, se omite sin guardar un error de envío. Ambos casos cierran el intento automático. Al volver a abrir el pedido se consultan los productos y la configuración actual. Si ya corresponde a Dinsides, «Marcar listo» permite crear el envío. Un error pasajero se reintenta hasta 3 veces. Una clave rechazada no gasta intentos.
- Con clave `dk_live_` solo corre en producción, como cualquier alta real.

## Pedido cancelado

Si se cancela el pedido, se anula su envío en Dinsides con el motivo «POR TIENDA» (o el primero del catálogo). Cancelado antes de crear el envío, no se crea.

- **Venta registrada**: `POST /order-management/orders/:id/cancel` confirma la cancelación y recién entonces anula el envío. Espera a Dinsides hasta 8 s. Si falla o tarda, el pedido queda cancelado igual y lo termina el worker.
- **Tienda web (API y Medusa)**: lo anula el worker `dinsides-automatico`, en la siguiente vuelta (60 s).
- **Estados**: se intenta con el envío `registrado`, `en_preparacion` o `en_ruta`. Dinsides decide si todavía se puede.
- **Fallo pasajero** (red, 429, 5xx, clave rechazada, cuenta pausada o sin motivos): `pendiente`. Se reintenta a los 1, 2, 4, 8, 16 y luego cada 30 minutos, sin límite de intentos.
- **`ESTADO_NO_PERMITE_ANULAR`**: se relee el envío. Si ya estaba anulado, se registra así. Si sigue abierto queda en `revision` para el operador y no se insiste hasta que cambie el estado del envío. Si no se pudo releer, sigue `pendiente`. Otro 4xx definitivo (404, 422) también queda en `revision`.
- **Alta sin respuesta**: antes de cada `POST /envios` se guarda `metadata.dinsidesAuto.altaSinConfirmar` (`en`, `referencia`, `empresaId`, `fechaEnvio`) y se borra al conocer el resultado. Si el pedido se cancela con esa marca, el worker busca el envío por `referencia_externa` exacta en `GET /envios` (y en el detalle si el listado no la trae), lo adopta y lo anula; nunca repite el alta. Si una hora después del alta no aparece, queda en `revision` con `codigo: null`. Con clave de prueba va directo a `revision`, porque Dinsides no lista esos envíos.
- La marca vive en `metadata.dinsidesAuto.anulacion` (`estado`, `codigo`, `intentos`, `error`, `proximoIntento`) y se borra al cerrarse el envío.
- Anular solo el envío no cambia el despacho del pedido.

**Vendedor**: en Mis ventas (⋯ → «Cancelar venta») cancela solo sus propias ventas, y solo mientras el pago siga pendiente, no haya comprobante y el envío esté `registrado` o no exista. Lo demás lo cancela un operador. El servidor aplica las mismas reglas.

**Desde dónde se anuló**: `anuladoOrigen` es `zentofact` o `dinsides` (portal o personal de Dinsides). `anulacionAutomatica` indica que fue por cancelar el pedido; `anuladoPor` y `anuladoPorNombre` son quien lo canceló, o «Dinsides automático» si no fue un usuario. Antes de cada anulación se anota la hora en `anulacionSolicitada` (las últimas 10 sin respuesta): si el envío aparece anulado hasta 5 minutos después de una, se atribuye a Zentofact.

## Lo que ve el cliente

| Dinsides | Zentofact | limbo.pe |
|---|---|---|
| `registrado` | Listo para enviar | «Preparando tu pedido» con el número de guía y «Rastrear con el courier» (sin correo) |
| `en_preparacion` o `en_ruta`, lo que llegue primero | Enviado | «En camino» y correo de envío con la guía |
| `entregado` | Entregado | «Entregado» y su correo |

`en_preparacion` llega cuando Dinsides ya tiene el paquete (≈07:00 del día de reparto). En 21 envíos reales de LIMBO, 10 pasaron de `en_preparacion` a `entregado` sin `en_ruta`. Un estado que retrocede (`en_ruta` → `en_preparacion`) no mueve el pedido atrás.

Medusa solo acepta guías al marcar enviado, así que con `order.ready` Zentofact deja la guía en `metadata.zentofact_tracking` (`{ carrier, number, url }`) del pedido de Medusa y la página de seguimiento de limbo.pe la muestra hasta que el envío tenga la suya. Si el envío se anula se borra.

## Asociar un envío existente

Para envíos creados a mano en el portal de Dinsides (por ejemplo, el pedido L-BA7BSD enviado como `E0FVXW`): en el detalle del pedido, sección «Envío Dinsides» → «Asociar envío Dinsides», y se pega el código o el enlace `https://dinsides.com/seguimiento/<CODIGO>`.

- Aparece en pedidos de la tienda web, no cancelados, de una empresa con Dinsides activo y sin envío vigente. No exige la convención Courier ni un paso de despacho: el envío ya existe.
- `POST /logistics-inbox/:orderId/dinsides/link` lee `GET /envios/{codigo}` con el lock del pedido. Es solo lectura: funciona con una cuenta `live` sin `DINSIDES_ALLOW_LIVE_WRITES`. Con clave `dk_test_` Dinsides responde siempre 404, así que no se puede asociar en modo prueba.
- Guarda `metadata.dinsides` con `asociado: true`, `asociadoEn/Por`, `trackingUrl` y la `linea_de_tiempo` de Dinsides como `estados` (fuente `dinsides`), pone `shipping.carrier = dinsides` y deja `order.dinsides_linked`.
- Avanza el despacho como la sincronización: `en_ruta` → Enviado; `entregado`/`recogido` → Enviado y Entregado, con el código y el enlace de seguimiento (llegan a Medusa por el outbox). Si el despacho no avanza, la asociación queda y el error se muestra.
- 409 si el pedido ya tiene otro envío vigente (anúlalo primero) o si el envío está anulado en Dinsides. El mismo código refresca el envío. Si `referencia_externa` no coincide con el número del pedido, se avisa sin bloquear.
- Todos los envíos reales guardan `trackingUrl` (`https://dinsides.com/seguimiento/<CODIGO>`; los `TEST-…` no tienen): el detalle muestra «Ver seguimiento en Dinsides» y en la bandeja el código es el enlace.

## Ventas registradas (Registrar venta)

Las ventas que registra la vendedora (canal `manual`) también se envían por Dinsides. El courier no lo decide la convención de tienda: lo elige la vendedora, con el de la convención sugerido.

- **Flujo**: Productos (cada uno muestra su courier) → Entrega (courier sugerido; con Dinsides el destino se elige en el mapa de cobertura y la tarifa del distrito llena el precio) → Destinatario (con Dinsides son obligatorios nombre, celular que empiece con 9 y calle y número de al menos 10 letras o números) → Cobro → Resumen.
- **Cobro**: con Dinsides, por defecto «Cobrar al entregar»: `metadata.collectOnDelivery = { carrier: 'dinsides', amount }` con el total (productos + envío), y el envío se crea con `cobro: { monto, metodo: 'efectivo' }`. La venta queda pendiente de pago y se muestra como «Contra entrega». «Ya pagó» manda `no_cobrar`. Si la cuenta no tiene el método `efectivo`, el alta se rechaza (`COBRO_NO_DISPONIBLE`).
- **Alta**: «Registrar venta» guarda el pedido y programa la creación del envío para 10 minutos después. El worker revisa la cola cada minuto. En la Bandeja, la venta muestra la hora programada y luego el código, estado y etiqueta. Si falla, «Ver pedido» abre el detalle para corregir o reintentar. La venta se puede editar mientras espera. Con un envío vigente hay que anularlo para editarla.
- **Sin empresa**: una venta sin empresa usa la única cuenta Dinsides activa y guarda `metadata.dinsides.empresaId`. La sincronización de estados, la etiqueta y la anulación de cualquier envío usan primero esa empresa. Si su cuenta está pausada, no se anula con la de otra.
- **Despacho y pago**: la venta nace lista para enviar. «En ruta» y «Entregado» actualizan su despacho sin avisar a Medusa. «Entregado» marca como pagada una venta pendiente con cobro Dinsides en efectivo y registra el evento de pago.
- **Asociar**: «Asociar envío Dinsides» también aparece en ventas registradas a domicilio.

## Cuerpo del envío

| Campo de Dinsides | Origen |
|---|---|
| `marca` | Marca con escritura de la cuenta (`M-…`) |
| `referencia_externa` | Número público del pedido (`L-XXXXXX`); si no es ASCII válido, `ZF-<id>` |
| `destinatario` | Destinatario del envío (o cliente) y celular de 9 dígitos sin `+51` |
| `direccion.linea` | Dirección del pedido, o la que corrige el operador en el diálogo |
| `direccion.distrito` | Distrito del pedido cruzado con el catálogo, sin tildes y con alias (Surco, SJL, VMT…). «Lima» a secas no se adivina: el operador lo elige |
| `direccion.lat/lng` | Ubicación del pedido, si trae coordenadas dentro de Perú |
| `servicio` | `entrega` |
| `tamano` | `estandar` por defecto; `a4` (sobre) desde el diálogo |
| `contenido` | «2× Producto, 1× Producto» (200 caracteres) |
| `cobro` | `{ monto: 0, metodo: "no_cobrar" }`: limbo.pe ya cobró con tarjeta. Venta registrada con «Cobrar al entregar»: `{ monto: total, metodo: "efectivo" }` |
| `fecha_envio` | Fecha prometida del pedido, nunca antes de hoy ni en domingo (hora Lima). Dinsides puede moverla por el corte del turno; el diálogo muestra la final |
| `observaciones` | Referencia de la dirección |
| `recojo` | Dirección de recojo (`D-…`) y turno elegidos |

## Reglas de Dinsides comprobadas con la cuenta de LIMBO (modo prueba, 2026-12-05)

- `fecha_envio` es **obligatorio** al crear y al validar, aunque la documentación lo trata como opcional.
- `direccion.linea` necesita al menos 10 letras o números («Jr. Ica 330» no pasa).
- Domingo: `422 VALOR_NO_PERMITIDO` («No hay reparto los domingos»).
- `/cobertura` rechaza «Surco»; `/envios/validar` lo acepta. Zentofact siempre manda el nombre del catálogo.
- Turnos de LIMBO: mañana con corte 23:00, tarde con corte 15:00.
- Con `dk_test_`: el alta devuelve `TEST-XXXXXX`, la etiqueta es un PDF de muestra, la anulación es simulada y `GET /envios/{codigo}` responde siempre 404. Por eso el worker de estados salta las cuentas de prueba.
- Las claves miden 64 caracteres. Una clave de otro largo es un error de copia; la API responde `401 NO_AUTENTICADO` igual para clave inválida, revocada o inexistente.

## Seguridad y robustez

- La clave se guarda cifrada (AES-256-GCM, `integration/crypto.js`) en `dinsides_accounts.api_key_encrypted`. Nunca vuelve al navegador ni a los logs: solo `dk_test_…abcd`. Los mensajes de error se limpian con `redactKey`.
- Las llamadas a Dinsides salen solo del servidor, sin seguir redirecciones, con timeout de 20 s.
- Alta y anulación toman un lock consultivo por pedido (`pg_try_advisory_lock`) y no bloquean la fila de `orders` durante la llamada.
- Idempotencia: `zf-dinsides-<pedido>-<intento>` al crear y `zf-dinsides-anular-<código>` al anular (con `-<motivo>-<estado>` si es por un pedido cancelado). Si Dinsides responde `REFERENCIA_DUPLICADA` con `codigo_existente`, Zentofact adopta ese envío en vez de crear otro.
- Cada alta y anulación deja un `order_event` (`order.dinsides_created`, `order.dinsides_cancelled`) con el usuario. `source` es `user`, `system` (worker) o `sync` (leído de Dinsides); la anulación lleva `origen`, `automatico` y `motivoNombre`.

## Modelo

- `dinsides_accounts` (una fila por empresa): clave cifrada, pista, modo, marca, recojo, turno por defecto, `cuenta` (última lectura de `/cuenta` con los motivos de anulación), `districts`, `active`, última sincronización y último error.
- `orders.metadata.dinsides`: `codigo`, `estado`, `modo`, `referenciaExterna`, `fechaEnvio`, `turno`, `precio`, `distrito`, `intento`, `trackingUrl`, `creadoEn/Por`, `asociado`, `asociadoEn/Por`, `anuladoEn`, `anuladoOrigen`, `anuladoPor`, `anuladoPorNombre`, `anulacionAutomatica`, `motivoAnulacion`, `motivoAnulacionNombre` e `historial` de envíos anulados. Índice `orders_dinsides_codigo_idx`.

## Rutas del API de Zentofact

| Ruta | Permiso |
|---|---|
| `GET/PUT/PATCH/DELETE /companies/:id/dinsides` (PATCH: `active`, `autoCreate`) | `companies` |
| `GET /logistics-inbox/dinsides/accounts` | bandeja |
| `POST /logistics-inbox/:orderId/dinsides/preview` | bandeja |
| `POST /logistics-inbox/:orderId/dinsides` | bandeja |
| `POST /logistics-inbox/:orderId/dinsides/cancel` | bandeja |
| `POST /logistics-inbox/:orderId/dinsides/link` | bandeja |
| `GET /logistics-inbox/:orderId/dinsides/label?formato=a4_6\|a4_9\|ticket` | bandeja |

## Pendiente

- Webhooks de Dinsides (`envio.estado_actualizado`): se configuran en su portal y requieren una URL pública firmada con `whsec_`. Hoy los estados llegan por lectura cada 10 min.
- Provincia por Shalom (`servicio: agencia`): pide DNI, nombres, apellidos y una clave de recojo de 4 dígitos que el pedido de la tienda no trae.
- Pasar a producción: clave `dk_live_` en la misma pantalla («Cambiar clave»).

## Configuración automática en producción

Además de la pantalla Empresas → Canales → Dinsides, la cuenta se configura sola al arrancar el API si existen estas variables (Railway, servicio `zentofact-api`):

| Variable | Valor |
|---|---|
| `DINSIDES_API_KEY` | Clave `dk_live_…` (64 caracteres). Nunca en el repositorio |
| `DINSIDES_COMPANY` | RUC o nombre comercial de la empresa (p. ej. `LIMBO`). Si el nombre coincide con varias empresas, usa el RUC |

Valida la clave contra Dinsides, la guarda cifrada y no vuelve a llamar si la clave guardada es la misma (`dinsides/bootstrap.js`).

## Seguro de envíos reales

Con una clave `dk_live_`, crear o anular un envío solo se permite en producción (`RAILWAY_ENVIRONMENT_NAME=production`). En local y en el entorno de desarrollo se bloquea con `424 ENVIO_REAL_BLOQUEADO`; leer, validar y asociar envíos sí funciona. Para un envío real a propósito fuera de producción: `DINSIDES_ALLOW_LIVE_WRITES=true`.
