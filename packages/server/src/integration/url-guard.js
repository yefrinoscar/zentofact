// Validación SSRF de URLs que el admin configura y a las que el servidor
// llama: webhooks de la "API propia" y el backend de las tiendas Medusa.
// https a un host público. Solo en entorno test (serverKeyEnv) se aceptan
// localhost/IPs privadas, y http a localhost, para pruebas locales.

import { lookup as dnsLookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { serverKeyEnv } from './crypto.js';

export class UrlGuardError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.name = 'UrlGuardError';
    this.status = status;
  }
}

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '::1']);
const INTERNAL_SUFFIXES = ['.localhost', '.internal', '.local'];

function ipv4Parts(host) {
  if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(host)) return null;
  const parts = host.split('.').map(Number);
  return parts.every((part) => part <= 255) ? parts : null;
}

function privateIpv4([a, b]) {
  return a === 0 || a === 10 || a === 127 || (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) ||
    (a === 198 && (b === 18 || b === 19)) || a >= 224;
}

/** IPv6 literal (sin corchetes) de loopback, no especificada, link-local, ULA o IPv4 mapeada privada. */
function privateIpv6(host) {
  const value = host.toLowerCase();
  if (value === '::' || value === '::1') return true;
  const mapped = value.match(/^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/);
  if (mapped) return !ipv4Parts(mapped[1]) || privateIpv4(ipv4Parts(mapped[1]));
  const hexMapped = value.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
  if (hexMapped) {
    const hi = parseInt(hexMapped[1], 16);
    return privateIpv4([hi >> 8, hi & 255]);
  }
  const first = parseInt(value.split(':')[0] || '0', 16);
  return (first & 0xfe00) === 0xfc00 || (first & 0xffc0) === 0xfe80 || (first & 0xff00) === 0xff00;
}

/** true si la IP literal (v4 o v6) es interna. */
export function isPrivateAddress(address) {
  const value = String(address || '').toLowerCase().replace(/^\[|\]$/g, '');
  const v4 = ipv4Parts(value);
  if (v4) return privateIpv4(v4);
  if (value.includes(':')) return privateIpv6(value);
  return true;
}

/** true si el host apunta a la red interna (loopback, privada, link-local, ULA o nombre interno). */
export function isInternalHost(hostname) {
  const host = String(hostname || '').toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
  if (!host || LOCAL_HOSTS.has(host) || INTERNAL_SUFFIXES.some((suffix) => host.endsWith(suffix))) return true;
  const v4 = ipv4Parts(host);
  if (v4) return privateIpv4(v4);
  if (host.includes(':')) return privateIpv6(host);
  return false;
}

/**
 * Valida sin red. `label` nombra la URL en los mensajes. Devuelve el objeto URL.
 */
export function checkPublicUrl(value, { env = process.env, label = 'La URL', example = 'https://…', maxLength = 500 } = {}) {
  const raw = String(value || '').trim();
  let url;
  try {
    url = new URL(raw);
  } catch {
    throw new UrlGuardError(`Escribe la URL completa (${example}).`);
  }
  const testEnv = serverKeyEnv(env) === 'test';
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (url.protocol !== 'https:' && !(testEnv && url.protocol === 'http:' && LOCAL_HOSTS.has(host))) {
    throw new UrlGuardError(`${label} debe usar https.`);
  }
  if (!testEnv && isInternalHost(url.hostname)) {
    throw new UrlGuardError(`${label} debe apuntar a un dominio público; no se aceptan localhost, IPs privadas ni nombres internos.`);
  }
  if (url.username || url.password) throw new UrlGuardError(`${label} no puede llevar usuario ni contraseña.`);
  if (raw.length > maxLength) throw new UrlGuardError(`${label} es demasiado larga.`);
  return url;
}

/**
 * En live resuelve el nombre y rechaza si alguna IP es interna (un dominio
 * público que apunta a la red privada). En test no resuelve.
 */
export async function assertResolvesPublic(url, { env = process.env, label = 'La URL', lookup = dnsLookup } = {}) {
  if (serverKeyEnv(env) === 'test') return;
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (isIP(host)) return; // los literales ya se revisaron en checkPublicUrl
  let addresses;
  try {
    addresses = await lookup(host, { all: true, verbatim: true });
  } catch {
    throw new UrlGuardError(`${label}: no se pudo resolver ${host}.`);
  }
  const list = Array.isArray(addresses) ? addresses : [addresses];
  if (!list.length || list.some((entry) => isPrivateAddress(entry?.address ?? entry))) {
    throw new UrlGuardError(`${label} debe apuntar a un dominio público; ${host} resuelve a una IP interna.`);
  }
}

/** URL del webhook de una tienda de la API propia (sin DNS; uso síncrono). */
export function validateWebhookUrl(value, env = process.env) {
  return checkPublicUrl(value, {
    env,
    label: 'La URL del webhook',
    example: 'https://…/hooks/zentofact',
  }).toString();
}

/**
 * URL del backend de una tienda Medusa: valida, resuelve DNS en live y
 * devuelve el origen + ruta sin barra final, sin query ni fragmento.
 */
export async function validateBackendUrl(value, { env = process.env, lookup } = {}) {
  const label = 'La URL del backend';
  const raw = String(value || '').trim();
  const url = checkPublicUrl(raw, { env, label, example: 'https://mi-tienda-medusa.up.railway.app', maxLength: 300 });
  if (url.search || url.hash || raw.includes('?') || raw.includes('#')) {
    throw new UrlGuardError(`${label} no puede llevar parámetros (?) ni fragmentos (#).`);
  }
  await assertResolvesPublic(url, { env, label, ...(lookup ? { lookup } : {}) });
  const path = url.pathname.replace(/\/+$/, '').replace(/\/admin$/, '');
  return `${url.origin}${path}`;
}
