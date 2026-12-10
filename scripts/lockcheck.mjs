import { Pool } from '@neondatabase/serverless';
import 'dotenv/config';
const pool = new Pool({ connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: false } });
const KEY = 987_654_321;

const c1 = await pool.connect();
await c1.query('SELECT pg_advisory_lock($1)', [KEY]);
console.log('c1 locked');

// second client should block
const c2 = await pool.connect();
const t = Date.now();
const res = await Promise.race([
  c2.query('SELECT pg_try_advisory_lock($1) AS got', [KEY]).then((r) => ({ got: r.rows[0].got })),
  new Promise((r) => setTimeout(() => r({ timeout: true }), 3000)),
]);
console.log('c2 try_advisory_lock ->', res, 'elapsed', Date.now() - t);
c2.release();
await c1.query('SELECT pg_advisory_unlock($1)', [KEY]);
c1.release();
await pool.end();
