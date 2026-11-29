import { readFile } from 'node:fs/promises';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import QRCode from 'qrcode';
import { A4_HEIGHT, A4_WIDTH, LABELS_PER_PAGE } from './shipping-label-sheet.js';

const PAGE_MARGIN = 14;
const CELL_GAP = 10;
const MAX_LABELS = 200;

const INK = rgb(0.09, 0.11, 0.12);
const MUTED = rgb(0.38, 0.42, 0.45);
const LINE = rgb(0.78, 0.82, 0.84);
const PAPER = rgb(1, 1, 1);
const TEAL = rgb(0.05, 0.45, 0.43);
const TEAL_SOFT = rgb(0.90, 0.97, 0.96);
const BLACK = rgb(0, 0, 0);

// Versión monocromática del logo oficial de apps/storefront/public/limbo-logo.svg.
const LIMBO_PRINT_LOGO = new URL('./assets/limbo-logo-print.png', import.meta.url);

const CARRIER_LABELS = {
  marvisuar: 'Marvisuar',
  shaloom: 'Shalom',
  olva: 'Olva',
  dinsides: 'Dinsides',
  nosotros: 'Express',
};

export function deliveryLine(order = {}) {
  const shipping = order.shipping || {};
  const metadata = order.metadata || {};
  const type = String(shipping.type || metadata.delivery || '').trim().toLowerCase();
  if (type === 'recojo') return 'Recojo en tienda';
  const carrier = CARRIER_LABELS[String(shipping.carrier || metadata.shippingCarrier || '').trim().toLowerCase()];
  if (carrier) return `Envío · ${carrier}`;
  if (type === 'envio' || shipping.trackingCode) return 'Envío';
  return 'Entrega propia';
}

export function shippingAddressLine(shipping = {}) {
  const raw = shipping.address;
  const base = typeof raw === 'string' && raw.trim() !== '[object Object]'
    ? raw.split(',')
    : raw && typeof raw === 'object'
      ? [raw.Address1, raw.address1, raw.address, raw.line1, raw.Address2, raw.address2, raw.line2,
        raw.district, raw.District, raw.City, raw.city]
      : [];
  const region = shipping.region || shipping.department;
  const parts = [...base, shipping.district, shipping.province, region]
    .map((value) => String(value || '').trim())
    .filter(Boolean);
  return [...new Map(parts.map((part) => [part.toLocaleLowerCase('es-PE'), part])).values()].join(', ');
}

function safePdfText(font, value) {
  const source = String(value ?? '')
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201c\u201d]/g, '"')
    .replace(/[\u2013\u2014]/g, '-')
    .replace(/\u2026/g, '...')
    .replace(/\s+/g, ' ')
    .trim();
  let result = '';
  for (const character of source) {
    try {
      font.encodeText(character);
      result += character;
    } catch {
      result += '?';
    }
  }
  return result;
}

function wrapPdfText(font, value, size, maxWidth, maxLines = 2) {
  const safe = safePdfText(font, value);
  if (!safe) return [];
  const words = safe.split(' ');
  const lines = [];
  let current = '';
  for (const word of words) {
    const candidate = current ? `${current} ${word}` : word;
    if (font.widthOfTextAtSize(candidate, size) <= maxWidth || !current) {
      current = candidate;
      continue;
    }
    lines.push(current);
    current = word;
    if (lines.length === maxLines) break;
  }
  if (lines.length < maxLines && current) lines.push(current);
  return lines.slice(0, maxLines);
}

function orderNumber(order) {
  return String(order.externalOrderNumber || order.externalOrderId || order.id || '').trim() || `PED-${order.id}`;
}

function customerName(order) {
  return String(order.shipping?.recipient || '').trim() || String(order.customer?.name || '').trim() || 'Cliente no informado';
}

function itemLines(order) {
  return (Array.isArray(order.items) ? order.items : []).map((item) => ({
    sku: String(item.sku || item.providerSku || item.sellerSku || '').trim() || 'Sin SKU',
    name: String(item.description || item.name || '').trim() || 'Producto',
    quantity: Math.max(1, Number(item.quantity) || 1),
  }));
}

