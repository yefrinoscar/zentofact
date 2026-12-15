import assert from 'node:assert/strict';
import test from 'node:test';
import {
  PICKUP_ADDRESS,
  SALE_STEPS,
  buildManualSaleOrderPayload,
  firstInvalidSaleStep,
  formatProductStock,
  generateManualOrderNumber,
  limaDateToIso,
  limaTodayKey,
  productPrice,
  productProfit,
  saleLineProfit,
  saleProfit,
  sellerBasePrice,
  productStock,
  remainingSaleStock,
  canSelectProductForSale,
  clampSaleQuantity,
  parseSellerShippingAmount,
  saleLinesTotal,
  validateManualSale,
  validateSaleStep,
} from './registrar-venta.ts';

const baseLine = {
  id: 'line-1',
  productId: 44,
  sku: 'AG3',
  name: 'Silla rosa',
  catalogPrice: 250,
  unitPrice: 250,
  quantity: 1,
};

function validSale(overrides = {}) {
  return {
    channelAccountId: 22,
    salespersonId: 'seller-9',
    customerName: 'Ana',
    customerPhone: '999111222',
    lines: [baseLine],
    delivery: 'envio',
    deliveryDate: '2026-08-25',
    shippingCarrier: 'shaloom',
    sellerShippingAmount: 0,
    dropoffPlace: {
      label: 'Av. Primavera 123, Surco',
      district: 'Surco',
      lat: -12.1,
      lng: -77.0,
    },
    shippingNote: 'Tocar timbre',
    shalomLabel: { name: 'Ana Torres', dni: '40328817', phone: '999111222', sede: 'Arequipa / Av Lima' },
    paymentMethod: 'despues',
    orderedAt: '2026-08-24T15:00:00.000Z',
    orderNumber: '2608241500',
    ...overrides,
  };
}

test('el precio de venta usa el registrado y no el mínimo de marketplace', () => {
  assert.equal(productPrice({
    id: 1,
    mainSku: 'A',
    name: 'X',
    sellerPriceMin: 23.97,
    referencePrice: 25,
  }), 25);
  assert.equal(productPrice({
    id: 1,
    mainSku: 'A',
    name: 'X',
    referencePrice: 200,
  }), 200);
  assert.equal(productPrice({
    id: 1,
    mainSku: 'A',
    name: 'X',
    sellerPriceMin: 23.97,
    referencePrice: null,
  }), 23.97);
  assert.equal(productPrice({
    id: 1,
    mainSku: 'A',
    name: 'X',
    sellerPriceMin: 0,
    referencePrice: null,
  }), 0);
});

test('el stock del modal usa available y formatea unidades', () => {
  assert.equal(productStock({ id: 1, mainSku: 'A', name: 'X', available: 12 }), 12);
  assert.equal(productStock({ id: 1, mainSku: 'A', name: 'X', available: 0 }), 0);
  assert.equal(productStock({ id: 1, mainSku: 'A', name: 'X', available: null }), 0);
  assert.equal(formatProductStock({ id: 1, mainSku: 'A', name: 'X', available: 12 }), '12 u');
  assert.equal(formatProductStock({ id: 1, mainSku: 'A', name: 'X', available: 0 }), '0 u');
});

test('un producto en 0 no se puede elegir y la cantidad no pasa el stock', () => {
  const product = { id: 1, mainSku: 'A', name: 'X', available: 0 };
  assert.equal(canSelectProductForSale(product), false);
  assert.equal(remainingSaleStock({ id: 2, mainSku: 'B', name: 'Y', available: 3 }, [
    { ...baseLine, productId: 2, quantity: 2 },
  ]), 1);
  assert.equal(canSelectProductForSale({ id: 2, mainSku: 'B', name: 'Y', available: 3 }, [
    { ...baseLine, productId: 2, quantity: 3 },
  ]), false);
  assert.equal(clampSaleQuantity(9, 3), 3);
  assert.equal(clampSaleQuantity(0, 5), 1);
});

test('parseSellerShippingAmount trata vacío como no puesto y 0 como válido', () => {
  assert.equal(parseSellerShippingAmount(''), null);
  assert.equal(parseSellerShippingAmount(null), null);
  assert.equal(parseSellerShippingAmount('12,5'), 12.5);
  assert.equal(parseSellerShippingAmount(0), 0);
});

