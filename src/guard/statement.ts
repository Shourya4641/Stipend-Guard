/**
 * The owner's statement: everything Guard knows about this agent's spending, as plain JSON.
 */
import { windowStart } from "./policy";
import type { Ledger } from "./db/ledger";
import type { MandateService } from "./mandates";
import type { DecisionRecord } from "./pay";

export function createStatement(deps: {
  ledger: Ledger;
  mandates: Pick<MandateService, "forAgent">;
  agent: string;
  network: string;
  nowSeconds: () => bigint;
  explorer: string; // e.g. https://ccdexplorer.io/testnet
  decisions: () => DecisionRecord[];
}) {
  return async function statement() {
    const active = await deps.mandates.forAgent(deps.network, deps.agent);
    const rows = await deps.ledger.recent(deps.network, deps.agent, 50);

    const windows = active
      ? await Promise.all(
          active.mandate.assets.map(async (a) => ({
            asset: a.asset,
            cap: a.windowCap.toString(),
            spent: (
              await deps.ledger.spentSince(
                deps.network,
                deps.agent,
                a.asset,
                windowStart(active.mandate, deps.nowSeconds()),
              )
            ).toString(),
          })),
        )
      : [];

    return {
      agent: deps.agent,
      network: deps.network,
      decisions: deps.decisions(),
      mandate: active
        ? {
            version: active.mandate.version,
            owner: active.mandate.owner,
            validUntil: active.mandate.validUntil.toString(),
            windowSeconds: active.mandate.windowSeconds.toString(),
            payees: active.mandate.payees,
            sha256: active.sha256,
            assets: active.mandate.assets.map((a) => ({
              asset: a.asset,
              maxPerPayment: a.maxPerPayment.toString(),
              windowCap: a.windowCap.toString(),
            })),
          }
        : null,
      windows,
      payments: rows.map((r) => ({
        id: r.id.toString(),
        createdAt: r.createdAt.toISOString(),
        state: r.state,
        amount: r.amount.toString(),
        asset: r.asset,
        recipient: r.recipient,
        nonce: r.nonce.toString(),
        txHash: r.txHash,
        explorerUrl: r.txHash
          ? `${deps.explorer}/transaction/${r.txHash}`
          : null,
        invalidReceipt: r.invalidReceipt,
        rejectTag: r.rejectTag,
        mandateSha256: r.mandateSha256,
      })),
    };
  };
}