function drawManualLabel(page, fonts, order, bounds) {
  const { regular, bold } = fonts;
  const { x, y, width, height } = bounds;
  const headerHeight = 28;
  const number = orderNumber(order);
  const seller = String(order.companyName || order.channelAccountName || '').trim();
  const items = itemLines(order);
  const units = items.reduce((total, item) => total + item.quantity, 0);

  page.drawRectangle({
    x, y, width, height,
    color: PAPER,
    borderColor: LINE,
    borderWidth: 1,
  });
  page.drawRectangle({
    x, y: y + height - headerHeight, width, height: headerHeight,
    color: TEAL,
  });
  const delivery = wrapPdfText(bold, deliveryLine(order), 8, width - 118, 1)[0] || 'Entrega';
  page.drawText('ZENTOFACT', {
    x: x + 10,
    y: y + height - 18,
    size: 8,
    font: bold,
    color: PAPER,
  });
  page.drawText(delivery, {
    x: x + width - 10 - bold.widthOfTextAtSize(delivery, 8),
    y: y + height - 18,
    size: 8,
    font: bold,
    color: PAPER,
  });

  page.drawRectangle({
    x: x + 8,
    y: y + height - 78,
    width: width - 16,
    height: 42,
    color: TEAL_SOFT,
  });
  page.drawText('PEDIDO', {
    x: x + 14,
    y: y + height - 50,
    size: 6.5,
    font: bold,
    color: MUTED,
  });
  const numberSize = number.length > 16 ? 13 : 16;
  page.drawText(wrapPdfText(bold, number, numberSize, width - 36, 1)[0] || number, {
    x: x + 14,
    y: y + height - 70,
    size: numberSize,
    font: bold,
    color: INK,
  });

  page.drawText('CLIENTE', {
    x: x + 12,
    y: y + height - 96,
    size: 6.2,
    font: bold,
    color: MUTED,
  });
  wrapPdfText(bold, customerName(order), 10, width - 24, 2).forEach((line, index) => {
    page.drawText(line, {
      x: x + 12,
      y: y + height - 110 - index * 12,
      size: 10,
      font: bold,
      color: INK,
    });
  });

  const reference = String(order.shipping?.reference || '').trim();
  const address = [shippingAddressLine(order.shipping), reference && `Ref. ${reference}`].filter(Boolean).join(' · ');
  if (address) {
    wrapPdfText(regular, address, 8, width - 24, 3).forEach((line, index) => {
      page.drawText(line, {
        x: x + 12,
        y: y + height - 138 - index * 10,
        size: 8,
        font: regular,
        color: INK,
      });
    });
  }

  const phone = String(order.shipping?.phone || '').trim() || String(order.customer?.phone || '').trim();
  if (phone) {
    page.drawText(wrapPdfText(regular, `Tel. ${phone}`, 8, width - 24, 1)[0], {
      x: x + 12,
      y: y + 92,
      size: 8,
      font: regular,
      color: MUTED,
    });
  }

  page.drawLine({
    start: { x: x + 10, y: y + 84 },
    end: { x: x + width - 10, y: y + 84 },
    thickness: 0.6,
    color: LINE,
  });
  page.drawText(`${items.length} producto${items.length === 1 ? '' : 's'}  ·  ${units} unid.`, {
    x: x + 12,
    y: y + 70,
    size: 7.5,
    font: bold,
    color: MUTED,
  });

  items.slice(0, 4).forEach((item, index) => {
    const lineY = y + 56 - index * 12;
    const qty = `x${item.quantity}`;
    page.drawText(qty, {
      x: x + 12,
      y: lineY,
      size: 8,
      font: bold,
      color: INK,
    });
    const desc = wrapPdfText(regular, `${item.sku}  ${item.name}`, 7.5, width - 48, 1)[0] || item.sku;
    page.drawText(desc, {
      x: x + 36,
      y: lineY,
      size: 7.5,
      font: regular,
      color: INK,
    });
  });
  if (items.length > 4) {
    page.drawText(`+${items.length - 4} productos más`, {
      x: x + 12,
      y: y + 8,
      size: 7,
      font: regular,
      color: MUTED,
    });
  }

  if (seller) {
    const sellerLine = wrapPdfText(bold, seller, 7, width - 24, 1)[0];
    page.drawText(sellerLine, {
      x: x + width - 12 - bold.widthOfTextAtSize(sellerLine, 7),
      y: y + 10,
      size: 7,
      font: bold,
      color: MUTED,
    });
  }
}

