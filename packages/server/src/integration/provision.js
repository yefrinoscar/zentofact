// Alta de la integración de una tienda: llave de API y endpoint de webhook.
//   npm run integration:provision -- --account <channelAccountId> --webhook-url <url>
//   npm run integration:provision -- --company <companyId> --create-account --webhook-url <url>
// Imprime la llave y el secreto whsec_ UNA sola vez; en la base solo quedan el
// hash de la llave y el secreto cifrado.

import { encryptSecret, generateApiKey, generateWebhookSecret, serverKeyEnv } from './crypto.js';
import { DEFAULT_STORE_SETTINGS, ISSUANCE_MODES, documentRequirementForIssuance, storeSettings } from './settings.js';
import { SCOPES } from './auth.js';

export function parseProvisionArgs(argv) {
  const options = { scopes: [...SCOPES] };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    const next = () => {
      const value = argv[index + 1];
      if (value === undefined || value.startsWith('--')) throw new Error(`Falta el valor de ${arg}.`);
      index += 1;
      return value;
    };
    if (arg === '--account') options.accountId = Number(next());
    else if (arg === '--company') options.companyId = Number(next());
    else if (arg === '--create-account') options.createAccount = true;
    else if (arg === '--webhook-url') options.webhookUrl = next();
    else if (arg === '--env') options.env = next();
    else if (arg === '--display-name') options.displayName = next();
    else if (arg === '--external-account-id') options.externalAccountId = next();
    else if (arg === '--issuance-mode') options.issuanceMode = next();
    else if (arg === '--policy-only') options.policyOnly = true;
    else if (arg === '--scopes') options.scopes = next().split(',').map((scope) => scope.trim()).filter(Boolean);
    else if (arg === '--help' || arg === '-h') options.help = true;
    else throw new Error(`Opción desconocida: ${arg}`);
  }
  if (options.help) return options;
  if (options.createAccount) {
    if (!Number.isInteger(options.companyId) || options.companyId <= 0) throw new Error('--create-account requiere --company <id>.');
  } else if (!Number.isInteger(options.accountId) || options.accountId <= 0) {
    throw new Error('Indica --account <channelAccountId> o --company <id> --create-account.');
  }
  if (options.webhookUrl && !/^https?:\/\//i.test(options.webhookUrl)) throw new Error('--webhook-url debe empezar con http:// o https://.');
  if (options.env && !['live', 'test'].includes(options.env)) throw new Error('--env debe ser live o test.');
  if (options.issuanceMode && !ISSUANCE_MODES.includes(options.issuanceMode)) {
    throw new Error('--issuance-mode debe ser on_request o always.');
  }
  if (options.policyOnly && (!options.issuanceMode || options.createAccount || options.webhookUrl || options.env)) {
    throw new Error('--policy-only requiere --account <id> y --issuance-mode on_request|always; no crea credenciales.');
  }
  const unknownScope = options.scopes.find((scope) => !SCOPES.includes(scope));
  if (unknownScope) throw new Error(`Scope desconocido: ${unknownScope}`);
  return options;
}

