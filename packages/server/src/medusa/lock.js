// Lock de sesión por clave (pg_try_advisory_lock) en un cliente propio: si
// otra réplica o vuelta ya tiene la clave, se omite el trabajo.
export async function withAdvisoryLock(pool, key, work) {
  if (typeof pool.connect !== 'function') return { skipped: false, result: await work() };
  const client = await pool.connect();
  let locked = false;
  try {
    locked = (await client.query('select pg_try_advisory_lock(hashtextextended($1, 0)) as ok', [key])).rows[0]?.ok === true;
    if (!locked) return { skipped: true };
    return { skipped: false, result: await work() };
  } finally {
    if (locked) await client.query('select pg_advisory_unlock(hashtextextended($1, 0))', [key]).catch(() => {});
    client.release();
  }
}
