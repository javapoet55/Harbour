import { createHash } from 'node:crypto';
import { Prisma } from '@/generated/prisma';

/** `table` and `columns` are written into the SQL, so they must be fixed names, never user input. */
type Part = { table: string; columns: string[]; where: Prisma.Sql };

/**
 * One value that changes whenever any of the listed columns, or the set of rows, changes. The database
 * reads and hashes the rows itself and returns a few bytes, instead of sending every task and event here.
 *
 * It is worked out from the rows rather than kept as a counter: a counter would have to be raised by every
 * writer, would also rise when a calendar sync saves the same values again (which would reject a plan the
 * person has just approved), and would make unrelated changes to one account wait for each other.
 */
export async function userDigest(db: Pick<Prisma.TransactionClient, '$queryRaw'>, parts: Part[]): Promise<string> {
  const sqlite = process.env.HARBOR_DATABASE_URL?.startsWith('file:');
  const digests = parts.map(({ table, columns, where }) => {
    const names = Prisma.raw(columns.map((column) => `"${column}"`).join(', ')), from = Prisma.raw(`"${table}"`);
    return sqlite
      ? Prisma.sql`COALESCE((SELECT group_concat("v", '') FROM (SELECT json_array(${names}) AS "v" FROM ${from} WHERE ${where} ORDER BY "id")), '')`
      // Each row becomes a 64-bit number and the numbers are added up: no sorting and no text to build.
      : Prisma.sql`(SELECT count(*) || ':' || COALESCE(sum(hash_record_extended(ROW(${names}), 0)), 0) FROM ${from} WHERE ${where})`;
  });
  const [row] = await db.$queryRaw<Array<{ digest: string }>>(Prisma.sql`SELECT ${Prisma.join(digests, " || '|' || ")} AS "digest"`);
  return createHash('sha256').update(row.digest).digest('hex');
}
