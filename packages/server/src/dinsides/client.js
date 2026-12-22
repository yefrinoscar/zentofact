// Cliente de la API para tiendas de Dinsides (v1): https://dinsides.com/api.
// Autentica con `Authorization: Bearer dk_live_…|dk_test_…`. Nunca registra el
// header ni la clave, y la quita de cualquier mensaje que devuelva.
// Errores en application/problem+json: se programa contra `code`.

export const DINSIDES_BASE_URL = 'https://api-tiendas.dinsides.com/v1';
export const DEFAULT_TIMEOUT_MS = 20_000;
export const API_KEY_RE = /^dk_(live|test)_[A-Za-z0-9_-]{40,120}$/;

export class DinsidesApiError extends Error {
  constructor({ status = null, code = null, message, detail = null, errores = [], requestId = null, retryable = false, codigoExistente = null }) {
    super(message);
    this.name = 'DinsidesApiError';
    this.status = status;
    this.code = code;
    this.detail = detail;
    this.errores = errores;
    this.requestId = requestId;
    this.retryable = retryable;
    this.codigoExistente = codigoExistente;
  }
}

export function redactKey(value) {
  return String(value ?? '').replace(/dk_(live|test)_[A-Za-z0-9_-]+/g, 'dk_$1_…');
}

/** Modo de la clave por su prefijo, o null si no tiene forma de clave de Dinsides. */
export function keyMode(apiKey) {
  const match = API_KEY_RE.exec(String(apiKey || '').trim());
  return match ? match[1] : null;
}

export function keyHint(apiKey) {
  const value = String(apiKey || '').trim();
  const mode = keyMode(value) || 'live';
  return value.length > 12 ? `dk_${mode}_…${value.slice(-4)}` : `dk_${mode}_…`;
}

function encodeQuery(params = {}) {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === null || value === '') continue;
    search.append(key, String(value));
  }
  const text = search.toString();
  return text ? `?${text}` : '';
}

/** Mensaje legible de un problem+json: el detalle y, en validación, cada campo. */
export function problemMessage(problem = {}) {
  const base = String(problem.detail || problem.title || 'Dinsides rechazó la solicitud.');
  const fields = Array.isArray(problem.errores) ? problem.errores : [];
  if (!fields.length) return base;
  const list = fields.slice(0, 5).map((entry) => `${entry.campo}: ${entry.mensaje || entry.codigo}`).join('; ');
  return `${base} ${list}`;
}

export function createDinsidesClient({
  apiKey,
  baseUrl = DINSIDES_BASE_URL,
  fetchImpl = globalThis.fetch,
  timeoutMs = DEFAULT_TIMEOUT_MS,
} = {}) {
  const key = String(apiKey || '').trim();
  if (!keyMode(key)) throw new DinsidesApiError({ message: 'La clave de Dinsides no es válida. Debe empezar con dk_live_ o dk_test_.' });

  async function request(method, path, { query, body, idempotencyKey, accept = 'application/json' } = {}) {
    const url = `${baseUrl}${path}${encodeQuery(query)}`;
    const headers = { Authorization: `Bearer ${key}`, Accept: accept };
    let payload;
    if (body !== undefined) {
      payload = JSON.stringify(body);
      headers['Content-Type'] = 'application/json';
      headers['Content-Length'] = String(Buffer.byteLength(payload));
    }
    if (idempotencyKey) headers['Idempotency-Key'] = idempotencyKey;
    // El timeout también corta la lectura del cuerpo, no solo la conexión.
    const failed = (error) => {
      const timeout = error?.name === 'TimeoutError' || error?.name === 'AbortError';
      return new DinsidesApiError({
        message: timeout ? 'Dinsides no respondió a tiempo.' : `No se pudo conectar con Dinsides: ${redactKey(error?.message)}`,
        retryable: true,
      });
    };
    let response;
    try {
      response = await fetchImpl(url, {
        method,
        headers,
        body: payload,
        redirect: 'manual',
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (error) {
      throw failed(error);
    }
    const requestId = response.headers.get('x-request-id');
    if (response.ok && accept === 'application/pdf') {
      const bytes = await response.arrayBuffer().catch((error) => { throw failed(error); });
      return { buffer: Buffer.from(bytes), requestId, replayed: false };
    }
    const text = await response.text().catch((error) => { throw failed(error); });
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch { data = null; }
    if (!response.ok) {
      const problem = data && typeof data === 'object' ? data : {};
      throw new DinsidesApiError({
        status: response.status,
        code: problem.code || null,
        message: redactKey(problemMessage(problem)) || `Dinsides respondió ${response.status}.`,
        detail: problem.detail ? redactKey(problem.detail) : null,
        errores: Array.isArray(problem.errores) ? problem.errores : [],
        requestId: problem.request_id || requestId,
        retryable: problem.reintentable === true || response.status >= 500 || [408, 429].includes(response.status),
        codigoExistente: problem.codigo_existente || null,
      });
    }
    return { data, requestId, replayed: response.headers.get('idempotent-replayed') === 'true' };
  }

  return {
    cuenta: async () => (await request('GET', '/cuenta')).data,
    distritos: async () => (await request('GET', '/catalogos/distritos')).data?.datos || [],
    motivosAnulacion: async () => (await request('GET', '/catalogos/motivos-anulacion')).data?.datos || [],
    cotizar: async (body) => (await request('POST', '/cotizaciones', { body })).data,
    validarEnvio: async (body) => (await request('POST', '/envios/validar', { body })).data,
    crearEnvio: (body, idempotencyKey) => request('POST', '/envios', { body, idempotencyKey }),
    consultarEnvio: async (codigo) => (await request('GET', `/envios/${encodeURIComponent(codigo)}`)).data,
    listarEnvios: async (query) => (await request('GET', '/envios', { query })).data,
    anularEnvio: (codigo, body, idempotencyKey) => request('POST', `/envios/${encodeURIComponent(codigo)}/anulacion`, { body, idempotencyKey }),
    etiqueta: async (codigo, formato = 'a4_6') => (await request('GET', `/envios/${encodeURIComponent(codigo)}/etiqueta`, {
      query: { formato },
      accept: 'application/pdf',
    })).buffer,
  };
}
