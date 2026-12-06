// Configuración automática de la cuenta Dinsides desde variables de entorno.
//
//   DINSIDES_API_KEY   clave de API (dk_live_… en producción). Solo en Railway.
//   DINSIDES_COMPANY   RUC o nombre comercial de la empresa (p. ej. LIMBO).
//
// Al arrancar, si las dos existen, se conecta (o se actualiza) la cuenta Dinsides
// de esa empresa igual que desde Empresas → Canales → Dinsides: valida la clave
// contra Dinsides y la guarda cifrada. Si la clave guardada ya es la misma, no
// llama a Dinsides. Nunca registra la clave.

import { keyHint } from './client.js';
import { saveDinsidesAccount } from './service.js';

const log = (...args) => console.log('[dinsides]', ...args);

export async function findBootstrapCompany(db, ref) {
  const value = String(ref || '').trim();
  if (!value) return null;
  const rows = (await db.query(
    `select id from companies
     where ruc = $1
        or upper(coalesce(nullif(nombre_comercial, ''), nullif(nombre, ''), razon_social)) = upper($1)
     order by id`,
    [value],
  )).rows;
  if (rows.length !== 1) return { ambiguous: rows.length > 1, id: null };
  return { ambiguous: false, id: Number(rows[0].id) };
}

export async function bootstrapDinsidesFromEnv(db, env = process.env, deps = {}) {
  const apiKey = String(env.DINSIDES_API_KEY || '').trim();
  const companyRef = String(env.DINSIDES_COMPANY || '').trim();
  if (!apiKey || !companyRef) return { skipped: 'sin variables' };
  const company = await findBootstrapCompany(db, companyRef);
  if (!company?.id) {
    const reason = company?.ambiguous ? `«${companyRef}» coincide con varias empresas` : `no hay una empresa «${companyRef}»`;
    log(`no se configuró la cuenta: ${reason}. Usa el RUC en DINSIDES_COMPANY.`);
    return { skipped: reason };
  }
  const existing = (await db.query(
    'select key_hint, active from dinsides_accounts where company_id=$1',
    [company.id],
  )).rows[0];
  if (existing && existing.key_hint === keyHint(apiKey)) return { companyId: company.id, unchanged: true };
  const account = await (deps.save || saveDinsidesAccount)(db, company.id, {
    apiKey,
    actor: 'env:DINSIDES_API_KEY',
  }, deps);
  log(`cuenta configurada para la empresa ${company.id}: ${account.mode}, ${account.keyHint}, ${account.districts.length} distritos.`);
  return { companyId: company.id, mode: account.mode, keyHint: account.keyHint };
}