test('limaTodayKey usa el calendario de Lima, no UTC', () => {
  // 2026-08-25 02:30 UTC = 2026-08-24 21:30 Lima
  assert.equal(limaTodayKey(new Date('2026-08-25T02:30:00.000Z')), '2026-08-24');
  assert.equal(limaTodayKey(new Date('2026-08-25T12:00:00.000Z')), '2026-08-25');
});

test('limaDateToIso fija mediodía Lima para la fecha de entrega', () => {
  assert.equal(limaDateToIso('2026-08-25'), '2026-08-25T12:00:00-05:00');
  assert.throws(() => limaDateToIso('25/08/2026'), /Fecha de entrega inválida/);
});

test('el número de venta manual tiene 10 dígitos como Falabella/Ripley', () => {
  const number = generateManualOrderNumber(new Date('2026-08-24T20:00:00.000Z'), () => 0.42);
  assert.match(number, /^\d{10}$/);
  assert.equal(number.slice(0, 6), '260824');
  assert.equal(number.slice(6), '4200');
});

test('buildManualSaleOrderPayload genera un pedido de 10 dígitos si no viene orderNumber', () => {
  const { orderNumber: _omit, ...sale } = validSale();
  const payload = buildManualSaleOrderPayload(sale);
  assert.match(payload.externalOrderNumber, /^\d{10}$/);
  assert.equal(payload.externalOrderId, payload.externalOrderNumber);
});

test('saleLinesTotal suma precio por cantidad', () => {
  assert.equal(saleLinesTotal([
    { ...baseLine, unitPrice: 100, quantity: 2 },
    { ...baseLine, id: '2', unitPrice: 50, quantity: 1 },
  ]), 250);
});

test('validateManualSale permite registrar sin nombre del cliente', () => {
  assert.equal(validateManualSale(validSale({ customerName: '  ' })), null);
});

test('validateManualSale permite registrar sin teléfono del cliente', () => {
  assert.equal(validateManualSale(validSale({ customerPhone: '' })), null);
  assert.equal(validateManualSale(validSale({ customerPhone: '123' })), 'Completa el teléfono de 9 dígitos.');
});

test('validateManualSale exige canal, productos, fecha y datos de envío', () => {
  assert.equal(validateManualSale(validSale({ channelAccountId: null })), 'Todavía no hay un canal de venta manual habilitado.');
  assert.equal(validateManualSale(validSale({ lines: [] })), 'Agrega al menos un producto.');
  assert.equal(
    validateManualSale(validSale({ lines: [{ ...baseLine, quantity: 0 }] })),
    'Revisa cantidad y precio de cada producto.',
  );
  assert.equal(
    validateManualSale(validSale({ lines: [{ ...baseLine, available: 0, quantity: 1 }] })),
    'Ese producto no tiene stock.',
  );
  assert.equal(
    validateManualSale(validSale({ lines: [{ ...baseLine, available: 2, quantity: 3 }] })),
    'No hay stock para esa cantidad.',
  );
  assert.equal(validateManualSale(validSale({ deliveryDate: '' })), 'Indica la fecha de entrega.');
  assert.equal(
    validateManualSale(validSale({ shippingCarrier: '' })),
    'Elige el reparto: Marvisuar, Shaloom, Dinsides o Express.',
  );
  assert.equal(
    validateManualSale(validSale({ dropoffPlace: null })),
    'Busca el distrito de Lima metropolitana.',
  );
  assert.equal(
    validateManualSale(validSale({ sellerShippingAmount: null })),
    'Indica el precio de envío.',
  );
  assert.equal(validateManualSale(validSale()), null);
  assert.equal(
    validateManualSale(validSale({
      shippingCarrier: 'nosotros',
      dropoffPlace: {
        label: 'Arequipa',
        district: 'Arequipa',
        province: 'Arequipa',
        department: 'Arequipa',
        lat: -16.409,
        lng: -71.537,
      },
    })),
    'Express no llega ahí. Elige Marvisuar, Shaloom o Dinsides.',
  );
  assert.equal(
    validateManualSale(validSale({
      shippingCarrier: 'nosotros',
      dropoffPlace: {
        label: 'Huaral',
        district: 'Huaral',
        province: 'Huaral',
        department: 'Lima',
        lat: -11.495,
        lng: -77.208,
      },
    })),
    'Express no llega ahí. Elige Marvisuar, Shaloom o Dinsides.',
  );
  assert.equal(
    validateManualSale(validSale({
      shippingCarrier: 'nosotros',
      dropoffPlace: {
        label: 'Ancón',
        district: 'Ancón',
        province: 'Lima',
        department: 'Lima',
        lat: -11.739,
        lng: -77.15,
      },
    })),
    null,
  );
  assert.equal(
    validateManualSale(validSale({
      shippingCarrier: 'nosotros',
      dropoffPlace: {
        label: 'Pucusana',
        district: 'Pucusana',
        province: 'Lima',
        department: 'Lima',
        lat: -12.481,
        lng: -76.797,
      },
    })),
    'Express no llega ahí. Elige Marvisuar, Shaloom o Dinsides.',
  );
  assert.equal(
    validateManualSale(validSale({
      shippingCarrier: 'nosotros',
      dropoffPlace: {
        label: 'Pucusana',
        district: 'Pucusana',
        province: 'Lima',
        department: 'Lima',
        lat: -12.481,
        lng: -76.797,
      },
    }), { districts: [{ key: 'pucusana', enabled: true, amount: 30 }] }),
    null,
  );
  assert.equal(
    validateManualSale(validSale({
      shippingCarrier: 'shaloom',
      dropoffPlace: {
        label: 'Madrid, España',
        district: 'Madrid',
        lat: 40.4168,
        lng: -3.7038,
      },
    })),
    'Esa dirección no está en el Perú.',
  );
});

