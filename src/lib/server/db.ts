/**
 * Server-only database access.
 *
 * One `pg` Pool per server process, connected with the database owner/service
 * credentials. Nothing in this file may ever be imported from a client component:
 * `import "server-only"` makes a mistake a build error instead of a leaked secret.
 *
 * Portability: this uses plain SQL through `pg`, so moving to any other Postgres
 * host (Neon, Railway, RDS, self-hosted) is an environment-variable change.
 */
import "server-only";
import { Pool, type PoolClient, type QueryResultRow, types } from "pg";

// Return timestamptz as ISO strings, not local Dates: the API always speaks ISO/UTC.
types.setTypeParser(1184, (value: string) => value);
types.setTypeParser(1114, (value: string) => value);

let pool: Pool | null = null;

export function getPool(): Pool {
  if (pool) return pool;

  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) {
    throw new Error(
      "DATABASE_URL is not configured. Copy .env.example to .env.local and fill it in.",
    );
  }

  const isLocal = /(127\.0\.0\.1|localhost|\[::1\])/.test(connectionString);
  // Serverless (Vercel) spawns many short-lived instances; a long-lived 8-connection pool
  // per instance exhausts the Supabase pooler. Detect it and keep the pool tiny.
  const serverless = Boolean(process.env.VERCEL || process.env.AWS_LAMBDA_FUNCTION_NAME);
  const defaultMax = serverless ? 3 : 8;

  pool = new Pool({
    connectionString,
    ssl: isLocal || /sslmode=disable/.test(connectionString) ? undefined : { rejectUnauthorized: false },
    max: Number(process.env.DATABASE_POOL_MAX ?? defaultMax),
    idleTimeoutMillis: serverless ? 5_000 : 20_000,
    connectionTimeoutMillis: 8_000,
    // In serverless, let idle clients close so a warm instance does not pin connections.
    allowExitOnIdle: serverless,
  });

  pool.on("error", (error) => {
    console.error("[db] idle client error:", error.message);
  });

  return pool;
}

export async function query<T extends QueryResultRow = QueryResultRow>(
  text: string,
  params: unknown[] = [],
): Promise<T[]> {
  const result = await getPool().query<T>(text, params as never[]);
  return result.rows;
}

export async function one<T extends QueryResultRow = QueryResultRow>(
  text: string,
  params: unknown[] = [],
): Promise<T | null> {
  const rows = await query<T>(text, params);
  return rows[0] ?? null;
}

/**
 * Runs `fn` inside a single transaction. Rolls back on any thrown error.
 * All game state transitions go through here: that is what makes the row lock,
 * the state change and its event row atomic.
 */
export async function withTransaction<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await getPool().connect();
  try {
    await client.query("begin");
    const result = await fn(client);
    await client.query("commit");
    return result;
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

/** Calls a SQL function that returns a single jsonb value. */
export async function callFunction<T = Record<string, unknown>>(
  fn: string,
  args: unknown[] = [],
  client?: PoolClient,
): Promise<T> {
  const placeholders = args.map((_, i) => `$${i + 1}`).join(", ");
  const runner = client ?? getPool();
  const result = await runner.query<{ result: T }>(
    `select ${fn}(${placeholders}) as result`,
    args as never[],
  );
  return result.rows[0]!.result;
}

/** Escapes a LIKE/ILIKE pattern so user text cannot inject wildcards. */
export function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (match) => `\\${match}`);
}
