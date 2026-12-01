/**
 * Every finalized-state read Guard makes goes through here.
 *
 * Both facts in readFinalizedFacts come from ONE finalized block hash.
 * Reading them separately, each defaulting to "latest finalized", could mix
 * a stale nonce with a newer time and wrongly classify a landed payment as
 * expired.
 */
import {
  AccountAddress,
  BlockHash,
  TransactionHash,
  TransactionEventTag,
  TransactionKindString,
  TransactionSummaryType,
  TokenId,
  verifyMessageSignature,
} from "@concordium/web-sdk";
import {
  ConcordiumGRPCNodeClient,
  credentials,
} from "@concordium/web-sdk/nodejs";
import type { OnChainOutcome } from "../shared/verify";

export type FinalizedFacts = {
  /** The finalized block both facts were read at. Kept for logs and the ledger. */
  blockHash: BlockHash.Type;
  /** The account's next nonce at that block: the "display" in the ticket picture. */
  finalNext: bigint;
  /** That block's timestamp, unix seconds. Chain time, not our clock. */
  finalizedTime: bigint;
};

/** Only the calls Guard makes, so a test can pass a small stub. */
export type NodeClient = Pick<
  ConcordiumGRPCNodeClient,
  | "getConsensusStatus"
  | "getBlockInfo"
  | "getAccountInfo"
  | "getBlockItemStatus"
  | "getTokenInfo"
>;

/** The real client. TLS is required by the testnet node. */
export function createNodeClient(
  host: string,
  port: number,
): ConcordiumGRPCNodeClient {
  return new ConcordiumGRPCNodeClient(host, port, credentials.createSsl());
}

/**
 * Pure: turns a getBlockItemStatus result into the simple shape verifyLanded
 * reads. Field names copied from real testnet output (Step 0 / read-tx probe).
 * `any` is confined to this one function, where we leave the SDK's types.
 */
export function normalizeStatus(status: any): OnChainOutcome {
  // received / committed: not final yet, so decide nothing.
  if (status?.status !== "finalized") return { kind: "not-finalized" };

  const s = status.outcome?.summary;
  if (s?.type !== TransactionSummaryType.AccountTransaction) {
    return { kind: "unrecognized", reason: "not an account transaction" };
  }

  const sender: string = s.sender.address;
  const sponsor: string | undefined = s.sponsor?.sponsor?.address;

  switch (s.transactionType) {
    case TransactionKindString.Failed:
      return {
        kind: "rejected",
        sender,
        sponsor,
        rejectTag: String(s.rejectReason?.tag),
      };

    case TransactionKindString.TokenUpdate: {
      const transfers = (s.events ?? []).filter(
        (e: any) => e.tag === TransactionEventTag.TokenTransfer,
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

    case TransactionKindString.Transfer:
      // Bad shape first, return early. No silent fall-through into default.
      if (s.transfer?.tag !== TransactionEventTag.Transferred) {
        return {
          kind: "unrecognized",
          reason: `transfer tag ${s.transfer?.tag}`,
        };
      }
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

export function createChainReader(client: NodeClient) {
  return {
    async readFinalizedFacts(
      account: AccountAddress.Type,
    ): Promise<FinalizedFacts> {
      // ONE hash, fetched once. Everything below is read AT this block.
      const { lastFinalizedBlock } = await client.getConsensusStatus();

      // Parallel only for speed. Correctness comes from the shared hash.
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

    /**
     * Look up a reported hash (an untrusted hint from the agent).
     * Any error currently THROWS. Known gap: NOT_FOUND is an ANSWER (a bad
     * receipt), not an accident, and will be handled when verifyLanded is
     * reworked on top of the ledger.
     */
    async readOutcome(hash: string): Promise<OnChainOutcome> {
      const status = await client.getBlockItemStatus(
        TransactionHash.fromHexString(hash),
      );
      return normalizeStatus(status);
    },

    /** PLT decimals from the CHAIN, never from the 402. */
    async tokenDecimals(asset: string): Promise<number> {
      const info = await client.getTokenInfo(TokenId.fromString(asset));
      return info.state.decimals;
    },
  };
}

/**
 * Checks a Concordium account-message signature against the signer's keys at the
 * LAST FINALIZED block. (The digest includes the account address and 8 zero bytes,
 * so a signed message can never double as a transaction.)
 */
export function createSignatureVerifier(client: NodeClient) {
  return async (
    message: string,
    signature: Record<string, Record<string, string>>,
    signer: string,
  ) => {
    const { lastFinalizedBlock } = await client.getConsensusStatus();
    const info = await client.getAccountInfo(
      AccountAddress.fromBase58(signer),
      lastFinalizedBlock,
    );
    return verifyMessageSignature(message, signature as never, info);
  };
}
