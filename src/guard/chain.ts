/**
 * Every finalized-state read Guard makes goes through here. Both facts come from ONE finalized block hash.
 */
import {
  AccountAddress,
  BlockHash,
  TransactionHash,
} from "@concordium/web-sdk";
import {
  ConcordiumGRPCNodeClient,
  credentials,
} from "@concordium/web-sdk/nodejs";
import type { OnChainOutcome } from "../shared/verify";

export type FinalizedFacts = {
  /** The finalized block both facts were read at. Kept for logs and the ledger. */
  blockHash: BlockHash.Type;
  /** The account's next nonce at that block. */
  finalNext: bigint;
  /** That block's timestamp, unix seconds. */
  finalizedTime: bigint;
};

/** Only the calls the reader makes, so a test can pass a three-method stub. */
export type NodeClient = Pick<
  ConcordiumGRPCNodeClient,
  | "getConsensusStatus"
  | "getBlockInfo"
  | "getAccountInfo"
  | "getBlockItemStatus"
>;

/** The real client. TLS is required by the testnet node. */
export function createNodeClient(
  host: string,
  port: number,
): ConcordiumGRPCNodeClient {
  return new ConcordiumGRPCNodeClient(host, port, credentials.createSsl());
}

export function createChainReader(client: NodeClient) {
  return {
    async readFinalizedFacts(
      account: AccountAddress.Type,
    ): Promise<FinalizedFacts> {
      // ONE hash, fetched once. Everything below is read AT this block.
      const { lastFinalizedBlock } = await client.getConsensusStatus();

      // Parallel is safe: both calls are pinned to the same hash, so
      // finalization moving on while they run cannot change their answers.
      const [block, info] = await Promise.all([
        client.getBlockInfo(lastFinalizedBlock),
        client.getAccountInfo(account, lastFinalizedBlock),
      ]);

      return {
        blockHash: lastFinalizedBlock,
        finalNext: info.accountNonce.value,
        finalizedTime: BigInt(Math.floor(block.blockSlotTime.getTime() / 1000)),
      };
    },

    /** Look up a reported hash. An infrastructure error THROWS.
     *  Unknown-hash behaviour is still unverified: see the task. */
    async readOutcome(hash: string): Promise<OnChainOutcome> {
      const status = await client.getBlockItemStatus(
        TransactionHash.fromHexString(hash),
      );
      return normalizeStatus(status);
    },
  };
}

/**
 * Pure: turns a getBlockItemStatus result into the simple shape verifyLanded
 * reads. Field names copied from the real testnet output.
 * `any` is confined to this one function, where we leave the SDK's types.
 */
export function normalizeStatus(status: any): OnChainOutcome {
  // received / committed: not final yet, so decide nothing.
  if (status?.status !== "finalized") return { kind: "not-finalized" };

  const s = status.outcome?.summary;
  if (s?.type !== "accountTransaction") {
    return { kind: "unrecognized", reason: "not an account transaction" };
  }

  const sender: string = s.sender.address;
  const sponsor: string | undefined = s.sponsor?.sponsor?.address;

  switch (s.transactionType) {
    case "failed":
      return {
        kind: "rejected",
        sender,
        sponsor,
        rejectTag: String(s.rejectReason?.tag),
      };

    case "tokenUpdate": {
      const transfers = (s.events ?? []).filter(
        (e: any) => e.tag === "TokenTransfer",
      );
      // Guard only ever signs ONE transfer. Anything else is not our payment.
      if (transfers.length !== 1) {
        return {
          kind: "unrecognized",
          reason: `expected 1 token transfer, got ${transfers.length}`,
        };
      }
      const t = transfers[0];
      return {
        kind: "transferred",
        sender,
        sponsor,
        recipient: t.to.address.address,
        amount: t.amount.value,
        asset: t.tokenId.value,
      };
    }

    case "transfer":
      return {
        kind: "transferred",
        sender,
        sponsor,
        recipient: s.transfer.to.address,
        amount: s.transfer.amount.microCcdAmount,
        asset: "CCD",
      };

    default:
      return {
        kind: "unrecognized",
        reason: `transaction type ${s.transactionType}`,
      };
  }
}
