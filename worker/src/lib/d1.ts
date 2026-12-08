/**
 * Thin async helpers over the D1 binding (the Worker's database adapter).
 * Mirrors the query shapes of the Bun stores; ids/timestamps come from the shared pure module.
 */
export async function first<T>(db: D1Database, sql: string, ...params: unknown[]): Promise<T | null> {
  return await db.prepare(sql).bind(...params).first<T>();
}

export async function all<T>(db: D1Database, sql: string, ...params: unknown[]): Promise<T[]> {
  const res = await db.prepare(sql).bind(...params).all<T>();
  return res.results;
}

export async function run(db: D1Database, sql: string, ...params: unknown[]): Promise<D1Result> {
  return await db.prepare(sql).bind(...params).run();
}

/** One round-trip for several statements (D1 batch is a single internal subrequest). */
export async function batch(db: D1Database, statements: D1PreparedStatement[]): Promise<D1Result[]> {
  return await db.batch(statements);
}

export { newId, nowIso } from "../../../src/server/ids.ts";
