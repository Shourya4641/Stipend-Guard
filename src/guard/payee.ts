/**
 * A valid badge is NOT enough: a look-alike can copy a real badge. The
 * decisive check is: the badge's on-chain agentWallet === payTo.
 * Fails CLOSED on everything: no answer means no payment.
 */
import { AccountAddress } from "@concordium/web-sdk";

export type PayeeRefusal =
  | "payee_no_badge"
  | "payee_wrong_registry"
  | "payee_badge_invalid"
  | "payee_wallet_mismatch"
  | "payee_check_unavailable";

export type PayeeVerdict =
  | { ok: true; tokenId: number }
  | {
      ok: false;
      reason: PayeeRefusal;
      retryableLater: boolean;
      detail: string;
    };

export type PayeeChecker = {
  check(payTo: string, badge?: string): Promise<PayeeVerdict>;
};

/** Concordium aliases of one account share the first 29 bytes: compare those, not the strings. */
export function sameAccount(a: string, b: string): boolean {
  try {
    const x = AccountAddress.fromBase58(a).decodedAddress;
    const y = AccountAddress.fromBase58(b).decodedAddress;
    for (let i = 0; i < 29; i++) if (x[i] !== y[i]) return false;
    return true;
  } catch {
    return false; // not even a valid address: never "the same"
  }
}

export function createPayeeChecker(cfg: {
  mcpBase: string; // https://agent-registry-mcp.concordium.com
  network: "testnet" | "mainnet";
  timeoutMs?: number;
  fetch?: typeof fetch; // injected in tests
}): PayeeChecker {
  const f = cfg.fetch ?? fetch;
  const timeout = cfg.timeoutMs ?? 5000;
  const refuse = (
    reason: PayeeRefusal,
    detail: string,
    retryableLater = false,
  ): PayeeVerdict => ({
    ok: false,
    reason,
    retryableLater,
    detail,
  });

  async function call(url: string, init?: RequestInit) {
    const r = await f(url, { ...init, signal: AbortSignal.timeout(timeout) });
    const body: any = await r.json().catch(() => undefined);
    return { status: r.status, body };
  }
  const unavailable = (status: number) => status === 429 || status >= 500;

  return {
    async check(payTo, badge) {
      if (!badge)
        return refuse("payee_no_badge", "the 402 carries no extra.agentBadge");
      try {
        // ── 1. Is the badge a valid, active agent on OUR registry?
        const cb = await call(
          `${cfg.mcpBase}/v1/check-badge/${encodeURIComponent(badge)}?network=${cfg.network}`,
        );
        if (unavailable(cb.status))
          return refuse(
            "payee_check_unavailable",
            `check-badge HTTP ${cb.status}`,
            true,
          );
        if (cb.status !== 200)
          return refuse("payee_badge_invalid", `check-badge HTTP ${cb.status}`); // 404 unknown, 409 revoked
        const b = cb.body;
        if (b?.network !== cfg.network || b?.checks?.contracts_match !== true) {
          return refuse(
            "payee_wrong_registry",
            `badge is not on the ${cfg.network} registry`,
          );
        }
        if (b?.badge_valid !== true) {
          const why = (b?.issues ?? []).map((i: any) => i.message).join("; ");
          return refuse("payee_badge_invalid", why || "badge_valid is false");
        }
        const tokenId = Number(b.token_id);

        // ── 2. THE decisive check: does that agent's registered wallet equal payTo?
        const w = await call(`${cfg.mcpBase}/mcp`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            accept: "application/json, text/event-stream",
          },
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            method: "tools/call",
            params: {
              name: "get_agent_wallet",
              arguments: { network: cfg.network, token_id: tokenId },
            },
          }),
        });
        if (unavailable(w.status) || w.body?.error || w.body?.result?.isError) {
          return refuse(
            "payee_check_unavailable",
            `get_agent_wallet HTTP ${w.status}`,
            true,
          );
        }
        const text: string = w.body?.result?.content?.[0]?.text ?? "";
        let parsed: any = text;
        try {
          parsed = JSON.parse(text);
        } catch {
          /* a plain string address */
        }
        const wallet =
          typeof parsed === "string"
            ? parsed
            : (parsed?.agent_wallet ?? parsed?.wallet ?? parsed?.address);
        if (typeof wallet !== "string") {
          return refuse(
            "payee_check_unavailable",
            `unrecognised get_agent_wallet reply: ${text.slice(0, 120)}`,
            true,
          );
        }

        if (!sameAccount(wallet, payTo)) {
          return refuse(
            "payee_wallet_mismatch",
            `badge ${badge} belongs to ${wallet.slice(0, 8)}…, but payTo is ${payTo.slice(0, 8)}…`,
          );
        }
        return { ok: true, tokenId };
      } catch (err) {
        // Timeout, DNS, bad JSON… we could not PROVE it, so we do not pay.
        return refuse("payee_check_unavailable", (err as Error).message, true);
      }
    },
  };
}
