// Workers de las Tiendas Medusa. Corren dentro de startIntegrationWorkers
// (mismo INTEGRATION_WORKERS_ENABLED). Las entregas del outbox (despacho y
// comprobantes) las hace el worker de webhooks con el transporte `medusa`.
import { LISTINGS_LOOP_EVERY_MS, processMedusaListings } from './listings.js';
import { pollMedusaStores } from './poller.js';
import { processMedusaStock, STOCK_PUSH_EVERY_MS } from './stock.js';

export const POLL_EVERY_MS = 60_000;

export function medusaWorkerLoops() {
  return [
    { name: 'medusa-pedidos', intervalMs: POLL_EVERY_MS, work: () => pollMedusaStores() },
    { name: 'medusa-stock', intervalMs: STOCK_PUSH_EVERY_MS, work: () => processMedusaStock() },
    // Cada tienda se lee cada 10 min (last_listings_sync_at); la vuelta revisa cada minuto.
    { name: 'medusa-publicaciones', intervalMs: LISTINGS_LOOP_EVERY_MS, work: () => processMedusaListings() },
  ];
}