export async function provisionIntegration(db, options, { env = process.env } = {}) {
  if (options.issuanceMode && !ISSUANCE_MODES.includes(options.issuanceMode)) {
    throw new Error('Modo de emisión inválido.');
  }
  if (options.policyOnly && (!options.accountId || !options.issuanceMode || options.createAccount || options.webhookUrl || options.env)) {
    throw new Error('Indica una cuenta existente y su nuevo modo de emisión.');
  }
  const client = typeof db.connect === 'function' ? await db.connect() : db;
  const owns = client !== db;
  try {
    if (owns) await client.query('begin');
    let accountId = options.accountId;
    if (options.createAccount) {
      const channel = (await client.query(`select id from order_channels where code='external'`)).rows[0];
      if (!channel) throw new Error('No existe el canal external (Pedido externo).');
      const company = (await client.query(
        `select id, coalesce(nullif(nombre_comercial, ''), nullif(nombre, ''), razon_social) as name from companies where id=$1`,
        [options.companyId],
      )).rows[0];
      if (!company) throw new Error(`No existe la empresa ${options.companyId}.`);
      const settings = { ...DEFAULT_STORE_SETTINGS, ...(options.issuanceMode ? { issuanceMode: options.issuanceMode } : {}) };
      const row = (await client.query(
        `insert into order_channel_accounts (
           company_id, channel_id, external_account_id, display_name,
           auto_create_orders, document_requirement, document_type_policy, settings, active
         ) values ($1, $2, $3, $4, true, $5, 'automatic', $6, true)
         on conflict (company_id, channel_id, external_account_id) do update set
           settings = $6::jsonb || order_channel_accounts.settings,
           updated_at = now()
         returning id`,
        [
          company.id,
          channel.id,
          options.externalAccountId || 'tienda-web',
          options.displayName || `Tienda web · ${company.name || company.id}`,
          documentRequirementForIssuance(settings.issuanceMode),
          JSON.stringify(settings),
        ],
      )).rows[0];
      accountId = Number(row.id);
    }
    const account = (await client.query(
      `select a.id, a.settings, a.document_requirement, ch.code as channel_code from order_channel_accounts a
       join order_channels ch on ch.id=a.channel_id where a.id=$1 for update of a`,
      [accountId],
    )).rows[0];
    if (!account) throw new Error(`No existe la cuenta de canal ${accountId}.`);
    if (!['external'].includes(account.channel_code)) {
      throw new Error(`La cuenta ${accountId} es del canal ${account.channel_code}; la integración es para el canal external.`);
    }
    if (options.policyOnly && account.settings?.integration !== true) {
      throw new Error(`La cuenta ${accountId} aún no tiene una integración configurada.`);
    }
    const issuanceMode = options.issuanceMode || storeSettings(account).issuanceMode;
    const documentRequirement = documentRequirementForIssuance(issuanceMode);
    if (account.settings?.integration !== true ||
        account.settings.issuanceMode !== issuanceMode ||
        account.document_requirement !== documentRequirement) {
      const settings = { ...DEFAULT_STORE_SETTINGS, ...(account.settings || {}), integration: true, issuanceMode };
      await client.query(
        `update order_channel_accounts set settings=$2, document_requirement=$3, updated_at=now() where id=$1`,
        [accountId, JSON.stringify(settings), documentRequirement],
      );
    }
    if (options.policyOnly) {
      if (owns) await client.query('commit');
      return { accountId, issuanceMode };
    }
    const keyEnv = options.env || serverKeyEnv(env);
    const key = generateApiKey(keyEnv);
    await client.query(
      `insert into integration_keys (key_id, channel_account_id, env, secret_hash, scopes, label)
       values ($1, $2, $3, $4, $5, $6)`,
      [key.keyId, accountId, keyEnv, key.secretHash, options.scopes || [...SCOPES], options.label || 'provision-cli'],
    );
    let webhookSecret = null;
    if (options.webhookUrl) {
      webhookSecret = generateWebhookSecret();
      const replaced = (await client.query(
        `update integration_endpoints set active=false, disabled_reason='reemplazado', disabled_at=now(), updated_at=now()
         where channel_account_id=$1 and active and transport='webhook' returning id`,
        [accountId],
      )).rows.map((row) => Number(row.id));
      const endpointId = Number((await client.query(
        `insert into integration_endpoints (channel_account_id, url, secret_encrypted, transport) values ($1, $2, $3, 'webhook') returning id`,
        [accountId, options.webhookUrl, encryptSecret(webhookSecret, env)],
      )).rows[0].id);
      if (replaced.length) {
        // Lo encolado para el endpoint reemplazado se entrega al nuevo (con el
        // secreto nuevo). Una fila por evento: UNIQUE(event_id, endpoint_id).
        await client.query(
          `update integration_deliveries d set endpoint_id=$1, locked_until=null, updated_at=now()
           where d.id in (
             select distinct on (p.event_id) p.id from integration_deliveries p
             where p.endpoint_id = any($2::bigint[]) and p.status='pending'
               and not exists (select 1 from integration_deliveries x where x.event_id=p.event_id and x.endpoint_id=$1)
             order by p.event_id, p.id
           )`,
          [endpointId, replaced],
        );
      }
    }
    if (owns) await client.query('commit');
    return { accountId, apiKey: key.token, keyId: key.keyId, env: keyEnv, webhookUrl: options.webhookUrl || null, webhookSecret };
  } catch (error) {
    if (owns) await client.query('rollback').catch(() => {});
    throw error;
  } finally {
    if (owns) client.release();
  }
}

const HELP = `Uso:
  npm run integration:provision -- --account <channelAccountId> --webhook-url <url>
  npm run integration:provision -- --company <companyId> --create-account --webhook-url <url>
  npm run integration:provision -- --account <channelAccountId> --policy-only --issuance-mode on_request|always
Opciones: --env live|test, --issuance-mode on_request|always, --display-name, --external-account-id, --scopes a,b`;

async function main() {
  const { config } = await import('dotenv');
  const { fileURLToPath } = await import('node:url');
  const { dirname, resolve } = await import('node:path');
  config({ path: resolve(dirname(fileURLToPath(import.meta.url)), '../../../../.env') });
  const options = parseProvisionArgs(process.argv.slice(2));
  if (options.help) {
    console.log(HELP);
    return;
  }
  const core = await import('@zentofact/core');
  await core.runMigrations(core.pool);
  try {
    const result = await provisionIntegration(core.pool, options);
    if (options.policyOnly) {
      console.log(`Cuenta de canal: ${result.accountId} (modo de emisión: ${result.issuanceMode})`);
      return;
    }
    console.log(`Cuenta de canal: ${result.accountId} (entorno de la llave: ${result.env})`);
    console.log('Guarda estos valores ahora; no se vuelven a mostrar.');
    console.log(`ZENTOFACT_API_KEY=${result.apiKey}`);
    if (result.webhookSecret) {
      console.log(`ZENTOFACT_WEBHOOK_SECRET=${result.webhookSecret}`);
      console.log(`Webhook: ${result.webhookUrl}`);
    }
  } finally {
    await core.pool.end();
  }
}

if (process.argv[1] && import.meta.url === (await import('node:url')).pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(`Error: ${error.message}`);
    process.exit(1);
  });
}
