// The test gate: the suite runs on a temporary copy of the branch, in a child process with a clean
// environment - without the bot token and without the real database password. If there is no database
// dedicated to the gate (RF_GATE_DATABASE_URL) the gate closes and reports that it is not set up,
// instead of trying against production.
import { execFile, spawn } from 'node:child_process';
import { mkdtemp, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { config } from './config.js';
import { logger } from './logger.js';

const run = promisify(execFile);
const GATE_TIMEOUT_MS = 6 * 60 * 1000;

// The gate database: if RF_GATE_DATABASE_URL is set it is used, otherwise a temporary local PGlite
// (WebAssembly) comes up on a random port - fully isolated from production and it deletes itself
// after every run.
export function gateConfigured() {
  return true;
}

async function startTempDb() {
  const { PGlite } = await import('@electric-sql/pglite');
  const { PGLiteSocketServer } = await import('@electric-sql/pglite-socket');
  const dir = await mkdtemp(join(tmpdir(), 'rafiq-gate-db-'));
  const db = await PGlite.create({ dataDir: dir });
  const port = 20000 + Math.floor(Math.random() * 20000);
  const server = new PGLiteSocketServer({ db, port, host: '127.0.0.1', maxConnections: 5 });
  await server.start();
  return {
    url: `postgresql://postgres@127.0.0.1:${port}/postgres`,
    stop: async () => {
      await server.stop().catch(() => {});
      await db.close().catch(() => {});
      await rm(dir, { recursive: true, force: true }).catch(() => {});
    },
  };
}

function repoUrl() {
  return `https://x-access-token:${config.github.token}@github.com/${config.github.repo}.git`;
}

// A clean environment: no secrets, and no connection to the real database.
function cleanEnv(databaseUrl) {
  return {
    PATH: process.env.PATH || '/usr/local/bin:/usr/bin:/bin',
    HOME: process.env.HOME || '/tmp',
    NODE_ENV: 'test',
    DATABASE_URL: databaseUrl,
    CI: '1',
  };
}

export function parseResult(output) {
  const text = String(output || '');
  const match = /All tests passed \((\d+)\)/.exec(text);
  if (match) return { ok: true, count: Number(match[1]) };
  return { ok: false, count: 0 };
}

export async function runGate({ branch }) {
  let tempDb = null;
  let databaseUrl = config.selfEdit.gateDatabaseUrl;
  if (!databaseUrl) {
    tempDb = await startTempDb().catch((err) => {
      logger.error('gate temp db failed', err, { source: 'selfedit.gate' });
      return null;
    });
    if (!tempDb) return { ok: false, error: 'Could not start a temporary database for the tests, so there is no merge.' };
    databaseUrl = tempDb.url;
  }
  const dir = await mkdtemp(join(tmpdir(), 'rafiq-gate-'));
  const started = Date.now();
  try {
    await run('git', ['clone', '--depth', '1', '--branch', branch, repoUrl(), dir], {
      timeout: 120_000,
      env: { PATH: process.env.PATH || '/usr/bin:/bin' },
    });
    // The same dependencies: package.json must not be touched, so the service's node_modules is used.
    await symlink(join(process.cwd(), 'node_modules'), join(dir, 'node_modules'), 'dir').catch(() => {});

    const result = await new Promise((resolve) => {
      const child = spawn('node', ['test/smoke.mjs'], {
        cwd: dir,
        env: cleanEnv(databaseUrl),
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      let out = '';
      const timer = setTimeout(() => {
        child.kill('SIGKILL');
        out += '\n[timeout]';
      }, GATE_TIMEOUT_MS);
      child.stdout.on('data', (chunk) => { out += chunk.toString(); });
      child.stderr.on('data', (chunk) => { out += chunk.toString(); });
      child.on('close', (code) => {
        clearTimeout(timer);
        resolve({ code, output: out });
      });
    });

    const parsed = parseResult(result.output);
    const tail = result.output.slice(-1500);
    logger.info('self edit gate finished', {
      source: 'selfedit.gate',
      branch,
      ok: parsed.ok,
      count: parsed.count,
      ms: Date.now() - started,
    });
    return {
      ok: parsed.ok && result.code === 0,
      count: parsed.count,
      exitCode: result.code,
      ms: Date.now() - started,
      tail,
    };
  } catch (err) {
    logger.error('self edit gate failed to run', err, { source: 'selfedit.gate', branch });
    return { ok: false, error: String(err.message || err).slice(0, 300) };
  } finally {
    await rm(dir, { recursive: true, force: true });
    if (tempDb) await tempDb.stop();
  }
}
