import { ShieldAlert } from "lucide-react";

export function DisclaimerBanner() {
  return (
    <div className="flex flex-col gap-2 text-xs leading-relaxed text-muted-foreground sm:flex-row sm:items-center sm:justify-between">
      <div className="flex items-start gap-2.5 sm:items-center">
        <ShieldAlert className="mt-0.5 size-3.5 shrink-0 text-faint sm:mt-0" aria-hidden="true" />
        <p>
          <span className="font-semibold text-foreground">PropEdge AI</span> — Market-first sports research &amp; tracking.
          Does not guarantee outcomes or accept wagers. Not financial advice.
        </p>
      </div>
      <p className="shrink-0 font-mono text-[11px] text-faint">
        21+ (18+ where applicable) · 1-800-GAMBLER
      </p>
    </div>
  );
}