test('validateManualSale exige DNI, RUC o razón social si se pide comprobante', () => {
  assert.equal(
    validateManualSale(validSale({ documentRequest: 'boleta' })),
    'Escribe el DNI de 8 dígitos.',
  );
  assert.equal(
    validateManualSale(validSale({
      documentRequest: 'boleta',
      customerDocumentNumber: '12345678',
    })),
    null,
  );
  assert.equal(
    validateManualSale(validSale({
      documentRequest: 'boleta',
      boletaIdentity: 'ce',
      customerDocumentNumber: '001234567',
    })),
    null,
  );
  assert.equal(
    validateManualSale(validSale({ documentRequest: 'factura', customerDocumentNumber: '20123456789' })),
    'Escribe la razón social.',
  );
  assert.equal(
    validateManualSale(validSale({
      documentRequest: 'factura',
      customerDocumentNumber: '20123456789',
      legalName: 'LIMBO SAC',
    })),
    'Escribe la dirección fiscal.',
  );
  assert.equal(
    validateManualSale(validSale({
      documentRequest: 'factura',
      customerDocumentNumber: '20123456789',
      legalName: 'LIMBO SAC',
      fiscalAddress: 'Av. La Marina 2055',
    })),
    null,
  );
});

test('buildManualSaleOrderPayload no pide comprobante si el cliente no lo requiere', () => {
  const payload = buildManualSaleOrderPayload(validSale());
  assert.equal(payload.requestedDocumentType, null);
  assert.equal(payload.customer.documentNumber, undefined);
});

test('buildManualSaleOrderPayload guarda boleta o factura sin emitir', () => {
  const boleta = buildManualSaleOrderPayload(validSale({
    documentRequest: 'boleta',
    customerDocumentNumber: '12345678',
  }));
  assert.equal(boleta.requestedDocumentType, 'boleta');
  assert.equal(boleta.customer.documentType, '1');
  assert.equal(boleta.customer.documentNumber, '12345678');

  const factura = buildManualSaleOrderPayload(validSale({
    documentRequest: 'factura',
    customerDocumentNumber: '20990001001',
    legalName: 'LIMBO PERU S.R.L.',
    fiscalAddress: 'Av. La Marina 2055',
  }));
  assert.equal(factura.requestedDocumentType, 'factura');
  assert.equal(factura.customer.documentType, '6');
  assert.equal(factura.customer.documentNumber, '20990001001');
  assert.equal(factura.customer.legalName, 'LIMBO PERU S.R.L.');
  assert.equal(factura.customer.address, 'Av. La Marina 2055');
  assert.equal(factura.customer.name, 'LIMBO PERU S.R.L.');
});

test('validateManualSale permite recojo sin repartidor ni mapa', () => {
  assert.equal(validateManualSale(validSale({
    delivery: 'recojo',
    shippingCarrier: '',
    dropoffPlace: null,
  })), null);
});

test('validateManualSale exige vendedora para atribuir la venta', () => {
  assert.equal(validateManualSale(validSale({ salespersonId: '' })), 'Elige un vendedor.');
});

