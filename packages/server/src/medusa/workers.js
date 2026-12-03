// Workers de las Tiendas Medusa. Corren dentro de startIntegrationWorkers
// (mismo INTEGRATION_WORKERS_ENABLED). Las entregas del outbox (despacho y
// comprobantes) las hace el worker de webhooks con el transporte `medusa`.
import { pollMedusaStores } from './poller.js';
import { processMedusaStock, STOCK_PUSH_EVERY_MS } from './stock.js';

export const POLL_EVERY_MS = 60_000;

export function medusaWorkerLoops() {
  return [
    { name: 'medusa-pedidos', intervalMs: POLL_EVERY_MS, work: () => pollMedusaStores() },
    { name: 'medusa-stock', intervalMs: STOCK_PUSH_EVERY_MS, work: () => processMedusaStock() },
  ];
}