function isLimboWebOrder(order) {
  return order.channelCode === 'external'
    && /^limbo(?:[.\s]|$)/i.test(String(order.companyName || '').trim());
}

// Página pública de seguimiento de Limbo: `?codigo=L-K7Q2XM`, el mismo enlace
// que recibe el cliente por correo (apps/commerce trackingPageUrl).
const LIMBO_TRACKING_PAGE = 'https://limbo.pe/seguimiento';
const LIMBO_TRACKING_CODE = /^L-[0-9A-Z]{6}$/;

/** Enlace de seguimiento solo para códigos de Limbo con el formato público. */
export function limboTrackingUrl(order = {}) {
  if (!isLimboWebOrder(order)) return null;
  const code = String(order.externalOrderNumber || '').trim().replace(/^#/, '').toUpperCase();
  return LIMBO_TRACKING_CODE.test(code) ? `${LIMBO_TRACKING_PAGE}?codigo=${encodeURIComponent(code)}` : null;
}

const REGION_NAMES = {
  ancash: 'Áncash',
  apurimac: 'Apurímac',
  huanuco: 'Huánuco',
  junin: 'Junín',
  'san-martin': 'San Martín',
};

/** La tienda manda el departamento como slug (`lima-metropolitana`); en la etiqueta va legible. */
function regionName(value) {
  const raw = String(value || '').trim();
  if (!/^[a-z]+(?:-[a-z]+)*$/.test(raw)) return raw;
  return REGION_NAMES[raw] || raw.split('-')
    .map((word, index) => (index > 0 && ['de', 'del', 'la'].includes(word) ? word : word[0].toUpperCase() + word.slice(1)))
    .join(' ');
}

/** Calle, distrito y provincia/departamento por separado, para agruparlos en la etiqueta. */
function destinationParts(shipping = {}) {
  const raw = shipping.address;
  const object = raw && typeof raw === 'object' ? raw : null;
  const pick = (...values) => values.map((value) => String(value || '').trim()).find(Boolean) || '';
  const district = pick(shipping.district, object?.district, object?.District, object?.City, object?.city);
  const street = typeof raw === 'string' && raw.trim() !== '[object Object]'
    ? raw.trim()
    : [object?.Address1, object?.address1, object?.line1, object?.address, object?.Address2, object?.address2, object?.line2]
      .map((value) => String(value || '').trim())
      .filter(Boolean)
      .join(', ');
  if (!district) return { street: shippingAddressLine(shipping), district: '', area: '' };
  const seen = new Set([district.toLocaleLowerCase('es-PE')]);
  const area = [shipping.province, regionName(shipping.region || shipping.department)]
    .map((value) => String(value || '').trim())
    .filter((value) => {
      const key = value.toLocaleLowerCase('es-PE');
      if (!value || seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .join(', ');
  return { street, district, area };
}

/** Todas las líneas; si pasan de `maxLines`, la última termina en "...". */
function clampLines(font, value, size, maxWidth, maxLines) {
  const lines = wrapPdfText(font, value, size, maxWidth, Infinity);
  if (lines.length <= maxLines) return { lines, clipped: false };
  const kept = lines.slice(0, maxLines);
  let last = `${kept[maxLines - 1]} ${lines[maxLines]}`;
  while (last.length > 1 && font.widthOfTextAtSize(`${last}...`, size) > maxWidth) last = last.slice(0, -1).trimEnd();
  kept[maxLines - 1] = `${last}...`;
  return { lines: kept, clipped: true };
}

// De más grande a más chica. Se usa la primera escala en que todo el destino entra
// completo; los nombres y direcciones largos bajan de tamaño en vez de cortarse.
const SCALE_STEPS = [
  { name: 30, street: 18, reference: 12, district: 27, phone: 24 },
  { name: 24, street: 15, reference: 10.5, district: 21, phone: 19 },
  { name: 18, street: 12, reference: 9, district: 17, phone: 16 },
  { name: 14, street: 10, reference: 8, district: 14, phone: 14 },
];
// Pasos intermedios para que el bloque llene el espacio sin saltos bruscos de tamaño.
const DESTINATION_SCALES = SCALE_STEPS.flatMap((from, index) => {
  const to = SCALE_STEPS[index + 1];
  if (!to) return [from];
  return [0, 0.2, 0.4, 0.6, 0.8].map((t) => Object.fromEntries(
    Object.keys(from).map((key) => [key, Math.round((from[key] + (to[key] - from[key]) * t) * 4) / 4]),
  ));
});

function layoutDestination(fonts, order, innerWidth, available) {
  const { regular, bold } = fonts;
  const { street, district, area } = destinationParts(order.shipping);
  const reference = String(order.shipping?.reference || '').trim();
  const phone = String(order.shipping?.phone || '').trim() || String(order.customer?.phone || '').trim();
  // El nombre baja solo hasta entrar en dos líneas, sin arrastrar al resto del destino.
  const fitName = (largest) => {
    for (let size = largest; size >= 14; size -= 0.5) {
      const name = clampLines(bold, customerName(order), size, innerWidth, 2);
      if (!name.clipped) return { size, ...name };
    }
    return { size: 14, ...clampLines(bold, customerName(order), 14, innerWidth, 3) };
  };
  const build = (baseScale, caps) => {
    const name = fitName(baseScale.name);
    const scale = { ...baseScale, name: name.size };
    const streetLines = clampLines(regular, street || 'Dirección no informada', scale.street, innerWidth, caps.street);
    const referenceLines = reference && caps.reference
      ? clampLines(regular, `Ref. ${reference}`, scale.reference, innerWidth, caps.reference)
      : { lines: [], clipped: false };
    const bandPad = 8;
    const districtText = safePdfText(bold, district.toLocaleUpperCase('es-PE'));
    const districtSize = districtText
      ? Math.min(scale.district, (innerWidth - bandPad * 2) / bold.widthOfTextAtSize(districtText, 1))
      : 0;
    const areaLines = area ? clampLines(regular, area, 8.5, innerWidth - bandPad * 2, 1).lines : [];
    const band = districtText ? bandPad + districtSize * 0.72 + (areaLines.length ? 13 : 0) + bandPad : 0;
    const height = 7 + 8 // título DESTINATARIO
      + name.lines.length * scale.name * 1.1
      + 8 + streetLines.lines.length * scale.street * 1.22
      + (referenceLines.lines.length ? 3 + referenceLines.lines.length * scale.reference * 1.25 : 0)
      + (band ? 10 + band : 0)
      + (phone ? 12 + scale.phone * 0.72 : 0);
    return {
      scale, name, street: streetLines, reference: referenceLines, district: districtText, districtSize,
      area: areaLines[0] || '', band, bandPad, phone, height,
      clipped: name.clipped || streetLines.clipped || referenceLines.clipped,
    };
  };
  for (const scale of DESTINATION_SCALES) {
    const layout = build(scale, { street: 5, reference: 3 });
    if (!layout.clipped && layout.height <= available) return layout;
  }
  // Datos extremos: en la letra mínima se acorta primero la referencia y luego la
  // calle, para que el teléfono nunca pise el bloque del pedido.
  const smallest = DESTINATION_SCALES.at(-1);
  const fallbacks = [[8, 4], [8, 3], [7, 2], [6, 2], [6, 1], [5, 1], [4, 1], [4, 0]];
  for (const [street, referenceCap] of fallbacks) {
    const layout = build(smallest, { street, reference: referenceCap });
    if (layout.height <= available) return layout;
  }
  return build(smallest, { street: 3, reference: 0 });
}

/** QR vectorial (sin imagen): corridas horizontales de módulos negros. */
function drawQr(page, value, { x, y, size }) {
  const { modules } = QRCode.create(value, { errorCorrectionLevel: 'M' });
  const cell = size / modules.size;
  for (let row = 0; row < modules.size; row += 1) {
    let column = 0;
    while (column < modules.size) {
      if (!modules.get(row, column)) {
        column += 1;
        continue;
      }
      const start = column;
      while (column < modules.size && modules.get(row, column)) column += 1;
      page.drawRectangle({
        x: x + start * cell,
        y: y + size - (row + 1) * cell,
        width: (column - start) * cell,
        height: cell,
        color: BLACK,
      });
    }
  }
}

/**
 * Etiqueta de despacho de tienda web (Limbo y otras tiendas propias), en negro
 * para impresoras láser o térmicas. Arriba la marca, al centro el destino como un
 * solo bloque (nombre, calle, referencia, distrito resaltado y teléfono) y abajo
 * el pedido con su conteo y, en Limbo, el QR del seguimiento público.
 */
function drawWebDispatchLabel(page, fonts, order, bounds, logo) {
  const { regular, bold } = fonts;
  const { x, y, width, height } = bounds;
  const pad = 16;
  const left = x + pad;
  const right = x + width - pad;
  const top = y + height;
  const innerWidth = right - left;
  const text = (value, at, size, font = regular, { maxWidth = innerWidth, from = left, color = BLACK } = {}) => {
    const safe = safePdfText(font, value);
    if (!safe) return 0;
    const fitted = Math.min(size, maxWidth / font.widthOfTextAtSize(safe, 1));
    page.drawText(safe, { x: from, y: at, font, size: fitted, color });
    return font.widthOfTextAtSize(safe, fitted);
  };
  const caption = (value, at, options) => text(value, at, 7, bold, options);
  const rule = (at, thickness) => page.drawLine({ start: { x: left, y: at }, end: { x: right, y: at }, thickness, color: BLACK });

  page.drawRectangle({ x, y, width, height, color: PAPER, borderColor: BLACK, borderWidth: 0.8 });

  // Marca y, si ya se eligió, el repartidor.
  const headerRule = top - 50;
  const carrier = CARRIER_LABELS[String(order.shipping?.carrier || '').trim().toLowerCase()];
  const carrierText = carrier ? safePdfText(bold, carrier.toLocaleUpperCase('es-PE')) : '';
  const carrierWidth = carrierText ? bold.widthOfTextAtSize(carrierText, 9) + 14 : 0;
  if (logo) {
    const scaled = logo.scaleToFit(122, 27);
    page.drawImage(logo, { x: left, y: headerRule + (50 - scaled.height) / 2, ...scaled });
  } else {
    text(order.companyName || 'Tienda web', headerRule + 18, 16, bold, { maxWidth: innerWidth - carrierWidth - 10 });
  }
  if (carrierText) {
    page.drawRectangle({
      x: right - carrierWidth, y: headerRule + 16, width: carrierWidth, height: 18,
      borderColor: BLACK, borderWidth: 1,
    });
    text(carrierText, headerRule + 22, 9, bold, { from: right - carrierWidth + 7 });
  }
  rule(headerRule, 1.6);

  // Pedido: código grande, conteo y QR de seguimiento.
  const trackingUrl = limboTrackingUrl(order);
  const qrSize = trackingUrl ? 70 : 0;
  const footerRule = y + 106;
  const footerWidth = innerWidth - (qrSize ? qrSize + 14 : 0);
  const items = itemLines(order);
  const units = items.reduce((total, item) => total + item.quantity, 0);
  caption('PEDIDO', footerRule - 18);
  text(orderNumber(order), footerRule - 44, 25, bold, { maxWidth: footerWidth });
  text(`${items.length} producto${items.length === 1 ? '' : 's'} · ${units} unid.`, footerRule - 61, 10, bold, { maxWidth: footerWidth });
  if (trackingUrl) {
    drawQr(page, trackingUrl, { x: right - qrSize, y: y + 16, size: qrSize });
    text('Escanea para seguir tu pedido', y + 27, 7.5, regular, { maxWidth: footerWidth });
    text('limbo.pe/seguimiento', y + 17, 7.5, bold, { maxWidth: footerWidth });
  }
  rule(footerRule, 1.6);

  // Destino como un solo bloque, en la escala más grande que entre completa.
  const layout = layoutDestination(fonts, order, innerWidth, headerRule - footerRule - 32);
  const { scale } = layout;
  let cursor = headerRule - 18;
  caption('DESTINATARIO', cursor);
  cursor -= 8;
  layout.name.lines.forEach((line) => {
    cursor -= scale.name * 0.9;
    text(line, cursor, scale.name, bold);
    cursor -= scale.name * 0.2;
  });
  cursor -= 8;
  layout.street.lines.forEach((line) => {
    cursor -= scale.street * 0.95;
    text(line, cursor, scale.street);
    cursor -= scale.street * 0.27;
  });
  if (layout.reference.lines.length) {
    cursor -= 3;
    layout.reference.lines.forEach((line) => {
      cursor -= scale.reference * 0.95;
      text(line, cursor, scale.reference);
      cursor -= scale.reference * 0.3;
    });
  }
  if (layout.band) {
    cursor -= 10;
    page.drawRectangle({ x: left, y: cursor - layout.band, width: innerWidth, height: layout.band, color: BLACK });
    const districtBaseline = cursor - layout.bandPad - layout.districtSize * 0.72;
    text(layout.district, districtBaseline, layout.districtSize, bold, { from: left + layout.bandPad, maxWidth: innerWidth - layout.bandPad * 2, color: PAPER });
    if (layout.area) {
      text(layout.area, districtBaseline - 13, 8.5, regular, { from: left + layout.bandPad, maxWidth: innerWidth - layout.bandPad * 2, color: PAPER });
    }
    cursor -= layout.band;
  }
  if (layout.phone) {
    cursor -= 12 + scale.phone * 0.72;
    const labelWidth = text('Tel.', cursor, scale.phone * 0.55);
    text(layout.phone, cursor, scale.phone, bold, { from: left + labelWidth + 5, maxWidth: innerWidth - labelWidth - 5 });
  }
}

/** Datos de agencia guardados al registrar una venta con Shaloom. */
export function shalomLabelData(order = {}) {
  const shipping = order.shipping || {};
  if (String(shipping.carrier || '').trim().toLowerCase() !== 'shaloom') return null;
  const raw = shipping.shalom;
  if (!raw || typeof raw !== 'object') return null;
  const label = {
    name: String(raw.name || '').trim(),
    dni: String(raw.dni || '').trim(),
    phone: String(raw.phone || '').trim(),
    sede: String(raw.sede || '').trim(),
  };
  return label.name || label.dni || label.phone || label.sede ? label : null;
}

/** El tamaño más grande en que el texto entra completo en una o dos líneas. */
function fitPdfLines(font, value, maxWidth, sizes, singleLineMin = Infinity) {
  const safe = safePdfText(font, value);
  // Una sola línea mientras la letra no baje de `singleLineMin`.
  for (const size of sizes) {
    if (size < singleLineMin) break;
    if (font.widthOfTextAtSize(safe, size) <= maxWidth) return { size, lines: [safe] };
  }
  for (const size of sizes) {
    const lines = wrapPdfText(font, safe, size, maxWidth, 2);
    const fits = lines.join(' ') === safe && lines.every((line) => font.widthOfTextAtSize(line, size) <= maxWidth);
    if (fits) return { size, lines };
  }
  const size = sizes.at(-1);
  return { size, lines: wrapPdfText(font, safe, size, maxWidth, 3) };
}

/** Dos etiquetas Shalom, una abajo de otra, en una hoja A4 horizontal. */
export const SHALOM_LABELS_PER_PAGE = 2;

/** Formato de la plantilla de Excel: NOMBRE, DNI, CELULAR y SEDE en dos columnas, sin grilla, dentro de un borde. */
function drawShalomLabel(page, fonts, order, label, bounds) {
  const { regular, bold } = fonts;
  const { x, y, width, height } = bounds;
  page.drawRectangle({ x, y, width, height, color: PAPER, borderColor: INK, borderWidth: 1.4 });

  const keyWidth = Math.round(width * 0.26);
  const valueWidth = width - keyWidth - 48;
  const rows = [
    ['NOMBRE', label.name.toUpperCase()],
    ['DNI', label.dni],
    ['CELULAR', label.phone],
    ['SEDE', label.sede],
  ].map(([key, value]) => ({ key, ...fitPdfLines(bold, value || '-', valueWidth, [26, 23, 20, 17, 14, 12], 17) }));
  const keySize = 18;
  const rowGap = 12;
  const rowHeights = rows.map((row) => Math.max(keySize, row.lines.length * row.size * 1.15));
  const blockHeight = rowHeights.reduce((total, rowHeight) => total + rowHeight, 0) + rowGap * (rows.length - 1);
  let top = y + height / 2 + blockHeight / 2;

  rows.forEach((row, index) => {
    const rowHeight = rowHeights[index];
    const middle = top - rowHeight / 2;
    page.drawText(row.key, {
      x: x + 24 + (keyWidth - bold.widthOfTextAtSize(row.key, keySize)) / 2,
      y: middle - keySize * 0.35,
      size: keySize,
      font: bold,
      color: INK,
    });
    const lineHeight = row.size * 1.15;
    const firstLine = middle + ((row.lines.length - 1) * lineHeight) / 2;
    row.lines.forEach((line, lineIndex) => {
      page.drawText(line, {
        x: x + 24 + keyWidth + (valueWidth - bold.widthOfTextAtSize(line, row.size)) / 2,
        y: firstLine - lineIndex * lineHeight - row.size * 0.35,
        size: row.size,
        font: bold,
        color: INK,
      });
    });
    top -= rowHeight + rowGap;
  });

  const footerText = wrapPdfText(regular, `Pedido ${orderNumber(order)}`, 8, width - 24, 1)[0];
  if (footerText) {
    page.drawText(footerText, {
      x: x + width - 12 - regular.widthOfTextAtSize(footerText, 8),
      y: y + 10,
      size: 8,
      font: regular,
      color: MUTED,
    });
  }
}

export async function buildManualLabelSheet(orders = []) {
  if (!Array.isArray(orders) || !orders.length) {
    throw new Error('Selecciona al menos un pedido manual para imprimir.');
  }
  if (orders.length > MAX_LABELS) {
    throw new Error(`Puedes imprimir hasta ${MAX_LABELS} etiquetas manuales por vez.`);
  }

  const pdf = await PDFDocument.create();
  const fonts = {
    regular: await pdf.embedFont(StandardFonts.Helvetica),
    bold: await pdf.embedFont(StandardFonts.HelveticaBold),
  };
  const cellWidth = (A4_WIDTH - PAGE_MARGIN * 2 - CELL_GAP) / 2;
  const cellHeight = (A4_HEIGHT - PAGE_MARGIN * 2 - CELL_GAP) / 2;
  // Shalom usa la hoja acostada: ancho y alto del A4 intercambiados.
  const shalomHeight = (A4_WIDTH - PAGE_MARGIN * 2 - CELL_GAP) / SHALOM_LABELS_PER_PAGE;
  const newPage = (landscape = false) => {
    const [pageWidth, pageHeight] = landscape ? [A4_HEIGHT, A4_WIDTH] : [A4_WIDTH, A4_HEIGHT];
    const page = pdf.addPage([pageWidth, pageHeight]);
    page.drawRectangle({ x: 0, y: 0, width: pageWidth, height: pageHeight, color: PAPER });
    return page;
  };

  // Shalom va en su propia hoja de 2; el resto de pedidos manuales sigue en la hoja de 4.
  const shalom = [];
  const regular = [];
  for (const order of orders) {
    const label = shalomLabelData(order);
    if (label) shalom.push({ order, label });
    else regular.push(order);
  }

  const limboLogo = regular.some(isLimboWebOrder) ? await pdf.embedPng(await readFile(LIMBO_PRINT_LOGO)) : null;
  let page = null;
  regular.forEach((order, index) => {
    const slot = index % LABELS_PER_PAGE;
    if (slot === 0) page = newPage();
    const column = slot % 2;
    const row = Math.floor(slot / 2);
    const bounds = {
      x: PAGE_MARGIN + column * (cellWidth + CELL_GAP),
      y: A4_HEIGHT - PAGE_MARGIN - (row + 1) * cellHeight - row * CELL_GAP,
      width: cellWidth,
      height: cellHeight,
    };
    if (order.channelCode === 'external') {
      drawWebDispatchLabel(page, fonts, order, bounds, isLimboWebOrder(order) ? limboLogo : null);
    } else {
      drawManualLabel(page, fonts, order, bounds);
    }
  });

  shalom.forEach(({ order, label }, index) => {
    const slot = index % SHALOM_LABELS_PER_PAGE;
    if (slot === 0) page = newPage(true);
    drawShalomLabel(page, fonts, order, label, {
      x: PAGE_MARGIN,
      y: A4_WIDTH - PAGE_MARGIN - (slot + 1) * shalomHeight - slot * CELL_GAP,
      width: A4_HEIGHT - PAGE_MARGIN * 2,
      height: shalomHeight,
    });
  });

  return pdf.save();
}
