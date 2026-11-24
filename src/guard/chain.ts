/**
 * Every finalized-state read Guard makes goes through here. Both facts come from ONE finalized block hash. 
 */
import { AccountAddress, BlockHash } from "@concordium/web-sdk";
import {
  ConcordiumGRPCNodeClient,
  credentials,
} from "@concordium/web-sdk/nodejs";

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
  "getConsensusStatus" | "getBlockInfo" | "getAccountInfo"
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
  };
}
