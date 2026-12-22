# ZentoFact

Operación de catálogo, pedidos, comprobantes e inventario de una bodega multi-seller.

## Language

**Insumo**:
Material de empaque que se consume al operar: fill grande, fill pequeño o cinta scotch. Tiene cantidad propia y no se vende.
_Avoid_: Producto, SKU, listing, stock de catálogo

**Carro**:
Vehículo propio del negocio, como el Suzuki Grand Vitara 3 puertas. Guarda su kilometraje actual y cada cuántos kilómetros toca cambiar el aceite. No se vende ni pertenece a un Seller. Incluye la ficha técnica de la TIVE de SUNARP: motor, combustible, cilindrada, potencia, tracción, carrocería, asientos, placa anterior y categoría.
_Avoid_: Vehículo de envío propio, flota de reparto

**Gasto de carro**:
Registro de un Carro en una fecha: kilometraje, combustible, gas natural, llantas, refrigerante, aceite, frenos u otro. El registro de kilometraje es una lectura del odómetro: exige el kilometraje y su monto puede ser 0. Las demás categorías exigen monto y pueden anotar el kilometraje y el próximo servicio.
_Avoid_: Insumo, pago de Falabella

**Producto**:
Artículo vendible del catálogo canónico, identificado por SKU interno.
_Avoid_: Insumo

**Pedido**:
Compra recibida desde un canal o creada a mano, con productos, cliente y estado de entrega. Dos pedidos con identidades externas distintas nunca se fusionan.
_Avoid_: Orden, boleta

**ID interno de Pedido**:
Identificador único asignado por ZentoFact a un Pedido sin importar su seller o canal.
_Avoid_: ID del seller, número del marketplace

**ID externo de Pedido**:
Identificador asignado por el canal dentro de un Seller. Puede repetirse en otro Seller sin representar el mismo Pedido.
_Avoid_: ID interno

**Seller**:
Presencia de una Empresa en un canal de venta, con identidad y credenciales propias dentro de ese canal.
_Avoid_: Empresa, canal

**Seller conectado**:
Seller que tiene configuradas todas las credenciales API requeridas por su canal.
_Avoid_: Empresa activa

**Sincronización de pedidos**:
Proceso que incorpora Pedidos de un Seller conectado y actualiza los que ya conserva ZentoFact.
_Avoid_: Emisión automática, facturación

**Emisión automática**:
Proceso de facturación que genera comprobantes para Pedidos elegibles. Es independiente de la Sincronización de pedidos.
_Avoid_: Sincronización, importación de pedidos

**Comprobante no confirmado**:
Comprobante cuyo envío a SUNAT terminó sin una respuesta que pruebe aceptación o rechazo (timeout, conexión cortada, `1033`, `0130`). SUNAT pudo haberlo registrado, así que se reconcilia antes de reenviarlo o de usar otro número. Se guarda como `NO_CONFIRMADO`.
_Avoid_: Rechazado, fallido

**Número quemado**:
Correlativo que SUNAT procesó y rechazó con CDR (códigos 2000-3999). Nunca se reutiliza; la venta continúa con un número nuevo.
_Avoid_: Número libre, número anulado

**Revisión manual**:
Estado de un comprobante que ningún proceso automático vuelve a enviar ni reemplaza: el número existe en SUNAT con datos de otro comprobante, los montos no cuadran o se agotaron los reintentos. Se guarda como `REVISION_MANUAL`.
_Avoid_: Bloqueado, error

**Estado del canal**:
Estado original que un canal asigna a un Pedido. Se conserva aunque ZentoFact todavía no conozca su significado operativo.
_Avoid_: Estado operativo

**Estado operativo**:
Estado común con el que ZentoFact representa el avance de un Pedido sin depender del vocabulario de su canal.
_Avoid_: Estado del canal

**Pedido con artículos pendientes**:
Pedido cuya identidad y cabecera ya fueron recibidas, pero cuyos artículos todavía no están completos. No está listo para inventario, facturación ni acciones operativas.
_Avoid_: Pedido sincronizado

**Reservado**:
Unidades de un Producto comprometidas a un Pedido pendiente o en preparación. Siguen en el Almacén y no están disponibles para vender. Dejan de estar reservadas al pasar a Listo para enviar o al cancelarse.
_Avoid_: stock aplicado, descontado

