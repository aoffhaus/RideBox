// A D1Database for tests, on Node's built-in SQLite (in memory), with the
// RideBox migrations applied. Covers the parts of the D1 API the Worker uses:
// prepare().bind().first() / all() / run().

const MIGRATIONS = ['0001_init.sql', '0002_blob_chunks.sql', '0003_strava_auth.sql', '0004_chain_tracker.sql', '0005_mcp.sql', '0006_multi_user.sql', '0007_auth.sql', '0008_garmin.sql'];

type Row = Record<string, unknown>;

export async function fakeD1(): Promise<D1Database> {
  // Node built-ins via process.getBuiltinModule: keeps Vite from rewriting the
  // import and the Worker's type check (no Node types) out of it
  const node = (globalThis as unknown as { process: { getBuiltinModule: (id: string) => any } }).process;
  const sqlite = node.getBuiltinModule('node:sqlite') as { DatabaseSync: new (p: string) => any };
  const fs = node.getBuiltinModule('node:fs') as { readFileSync: (p: URL, enc: string) => string };
  const db = new sqlite.DatabaseSync(':memory:');
  for (const m of MIGRATIONS) db.exec(fs.readFileSync(new URL(`../migrations/${m}`, import.meta.url), 'utf8'));
  const plain = (r: Row | undefined) => (r ? { ...r } : null);
  // D1 binds booleans as 0/1 and refuses other objects; node:sqlite refuses booleans
  const arg = (v: unknown) => (typeof v === 'boolean' ? (v ? 1 : 0) : v === undefined ? null : v);
  const exec = (sql: string, args: unknown[]) => {
    const st = db.prepare(sql);
    const a = args.map(arg);
    if (st.columns().length) return { results: st.all(...a).map((r: Row) => ({ ...r })), meta: { changes: 0 } };
    const r = st.run(...a);
    return { results: [], meta: { changes: Number(r.changes), last_row_id: Number(r.lastInsertRowid) } };
  };
  const stmt = (sql: string, args: unknown[] = []): any => ({
    bind: (...a: unknown[]) => stmt(sql, a),
    first: async <T>() => plain(db.prepare(sql).get(...args.map(arg))) as T | null,
    all: async <T>() => exec(sql, args) as { results: T[] },
    run: async () => ({ success: true, ...exec(sql, args) }),
  });
  return {
    prepare: (sql: string) => stmt(sql),
    // like D1: each statement's rows (empty for writes)
    batch: async (stmts: { all: () => Promise<unknown> }[]) => Promise.all(stmts.map((s) => s.all())),
    exec: async (sql: string) => db.exec(sql),
  } as unknown as D1Database;
}
