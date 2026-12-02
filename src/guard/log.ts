/** Guard's terminal output: one block per decision, readable in a demo video. */
import type { DecisionRecord } from "./pay";

const paint = (code: number) => (s: string) => `\x1b[${code}m${s}\x1b[0m`;
const green = paint(32),
  red = paint(31),
  yellow = paint(33),
  dim = paint(2),
  bold = paint(1);
const short = (s: string) => `${s.slice(0, 8)}…`;

export function logDecision(d: DecisionRecord): void {
  console.log(
    `\n${bold("[guard] /pay")} ${d.amount} ${d.asset} → ${short(d.payTo)}  ${dim(d.at)}`,
  );
  for (const t of d.trace) {
    console.log(
      `   ${t.ok ? green("✓") : red("✗")} ${t.step.padEnd(9)} ${t.ok ? t.detail : red(t.detail)}`,
    );
  }
  console.log(
    d.ok
      ? green(bold(`   → SIGNED payment #${d.paymentId}`))
      : red(bold(`   → REFUSED: ${d.reason}`)),
  );
}

export function logMandate(ok: boolean, text: string): void {
  console.log(
    `\n${bold("[guard] /mandate")} ${ok ? green(text) : yellow(text)}`,
  );
}

export function logSettle(
  source: "receipt" | "reconciler",
  detail: string,
): void {
  const alarm = detail.startsWith("ALARM");
  console.log(
    `${bold(`[guard] ${source}`)} ${alarm ? red(detail) : green(detail)}`,
  );
}