test('buildManualSaleOrderPayload incluye fecha de entrega y promisedShippingAt', () => {
  const payload = buildManualSaleOrderPayload(validSale());

  assert.equal(payload.promisedShippingAt, '2026-08-25T12:00:00-05:00');
  assert.equal(payload.salespersonId, 'seller-9');
  assert.equal(payload.metadata.deliveryDate, '2026-08-25');
  assert.equal(payload.metadata.origin, 'manual_ui');
  assert.equal(payload.fulfillmentStatus, 'ready_to_ship');
  assert.equal(payload.paymentStatus, 'pending');
  assert.equal(payload.shipping.type, 'envio');
  assert.equal(payload.shipping.carrier, 'shaloom');
  assert.equal(payload.shipping.address, 'Av. Primavera 123, Surco');
  assert.equal(payload.shipping.reference, 'Tocar timbre');
  assert.deepEqual(payload.items[0].metadata, { productId: 44, catalogPrice: 250 });
  assert.equal(payload.customer.phone, '999111222');
});

test('el teléfono del pedido se guarda solo con dígitos', () => {
  const payload = buildManualSaleOrderPayload(validSale({ customerPhone: '999 111 222' }));
  assert.equal(payload.customer.phone, '999111222');
});

test('buildManualSaleOrderPayload en recojo usa la dirección de tienda', () => {
  const payload = buildManualSaleOrderPayload(validSale({
    delivery: 'recojo',
    shippingCarrier: '',
    dropoffPlace: null,
  }));

  assert.equal(payload.shipping.type, 'recojo');
  assert.equal(payload.shipping.carrier, undefined);
  assert.equal(payload.shipping.address, PICKUP_ADDRESS);
  assert.equal(payload.metadata.shippingCarrier, '');
});

test('buildManualSaleOrderPayload marca pagado cuando el cobro no es después', () => {
  const payload = buildManualSaleOrderPayload(validSale({
    paymentMethod: 'efectivo',
    receivedBy: 'Luis',
  }));

  assert.equal(payload.paymentStatus, 'paid');
  assert.equal(payload.metadata.receivedBy, 'Luis');
  assert.equal(payload.metadata.paidTo, '');
});

test('Yape / Plin guarda a quién pagaron y deja la constancia opcional', () => {
  const empresa = buildManualSaleOrderPayload(validSale({ paymentMethod: 'yape_plin' }));
  assert.equal(empresa.metadata.paidTo, 'empresa');
  assert.equal(empresa.metadata.paymentProof, null);

  const vendedor = buildManualSaleOrderPayload(validSale({
    paymentMethod: 'yape_plin',
    paidTo: 'vendedor',
    paymentProof: { name: 'yape.jpg', type: 'image/jpeg', dataUrl: 'data:image/jpeg;base64,xx' },
  }));
  assert.equal(vendedor.metadata.paidTo, 'vendedor');
  assert.equal(vendedor.metadata.paymentProof.name, 'yape.jpg');
});

test('regresión: la venta manual siempre envía fecha de entrega al backend', () => {
  assert.throws(
    () => buildManualSaleOrderPayload(validSale({ deliveryDate: '' })),
    /Indica la fecha de entrega/,
  );

  const payload = buildManualSaleOrderPayload(validSale({ deliveryDate: '2026-08-26' }));
  assert.ok(payload.promisedShippingAt, 'promisedShippingAt no puede faltar');
  assert.equal(payload.metadata.deliveryDate, '2026-08-26');
});

test('Express cobra el precio de la zona, sin recargo por distancia', () => {
  const payload = buildManualSaleOrderPayload(validSale({
    shippingCarrier: 'nosotros',
    dropoffPlace: {
      label: 'Av. La Marina 2055, San Miguel',
      district: 'San Miguel',
      province: 'Lima',
      department: 'Lima',
      lat: -12.0776,
      lng: -77.0905,
    },
  }));

  assert.equal(payload.subtotal, 250);
  assert.equal(payload.shippingAmount, 15);
  assert.equal(payload.total, 265);
  assert.equal(payload.shipping.carrier, 'nosotros');
  assert.equal(payload.shipping.districtAmount, 15);
  assert.equal(payload.shipping.distanceAmount, 0);
  assert.equal(payload.shipping.priceZone, 'Media');
  assert.equal(payload.shipping.zoneKind, 'lima_district');
  assert.equal(payload.shipping.district, 'San Miguel');
});

