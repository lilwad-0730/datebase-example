import { readFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { pool } from './db.js';

// Connection-level errors only. Schema or lock errors are never retried.
const retryableCodes = new Set([
  'ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT', 'EPIPE', 'EAI_AGAIN',
  'PROTOCOL_CONNECTION_LOST', 'PROTOCOL_SEQUENCE_TIMEOUT', 'ER_SERVER_SHUTDOWN'
]);
// Railway MySQL can be asleep when the pre-deploy step starts; wait and retry the whole migration.
const retryDelays = [2000, 5000, 10000, 20000, 30000];

async function migrateOnce() {
  let connection;
  let locked = false;
  try {
    connection = await pool.getConnection();
    const [[lock]] = await connection.query("SELECT GET_LOCK('activity-room-schema', 30) AS acquired");
    if (lock.acquired !== 1) throw new Error('Migration lock unavailable');
    locked = true;
    const apply = async (file) => {
      const sql = await readFile(new URL('../' + file, import.meta.url), 'utf8');
      // These project SQL files contain only simple statements, no routines or delimiters.
      for (const statement of sql.replace(/^\s*--.*$/gm, '').split(';').filter((s) => s.trim())) {
        await connection.query(statement);
      }
    };
    const [tables] = await connection.query(`SELECT TABLE_NAME FROM information_schema.TABLES
      WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME IN ('rooms','registrants','bookings')`);
    if (tables.length === 0) await apply('database/migrations/001_initial.sql');
    else if (tables.length !== 3) throw new Error('Incomplete schema; inspect before retrying');
    const [columns] = await connection.query("SHOW COLUMNS FROM bookings LIKE 'management_code_hash'");
    if (!columns.length) await apply('database/migrations/002_management_code.sql');
    if (process.argv.includes('--demo')) {
      const [[counts]] = await connection.query(`SELECT (SELECT COUNT(*) FROM rooms)
        + (SELECT COUNT(*) FROM registrants) + (SELECT COUNT(*) FROM bookings) AS total`);
      if (Number(counts.total) === 0) await apply('database/seeds/001_demo.sql');
      else console.log('Demo seed skipped: database already contains data.');
    }
    console.log('Schema ready (including management_code_hash).');
  } finally {
    if (locked) await connection.query("SELECT RELEASE_LOCK('activity-room-schema')").catch(() => {});
    connection?.release();
  }
}

let succeeded = false;
try {
  for (let attempt = 0; ; attempt++) {
    try {
      await migrateOnce();
      succeeded = true;
      break;
    } catch (error) {
      if (!retryableCodes.has(error.code) || attempt >= retryDelays.length) {
        // Connection errors can include credentials or connection URLs; report only the code.
        console.error('Migration failed:', error.code ?? 'SCHEMA_OR_LOCK_ERROR');
        break;
      }
      console.error(`Database not ready (${error.code}); retry ${attempt + 1}/${retryDelays.length}`);
      await delay(retryDelays[attempt]);
    }
  }
} finally {
  if (!succeeded) process.exitCode = 1;
  await pool.end();
}
