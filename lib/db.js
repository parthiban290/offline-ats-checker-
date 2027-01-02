/* Server-only PostgreSQL pool and error mapping.
   Uses one connection per warm serverless instance (max: 1). */
'use strict';

const { Pool } = require('pg');

let pool = null;
let poolUrl = '';

function databaseUrl(env) {
  return String((env && env.DATABASE_URL) || (env === undefined ? process.env.DATABASE_URL : '') || '').trim();
}

function isLocalUrl(raw) {
  try {
    const parsed = new URL(raw);
    return /^(localhost|127\.0\.0\.1|::1)$/i.test(parsed.hostname);
  } catch (e) {
    return false;
  }
}

function poolOptions(raw) {
  const sslMode = (function () {
    try { return (new URL(raw).searchParams.get('sslmode') || '').toLowerCase(); }
    catch (e) { return ''; }
  })();
  const options = {
    connectionString: raw,
    max: 1,
    min: 0,
    idleTimeoutMillis: 10000,
    connectionTimeoutMillis: 6000,
    query_timeout: 10000,
    allowExitOnIdle: true
  };
  if (sslMode !== 'disable' && !isLocalUrl(raw) && sslMode !== 'prefer') {
    options.ssl = { rejectUnauthorized: false };
  }
  return options;
}

function isConfigured(env) {
  return !!databaseUrl(env);
}

function getPool(env) {
  const raw = databaseUrl(env);
  if (!raw) {
    throw Object.assign(new Error('Database is not configured. Add DATABASE_URL to the server environment.'), {
      status: 503,
      code: 'DATABASE_NOT_CONFIGURED'
    });
  }
  if (!pool || poolUrl !== raw) {
    if (pool) pool.end().catch(function () {});
    pool = new Pool(poolOptions(raw));
    poolUrl = raw;
    pool.on('error', function () {
      // Idle connection errors are surfaced by the next query; never log credentials.
    });
  }
  return pool;
}

async function query(text, params, env) {
  return getPool(env).query(text, params || []);
}

async function withTransaction(fn, env) {
  const client = await getPool(env).connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    try { await client.query('ROLLBACK'); } catch (e) { /* ignore rollback failure */ }
    throw err;
  } finally {
    client.release();
  }
}

function dbErrorStatus(err) {
  if (!err) return 503;
  if (err.status) return err.status;
  const code = String(err.code || '');
  // Missing relation/column/function means db/schema.sql has not been applied.
  if (code === '42P01' || code === '42703' || code === '42883') return 503;
  if (
    code === 'ECONNREFUSED' || code === 'ENOTFOUND' || code === 'ETIMEDOUT' ||
    code === '28P01' || code === '28000' || code === '3D000' || code === '57P01' ||
    code === '53300' || code === '08006' || code === '08003'
  ) return 503;
  if (err.status) return err.status;
  return 500;
}

function publicDbError(err) {
  const code = String((err && err.code) || '');
  if ((err && err.code === 'DATABASE_NOT_CONFIGURED') || code === 'DATABASE_NOT_CONFIGURED') {
    return { status: 503, code: 'DATABASE_NOT_CONFIGURED', error: 'Database is not configured. Add DATABASE_URL to the server environment.' };
  }
  if (code === '42P01' || code === '42703' || code === '42883') {
    return { status: 503, code: 'DATABASE_SCHEMA_MISSING', error: 'Database schema is missing or outdated. Run db/schema.sql against your PostgreSQL database, then try again.' };
  }
  if (code === '23505') {
    return { status: 409, code: 'DUPLICATE', error: 'A record with this email already exists.' };
  }
  if (code === '23503') {
    return { status: 409, code: 'REFERENCE_ERROR', error: 'That record is still referenced by an interview. Cancel the interview first.' };
  }
  if (code === '23514') {
    return { status: 400, code: 'CHECK_VIOLATION', error: 'The submitted values are not valid.' };
  }
  const status = dbErrorStatus(err);
  if (status === 503) {
    return { status: 503, code: 'DATABASE_UNAVAILABLE', error: 'Could not connect to the database. Check DATABASE_URL and that the database is reachable.' };
  }
  return { status: 500, code: 'DATABASE_ERROR', error: 'The database request failed. Please try again.' };
}

async function status(env) {
  if (!isConfigured(env)) {
    return {
      configured: false,
      status: 'not_configured',
      label: 'Database',
      message: 'Add DATABASE_URL to connect the candidate and interview database.'
    };
  }
  try {
    await query('SELECT 1 AS ok', [], env);
    return {
      configured: true,
      status: 'connected',
      label: 'Database',
      message: 'Connected to PostgreSQL.'
    };
  } catch (err) {
    return {
      configured: true,
      status: 'error',
      label: 'Database',
      message: 'Connection failed. Check DATABASE_URL and that db/schema.sql has been applied.'
    };
  }
}

module.exports = {
  isConfigured,
  getPool,
  query,
  withTransaction,
  status,
  dbErrorStatus,
  publicDbError
};