test('Express persiste el distrito del pin aunque la búsqueda diga otro', () => {
  const payload = buildManualSaleOrderPayload(validSale({
    shippingCarrier: 'nosotros',
    dropoffPlace: {
      label: 'San Miguel, Lima 15047',
      district: 'San Miguel',
      province: 'Lima',
      department: 'Lima',
      lat: -12.114,
      lng: -77.021,
    },
  }));
  assert.equal(payload.shipping.district, 'Surquillo');
  assert.equal(payload.shipping.districtAmount, 10);
  assert.equal(payload.shipping.zoneLabel, 'Surquillo');
  assert.equal(payload.shipping.priceZone, 'Cerca');
});

test('un repartidor tercero cobra el precio que pone el vendedor', () => {
  const sinCobro = buildManualSaleOrderPayload(validSale({ sellerShippingAmount: 0 }));
  assert.equal(sinCobro.shippingAmount, null);
  assert.equal(sinCobro.total, 250);

  const conCobro = buildManualSaleOrderPayload(validSale({ sellerShippingAmount: 18 }));
  assert.equal(conCobro.shippingAmount, 18);
  assert.equal(conCobro.total, 268);
  assert.equal(conCobro.shipping.carrier, 'shaloom');
});

test('Express cobra la zona y no el precio de un tercero', () => {
  const payload = buildManualSaleOrderPayload(validSale({
    shippingCarrier: 'nosotros',
    sellerShippingAmount: 40,
    dropoffPlace: {
      label: 'Av. La Marina 2055, San Miguel',
      district: 'San Miguel',
      province: 'Lima',
      department: 'Lima',
      lat: -12.0776,
      lng: -77.0905,
    },
  }));
  assert.equal(payload.shippingAmount, 15);
  assert.equal(payload.total, 265);
});

test('regresión: el modal de productos muestra stock aunque sea cero', () => {
  assert.equal(formatProductStock({ id: 1, mainSku: 'A', name: 'X', available: 0 }), '0 u');
  assert.notEqual(formatProductStock({ id: 1, mainSku: 'A', name: 'X', available: 3 }), '');
});

test('el flujo con asignación empieza por el vendedor', () => {
  assert.deepEqual(SALE_STEPS.map((step) => step.id), [
    'vendedor',
    'productos',
    'entrega',
    'cliente',
    'pago',
    'resumen',
  ]);
});

test('cada paso solo bloquea por sus propios campos', () => {
  const sinVendedor = validSale({ salespersonId: '' });
  assert.equal(validateSaleStep('vendedor', sinVendedor), 'Elige un vendedor.');
  assert.equal(validateSaleStep('productos', sinVendedor), null);

  // Faltan productos: el paso Cliente igual deja avanzar.
  const sinProductos = validSale({ lines: [] });
  assert.equal(validateSaleStep('vendedor', sinProductos), null);
  assert.equal(validateSaleStep('cliente', sinProductos), null);
  assert.equal(validateSaleStep('productos', sinProductos), 'Agrega al menos un producto.');

  // El nombre es opcional y no bloquea ningún paso.
  const sinCliente = validSale({ customerName: '  ' });
  assert.equal(validateSaleStep('cliente', sinCliente), null);
  assert.equal(validateSaleStep('productos', sinCliente), null);

  const sinTelefono = validSale({ customerPhone: '' });
  assert.equal(validateSaleStep('cliente', sinTelefono), null);
  assert.equal(validateSaleStep('entrega', sinTelefono), null);

  // Falta la dirección: solo bloquea Entrega.
  const sinDireccion = validSale({ dropoffPlace: null });
  assert.equal(validateSaleStep('entrega', sinDireccion), 'Busca el distrito de Lima metropolitana.');
  assert.equal(validateSaleStep('cliente', sinDireccion), null);
  assert.equal(validateSaleStep('productos', sinDireccion), null);

  const sinPrecioEnvio = validSale({ sellerShippingAmount: null });
  assert.equal(validateSaleStep('entrega', sinPrecioEnvio), 'Indica el precio de envío.');
  assert.equal(validateSaleStep('cliente', sinPrecioEnvio), null);
});

