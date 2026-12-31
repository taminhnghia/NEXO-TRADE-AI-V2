import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const root = path.resolve(__dirname, '..');

function readSql(rel) {
  return fs.readFileSync(path.join(root, rel), 'utf-8');
}

function stripSqlComments(sql) {
  return sql
    .split(/\r?\n/)
    .map((line) => {
      const idx = line.indexOf('--');
      return idx >= 0 ? line.slice(0, idx) : line;
    })
    .join('\n');
}

const sql001 = readSql('neon/001_paper_journal.sql');
const sql002 = readSql('neon/002_v590_cloud_sync_auth_bot.sql');
const sql003 = readSql('neon/003_v592_autonomous_hardening.sql');
const storageSrc = fs.readFileSync(path.join(root, 'api/_lib/storage.js'), 'utf-8');

for (const [name, raw] of [
  ['001_paper_journal.sql', sql001],
  ['002_v590_cloud_sync_auth_bot.sql', sql002],
  ['003_v592_autonomous_hardening.sql', sql003],
]) {
  const body = stripSqlComments(raw);
  assert.match(body, /\bBEGIN\s*;/i, `${name} must start a transaction`);
  assert.match(body, /\bCOMMIT\s*;/i, `${name} must commit its transaction`);
  assert.equal(/\bDROP\s+TABLE\b/i.test(body), false, `${name} must never DROP TABLE`);
  assert.equal(/\bDROP\s+COLUMN\b/i.test(body), false, `${name} must never DROP COLUMN`);
  assert.equal(/\bDROP\s+SCHEMA\b/i.test(body), false, `${name} must never DROP SCHEMA`);
  assert.equal(/\bTRUNCATE\b/i.test(body), false, `${name} must never TRUNCATE`);
  assert.equal(/\bDELETE\s+FROM\b/i.test(body), false, `${name} must never DELETE rows`);
  assert.equal(/postgres(ql)?:\/\//i.test(body), false, `${name} must not contain connection strings`);
  assert.equal(/\b(api[_-]?key|secret|bearer)\b/i.test(body), false, `${name} must not embed secrets`);
}

// Migration 003 must be strictly additive and idempotent
{
  const body003 = stripSqlComments(sql003);
  assert.match(body003, /CREATE\s+SCHEMA\s+IF\s+NOT\s+EXISTS\s+nexo/i);
  assert.match(body003, /ALTER\s+TABLE\s+nexo\.bot_lock/i);

  const requiredNewCols = [
    'exec_id',
    'exec_lease_until',
    'fencing_token',
    'last_client_heartbeat_at',
    'last_server_heartbeat_at',
    'processed_exec_ids',
  ];
  for (const col of requiredNewCols) {
    assert.match(
      body003,
      new RegExp(`ADD\\s+COLUMN\\s+IF\\s+NOT\\s+EXISTS\\s+${col}\\b`, 'i'),
      `003 must add ${col} idempotently`
    );
    assert.match(storageSrc, new RegExp(`\\b${col}\\b`), `storage.js must reference ${col}`);
  }

  // Safe backfill only targets the single lock row without deleting or overwriting trades/balances
  assert.match(body003, /UPDATE\s+nexo\.bot_lock/i);
  assert.match(body003, /WHERE\s+lock_id\s*=\s*'nexo-primary-bot'/i);
  assert.equal(/UPDATE\s+nexo\.paper_workspace/i.test(body003), false, '003 must never modify paper_workspace');
  assert.equal(/UPDATE\s+nexo\.paper_events/i.test(body003), false, '003 must never modify paper_events');
  assert.equal(/UPDATE\s+nexo\.auth_sessions/i.test(body003), false, '003 must never modify auth_sessions');

  // Constraint creation must be guarded via pg_constraint IF NOT EXISTS
  assert.match(body003, /IF\s+NOT\s+EXISTS\s*\(\s*SELECT\s+1\s+FROM\s+pg_constraint/i);
  assert.match(body003, /chk_nexo_bot_lock_processed_exec_ids/i);
}

// Verify RLS remains enabled & forced from 002 across core tables
{
  const body002 = stripSqlComments(sql002);
  for (const table of ['paper_workspace', 'bot_lock', 'bot_runtime_log']) {
    assert.match(body002, new RegExp(`ALTER\\s+TABLE\\s+nexo\\.${table}\\s+ENABLE\\s+ROW\\s+LEVEL\\s+SECURITY`, 'i'));
    assert.match(body002, new RegExp(`ALTER\\s+TABLE\\s+nexo\\.${table}\\s+FORCE\\s+ROW\\s+LEVEL\\s+SECURITY`, 'i'));
  }
}

// Confirm whether live DATABASE_URL is configured (report honestly without mutating remote DB)
const hasDbEnv = Boolean((process.env.DATABASE_URL || '').trim());
console.log(
  `V5.9.2 Neon migration 001->002->003 static & non-destructive validation PASS (live_db=${hasDbEnv ? 'configured_skipped_write' : 'not_configured_in_container'})`
);
