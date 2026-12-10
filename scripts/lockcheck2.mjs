import { Pool } from '@neondatabase/serverless';
import 'dotenv/config';
const KEY = 987_654_321;
const mode = process.argv[2];
const pool = new Pool({ connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: false } });
const c = await pool.connect();
if (mode === 'hold') {
  await c.query('SELECT pg_advisory_lock($1)', [KEY]);
  console.log('holder: locked');
  await new Promise((r) => setTimeout(r, 8000));
  await c.query('SELECT pg_advisory_unlock($1)', [KEY]);
  console.log('holder: released');
} else {
  const t = Date.now();
  const r = await Promise.race([
    c.query('SELECT pg_try_advisory_lock($1) AS got', [KEY]).then((x) => ({ got: x.rows[0].got })),
    new Promise((r) => setTimeout(() => r({ timeout: true }), 5000)),
  ]);
  console.log('probe: ', r, 'elapsed', Date.now() - t);
}
c.release();
await pool.end();