test('el comprobante incompleto bloquea el paso Cliente, no el de Entrega', () => {
  const sinDni = validSale({ documentRequest: 'boleta' });
  assert.equal(validateSaleStep('cliente', sinDni), 'Escribe el DNI de 8 dígitos.');
  assert.equal(validateSaleStep('entrega', sinDni), null);
  assert.equal(firstInvalidSaleStep(sinDni), 'cliente');
});

test('el paso Pago exige el nombre de quien recibió el efectivo', () => {
  assert.equal(validateSaleStep('pago', validSale({ paymentMethod: 'despues' })), null);
  assert.equal(validateSaleStep('pago', validSale({ paymentMethod: 'yape_plin', paymentProof: null })), null);
  for (const receivedBy of [undefined, '', '   ']) {
    const sale = validSale({ paymentMethod: 'efectivo', receivedBy });
    assert.equal(validateSaleStep('pago', sale), 'Escribe el nombre de quien recibió el efectivo.');
    assert.equal(validateManualSale(sale), 'Escribe el nombre de quien recibió el efectivo.');
    assert.equal(firstInvalidSaleStep(sale), 'pago');
  }
  assert.equal(validateSaleStep('pago', validSale({ paymentMethod: 'efectivo', receivedBy: ' Ana ' })), null);
});

test('el resumen valida la venta completa antes de registrar', () => {
  assert.equal(validateSaleStep('resumen', validSale()), null);
  assert.equal(
    validateSaleStep('resumen', validSale({ channelAccountId: null })),
    'Todavía no hay un canal de venta manual habilitado.',
  );
  assert.equal(validateSaleStep('resumen', validSale({ lines: [] })), 'Agrega al menos un producto.');
});

test('firstInvalidSaleStep devuelve el primer paso del recorrido que falta', () => {
  assert.equal(firstInvalidSaleStep(validSale()), null);
  assert.equal(firstInvalidSaleStep(validSale({ salespersonId: '', lines: [] })), 'vendedor');
  assert.equal(firstInvalidSaleStep(validSale({ customerName: '' })), null);
  assert.equal(firstInvalidSaleStep(validSale({ customerPhone: '' })), null);
  assert.equal(firstInvalidSaleStep(validSale({ lines: [] })), 'productos');
  assert.equal(firstInvalidSaleStep(validSale({ shippingCarrier: '' })), 'entrega');
  assert.equal(firstInvalidSaleStep(validSale({ sellerShippingAmount: null })), 'entrega');
  // Con dos pasos rotos, devuelve el primero para no hacer retroceder al vendedor dos veces.
  assert.equal(firstInvalidSaleStep(validSale({ customerName: '', lines: [] })), 'productos');
  // El canal es un error de configuración, no un paso del recorrido.
  assert.equal(firstInvalidSaleStep(validSale({ channelAccountId: null })), null);
});


test('el regreso respeta el origen aun cuando el usuario puede acceder a ambas pantallas', async () => {
  const { saleReturnPath } = await import('./registrar-venta.ts');
  assert.equal(saleReturnPath('mis-ventas', true), '/mis-ventas');
  assert.equal(saleReturnPath('orders', true), '/orders');
  assert.equal(saleReturnPath(null, false), '/mis-ventas');
  assert.equal(saleReturnPath('orders', false), '/mis-ventas');
  assert.equal(saleReturnPath(null, true), '/orders');
});

test('la comisión del producto se multiplica por unidades y distingue cero de sin configurar', async () => {
  const { saleProductCommission } = await import('./registrar-venta.ts');
  assert.equal(saleProductCommission([{ commissionAmount: 7.5, quantity: 2 }, { commissionAmount: 3, quantity: 1 }]), 18);
  assert.equal(saleProductCommission([{ commissionAmount: 0, quantity: 2 }]), 0);
  assert.equal(saleProductCommission([{ quantity: 2 }]), undefined);
});

