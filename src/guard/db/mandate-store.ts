/** Where accepted mandates live. "Only if newer" is ONE statement, so two racing submissions can't both win. */
import { and, desc, eq, sql } from "drizzle-orm";
import { mandates } from "./schema";
import type { LedgerDb } from "./ledger";

export type SaveOutcome = "saved" | "same" | "stale";

export function createMandateStore(db: LedgerDb) {
  return {
    async saveIfNewer(row: {
      owner: string;
      agent: string;
      network: string;
      version: number;
      mandateSha256: string;
      envelope: string;
    }): Promise<SaveOutcome> {
      const won = await db
        .insert(mandates)
        .values(row)
        .onConflictDoUpdate({
          target: [mandates.owner, mandates.agent, mandates.network],
          set: {
            version: sql`excluded.version`,
            mandateSha256: sql`excluded.mandate_sha256`,
            envelope: sql`excluded.envelope`,
            acceptedAt: sql`now()`,
          },
          // THE replay guard: replace only with a strictly higher version.
          setWhere: sql`${mandates.version} < excluded.version`,
        })
        .returning({ version: mandates.version });
      if (won.length === 1) return "saved";

      // Not newer. Identical text at the same version is a restart, not a replay.
      const [cur] = await db
        .select()
        .from(mandates)
        .where(
          and(
            eq(mandates.owner, row.owner),
            eq(mandates.agent, row.agent),
            eq(mandates.network, row.network),
          ),
        );
      return cur &&
        cur.version === row.version &&
        cur.mandateSha256 === row.mandateSha256
        ? "same"
        : "stale";
    },

    /** The stored envelope for this agent (to re-verify at startup). */
    async latest(network: string, agent: string) {
      const [row] = await db
        .select()
        .from(mandates)
        .where(and(eq(mandates.network, network), eq(mandates.agent, agent)))
        .orderBy(desc(mandates.version))
        .limit(1);
      return row;
    },
  };
}
export type MandateStore = ReturnType<typeof createMandateStore>;
