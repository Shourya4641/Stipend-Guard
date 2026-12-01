/**
 * The owner's mandates. The owner signs each mandate, and Guard verifies the signature and version on load.
 */
import fs from "fs";
import { z } from "zod";
import type { Mandate } from "./policy";

// JSON can't hold bigint, so amounts and times are strings there, coerced here.
const mandateSchema = z.object({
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
});

export function loadMandates(path: string): Mandate[] {
  return z
    .array(mandateSchema)
    .parse(JSON.parse(fs.readFileSync(path, "utf8")));
}

export function createMandateStore(mandates: Mandate[]) {
  return {
    async forAgent(
      network: string,
      agent: string,
    ): Promise<Mandate | undefined> {
      return mandates
        .filter((m) => m.network === network && m.agent === agent)
        .sort((a, b) => b.version - a.version)[0];
    },
  };
}
