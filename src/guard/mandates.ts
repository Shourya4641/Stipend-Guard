/**
 * Accepting an owner-signed mandate. ORDER MATTERS:
 *   1 envelope shape → 2 SIGNATURE (on the exact text, before parsing anything)
 *   → 3 parse → 4 domain (type, guardId, agent, network, owner = signer)
 *   → 5 not expired → 6 version newer (the database decides).
 */
import { createHash } from "crypto";
import { z } from "zod";
import type { Mandate } from "./policy";
import type { MandateStore } from "./db/mandate-store";

const envelopeSchema = z.object({
  scheme: z.literal("concordium-account-message/v1"),
  signer: z.string().min(1),
  mandate: z.string().min(1), // the EXACT signed text, never rebuilt
  signature: z.record(z.string(), z.record(z.string(), z.string())),
});

export type Envelope = z.infer<typeof envelopeSchema>;

const signedTextSchema = z
  .object({
    type: z.literal("stipend-guard/mandate"),
    schemaVersion: z.literal(1),
    guardId: z.string().min(1),
    version: z.number().int().positive(),
    owner: z.string().min(1),
    agent: z.string().min(1),
    network: z.string().min(1),
    validUntil: z.coerce.bigint(),
    windowSeconds: z.coerce.bigint(),
    payees: z.enum(["registered-only", "any"]),
    assets: z
      .array(
        z.object({
          asset: z.string().min(1),
          maxPerPayment: z.coerce.bigint(),
          windowCap: z.coerce.bigint(),
        }),
      )
      .min(1),
  })
  .strict(); // an unknown field is refused, not silently ignored

export type MandateRejection =
  | "malformed_envelope"
  | "bad_signature"
  | "malformed_mandate"
  | "signer_not_owner"
  | "wrong_agent"
  | "wrong_network"
  | "wrong_guard"
  | "expired"
  | "stale_version";

export type AcceptResult =
  | { ok: true; mandate: Mandate; sha256: string; stored: "saved" | "same" }
  | { ok: false; reason: MandateRejection; detail?: string };

export type ActiveMandate = { mandate: Mandate; sha256: string };

export function createMandateService(deps: {
  /** Checks the owner's signature on the EXACT text against on-chain keys. May throw on garbage. */
  verifySignature(
    message: string,
    signature: Envelope["signature"],
    signer: string,
  ): Promise<boolean>;
  store: MandateStore;
  agent: string;
  network: string;
  guardId: string;
  nowSeconds: () => bigint;
}) {
  let active: ActiveMandate | undefined;
  const reject = (reason: MandateRejection, detail?: string): AcceptResult => ({
    ok: false,
    reason,
    ...(detail && { detail }),
  });

  return {
    async accept(input: unknown): Promise<AcceptResult> {
      // 1. Envelope shape.
      const env = envelopeSchema.safeParse(input);
      if (!env.success)
        return reject("malformed_envelope", env.error.issues[0]?.message);
      const { signer, mandate: text, signature } = env.data;

      // 2. Signature on the exact bytes, BEFORE trusting a single field inside.
      let valid = false;
      try {
        valid = await deps.verifySignature(text, signature, signer);
      } catch {
        valid = false; // garbage (e.g. a credential index that doesn't exist) is a rejection, not a crash
      }
      if (!valid) return reject("bad_signature");

      // 3. Parse.
      let parsedJson: unknown;
      try {
        parsedJson = JSON.parse(text);
      } catch {
        return reject("malformed_mandate", "not JSON");
      }
      const parsed = signedTextSchema.safeParse(parsedJson);
      if (!parsed.success)
        return reject("malformed_mandate", parsed.error.issues[0]?.message);
      const m = parsed.data;

      // 4. Domain: this letter is for THIS Guard, THIS agent, THIS network, from THIS signer.
      if (m.owner !== signer)
        return reject(
          "signer_not_owner",
          `signed by ${signer}, mandate names ${m.owner}`,
        );
      if (m.agent !== deps.agent) return reject("wrong_agent");
      if (m.network !== deps.network) return reject("wrong_network");
      if (m.guardId !== deps.guardId) return reject("wrong_guard");

      // 5. Not expired.
      if (deps.nowSeconds() > m.validUntil) return reject("expired");

      // 6. Version newer, or the identical text again (a restart). The database decides atomically.
      const sha256 = createHash("sha256").update(text, "utf8").digest("hex");
      const stored = await deps.store.saveIfNewer({
        owner: m.owner,
        agent: m.agent,
        network: m.network,
        version: m.version,
        mandateSha256: sha256,
        envelope: JSON.stringify(env.data),
      });
      if (stored === "stale")
        return reject("stale_version", `version ${m.version} is not newer`);

      const mandate: Mandate = {
        version: m.version,
        owner: m.owner,
        agent: m.agent,
        network: m.network,
        validUntil: m.validUntil,
        windowSeconds: m.windowSeconds,
        payees: m.payees,
        assets: m.assets,
      };
      active = { mandate, sha256 };
      return { ok: true, mandate, sha256, stored };
    },

    /** Undefined until an owner-signed mandate is accepted. */
    async forAgent(
      network: string,
      agent: string,
    ): Promise<ActiveMandate | undefined> {
      return active &&
        active.mandate.network === network &&
        active.mandate.agent === agent
        ? active
        : undefined;
    },

    /** A ready-to-sign text for the owner page: the current limits, version + 1. */
    template(owner: string): string {
      const m = active?.mandate;
      return JSON.stringify(
        {
          type: "stipend-guard/mandate",
          schemaVersion: 1,
          guardId: deps.guardId,
          version: (m?.version ?? 1) + 1,
          owner: m?.owner ?? owner,
          agent: deps.agent,
          network: deps.network,
          validUntil: String(m?.validUntil ?? deps.nowSeconds() + 14n * 86400n),
          windowSeconds: String(m?.windowSeconds ?? 3600n),
          payees: m?.payees ?? "registered-only",
          assets: (
            m?.assets ?? [
              { asset: "hh-WRNT", maxPerPayment: 2000n, windowCap: 5000n },
            ]
          ).map((a) => ({
            asset: a.asset,
            maxPerPayment: String(a.maxPerPayment),
            windowCap: String(a.windowCap),
          })),
        },
        null,
        2,
      );
    },
  };
}
export type MandateService = ReturnType<typeof createMandateService>;
