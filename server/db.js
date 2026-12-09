import { setTimeout as delay } from 'node:timers/promises';
import mysql from 'mysql2/promise';

const url = process.env.MYSQL_URL ? new URL(process.env.MYSQL_URL) : null;
const pool = mysql.createPool({
  host: process.env.DB_HOST ?? url?.hostname ?? process.env.MYSQLHOST ?? '127.0.0.1',
  port: Number(process.env.DB_PORT ?? (url?.port || process.env.MYSQLPORT || 3306)),
  user: process.env.DB_USER ?? (url && decodeURIComponent(url.username)) ?? process.env.MYSQLUSER ?? 'root',
  password: process.env.DB_PASSWORD ?? (url && decodeURIComponent(url.password)) ?? process.env.MYSQLPASSWORD ?? '',
  database: process.env.DB_NAME ?? (url && decodeURIComponent(url.pathname.slice(1))) ?? process.env.MYSQLDATABASE ?? 'activity_room_booking',
  timezone: 'Z',
  dateStrings: true,
  charset: 'utf8mb4',
  connectionLimit: 4,
  maxIdle: 2,
  idleTimeout: 15000,
  queueLimit: 100,
  connectTimeout: 3000,
  enableKeepAlive: false
});

const connectionErrors = new Set([
  'ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT', 'EPIPE', 'EAI_AGAIN',
  'PROTOCOL_CONNECTION_LOST', 'PROTOCOL_SEQUENCE_TIMEOUT', 'ER_SERVER_SHUTDOWN'
]);

async function acquire() {
  for (const retryDelay of [250, 750, null]) {
    let connection;
    try {
      connection = await pool.getConnection();
      await connection.query({ sql: "SET SESSION time_zone = '+00:00'", timeout: 3000 });
    } catch (error) {
      connection?.destroy();
      if (retryDelay === null || !connectionErrors.has(error.code)) throw error;
      await delay(retryDelay);
      continue;
    }
    return connection;
  }
}

export async function query(connection, sql, args = []) {
  if (connection !== pool) {
    const [result] = await connection.execute(sql, args);
    return result;
  }
  const acquired = await acquire();
  try {
    return await query(acquired, sql, args);
  } finally {
    acquired.release();
  }
}

export async function transaction(work) {
  // The transaction body and COMMIT always run at most once per acquisition.
  const connection = await acquire();
  try {
    await connection.query('SET TRANSACTION ISOLATION LEVEL READ COMMITTED');
    await connection.beginTransaction();
    const result = await work(connection);
    await connection.commit();
    return result;
  } catch (error) {
    try {
      await connection.rollback();
    } catch {
      connection.destroy();
    }
    throw error;
  } finally {
    connection.release();
  }
}

export { pool };