test('el vendedor gana la comisión fija y lo que sube sobre su precio', () => {
  assert.equal(sellerBasePrice(25, 5), 20);
  assert.equal(productProfit({
    id: 1,
    mainSku: 'G-48',
    name: 'Escáner',
    referencePrice: 25,
    sellerPriceMin: 23.97,
    commissionAmount: 5,
  }), 5);
  assert.equal(saleLineProfit({ catalogPrice: 25, unitPrice: 25, quantity: 1, commissionAmount: 5 }), 5);
  assert.equal(saleLineProfit({ catalogPrice: 25, unitPrice: 28, quantity: 1, commissionAmount: 5 }), 8);
  assert.equal(saleLineProfit({ catalogPrice: 25, unitPrice: 23, quantity: 1, commissionAmount: 5 }), 3);
  assert.equal(saleLineProfit({ catalogPrice: 25, unitPrice: 23, quantity: 2, commissionAmount: 5 }), 6);
  assert.equal(saleLineProfit({ catalogPrice: 25, unitPrice: 25, quantity: 1 }), null);
  assert.equal(saleProfit([
    { catalogPrice: 25, unitPrice: 28, quantity: 1, commissionAmount: 5 },
    { catalogPrice: 10, unitPrice: 10, quantity: 1, commissionAmount: 2 },
  ]), 10);
  assert.equal(saleProfit([{ catalogPrice: 25, unitPrice: 25, quantity: 1 }]), null);
});

test('Shaloom exige la etiqueta completa y la guarda en el envío', () => {
  assert.equal(
    validateManualSale(validSale({ shalomLabel: { name: 'Ana', dni: '4032', phone: '999111222', sede: '' } })),
    'Completa la etiqueta Shalom: falta DNI, sede.',
  );
  assert.equal(validateManualSale(validSale({ shalomLabel: null })), 'Completa la etiqueta Shalom: falta nombre, DNI, celular, sede.');
  const payload = buildManualSaleOrderPayload(validSale({
    shalomLabel: { name: ' Ana Torres ', dni: '40328817', phone: '999111222', sede: ' Arequipa / Av Lima ' },
  }));
  assert.deepEqual(payload.shipping.shalom, {
    name: 'Ana Torres',
    dni: '40328817',
    phone: '999111222',
    sede: 'Arequipa / Av Lima',
  });
});

test('otros repartos no piden ni guardan etiqueta Shalom', () => {
  const sale = validSale({ shippingCarrier: 'marvisuar', shalomLabel: null });
  assert.equal(validateManualSale(sale), null);
  assert.equal(buildManualSaleOrderPayload(sale).shipping.shalom, undefined);
});

test('Dinsides pide nombre, celular que empiece con 9 y calle y número de 10 letras o números', () => {
  const dinsides = (overrides = {}) => validSale({ shippingCarrier: 'dinsides', shippingStreet: 'Av. Larco 345, Dpto 402', ...overrides });
  assert.equal(validateSaleStep('cliente', dinsides()), null);
  assert.match(validateSaleStep('cliente', dinsides({ customerName: ' ' })), /nombre/);
  assert.match(validateSaleStep('cliente', dinsides({ customerPhone: '' })), /celular/);
  assert.match(validateSaleStep('cliente', dinsides({ customerPhone: '014445555' })), /empiece con 9/);
  assert.match(validateSaleStep('cliente', dinsides({ shippingStreet: '' })), /calle/);
  assert.match(validateSaleStep('cliente', dinsides({ shippingStreet: 'Jr. Ica 330' })), /10 letras/);
  assert.equal(validateSaleStep('cliente', validSale({ shippingCarrier: 'nosotros', customerName: '', customerPhone: '' })), null, 'Express sigue igual');
});

test('Dinsides cobra al entregar por defecto; «Ya pagó» exige un método', () => {
  const sale = validSale({ shippingCarrier: 'dinsides', shippingStreet: 'Av. Larco 345, Dpto 402', sellerShippingAmount: 10, paymentMethod: 'yape_plin', paidTo: 'empresa' });
  const payload = buildManualSaleOrderPayload(sale);
  assert.equal(payload.paymentStatus, 'pending');
  assert.deepEqual(payload.metadata.collectOnDelivery, { carrier: 'dinsides', amount: 260 });
  assert.equal(payload.metadata.paymentMethod, 'despues');
  assert.equal(payload.metadata.paidTo, '');
  assert.equal(payload.shipping.address, 'Av. Larco 345, Dpto 402, Av. Primavera 123, Surco');
  assert.equal(payload.shipping.recipient, 'Ana');
  assert.equal(payload.shipping.phone, '999111222');
  const paid = buildManualSaleOrderPayload({ ...sale, collectOnDelivery: false });
  assert.equal(paid.paymentStatus, 'paid');
  assert.equal(paid.metadata.collectOnDelivery, undefined);
  assert.match(validateSaleStep('pago', { ...sale, collectOnDelivery: false, paymentMethod: 'despues' }), /cómo pagó/);
});
