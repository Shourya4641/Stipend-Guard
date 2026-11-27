/**
 * The agent's key. Guard is the ONLY process that loads it.
 */
import fs from "fs";
import { buildAccountSigner, parseWallet } from "@concordium/web-sdk";
import { signPayment, type buildPayment } from "./payment";

export function loadGuardSigner(path: string) {
  const wallet = parseWallet(fs.readFileSync(path, "utf8"));
  const signer = buildAccountSigner(wallet);
  return {
    address: wallet.value.address as string,
    sign: (signable: ReturnType<typeof buildPayment>) =>
      signPayment(signable, signer),
  };
}