**Listo para enviar**:
Estado de entrega en el que el pedido ya está preparado y sale del almacén. Ahí se confirma la reserva: el stock del Producto deja de estar Reservado y se descuenta del almacén.
_Avoid_: confirmed, pending

**Descuento de stock**:
Salida del Almacén que se registra cuando un Pedido pasa a Listo para enviar, enviado o entregado. Se aplica siempre: todo lo que se descontó estaba en stock, menos la devolución. Si el conteo no tenía esas unidades, primero se agregan con un ajuste de entrada de regularización ligado a la línea del Pedido, así el stock nunca queda negativo ni el pedido sin descontar. Lo mismo aplica al reservar un Pedido de canal: nunca queda "sin stock". Solo la devolución o la cancelación reintegran las unidades.
_Avoid_: sin stock, descuento pendiente por falta de stock

**Movimiento de inventario**:
Registro auditable de una entrada o salida del stock de un Producto. Si sale por un Pedido listo para enviar, queda ligado a ese pedido.
_Avoid_: Bitácora, kardex

**Comisión**:
Monto fijo configurado en el Producto para calcular la ganancia al venderlo.
_Avoid_: Margen, fee, comisión del marketplace

**Ganancia del vendedor**:
Comisión que suman los Pedidos que registró un usuario con perfil Vendedor: la Comisión de cada línea por unidad o, si ninguna línea la tiene, el % del vendedor. No descuenta costos ni cobros del canal, así que no es utilidad del negocio.
_Avoid_: Utilidad, margen, ganancia del Seller

**Precio por mayor**:
Precio del Producto para venta al por mayor. Es distinto del precio de catálogo.
_Avoid_: wholesale, precio mayorista

**Beneficiario**:
Persona a la que se atribuye la ganancia del Producto al filtrar o exportar reportes.
_Avoid_: Flag, tag, dueño, owner, seller

**Envío propio**:
Entrega con movilidad de la bodega. Se muestra como el repartidor Express y se guarda como `nosotros`.
_Avoid_: Movilidad propia as stored id, Nosotros as label

**Tipo de envío**:
Lo que necesita un Producto para salir en Lima o provincia: Courier (el courier de Lima de cada tienda, como Dinsides en LIMBO) o Express (Envío propio). Si está vacío, el courier se elige al despachar. Es del Producto y no menciona tiendas. Zentofact lo copia a la tienda Medusa (`metadata.shipping_type` del producto): LIMBO cobra el envío a Lima y Callao S/ 10 si todo el carrito es Courier y S/ 20 si no; provincia, S/ 20.
_Avoid_: courier del producto, Dinsides como tipo

**Courier de la tienda**:
Transportista que la tienda asigna a los productos Courier según el destino (Lima y Callao o provincia). Los pedidos íntegramente Express salen con movilidad propia en ambas zonas. Si se mezclan Courier y Express o ningún producto tiene tipo, el operador elige el reparto. Se configura en cada tienda (Empresas → Canales). Con el Tipo de envío del Producto, Zentofact sugiere el transportista al marcar Enviado. Al cliente se le muestra el plazo, no el courier.
_Avoid_: courier global, transportista fijo

**Zona de envío**:
Grupo de distritos de Lima Metropolitana con un solo precio. El admin la nombra, le pone precio y le agrega distritos en Ajustes. Un distrito no puede estar en dos zonas. Por defecto son tres, repartidas por distancia a la bodega: Cerca, Media y Lejos.
_Avoid_: tarifa zonal, tramo, rango de km

**Precio de envío**:
Monto que cobra un Envío propio: el precio de la Zona de envío del destino, cobrado una sola vez.
_Avoid_: recargo, precio por distrito, suma de distrito más distancia

**Almacén**:
Punto del que sale el reparto y al que el cliente va cuando elige Recojo. Guarda dirección, pin y horario de recojo, y se edita en Ajustes. Mover el pin regenera la distancia de todos los distritos.
_Avoid_: bodega, origen, depósito

**Distancia al almacén**:
Kilómetros entre el Almacén y el destino. Sirve para agrupar distritos en zonas y se muestra al vendedor. No se cobra.
_Avoid_: recargo km, precio por distancia
