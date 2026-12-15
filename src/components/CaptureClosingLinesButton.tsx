"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { Clock } from "lucide-react";
import { Button } from "@/components/ui/button";
import { captureClosingLinesAction } from "@/server/actions/lines";

/**
 * Capture closing lines for today's pending picks. Team lines are cheap (bulk
 * h2h); "+ props" also re-fetches player props, which costs Odds API credits.
 */
export function CaptureClosingLinesButton({ defaultIncludeProps = false }: { defaultIncludeProps?: boolean }) {
  const router = useRouter();
  const [confirmMode, setConfirmMode] = React.useState<"team" | "props" | null>(null);
  const [pending, startTransition] = React.useTransition();
  const [msg, setMsg] = React.useState<string | null>(null);

  function run(includeProps: boolean) {
    setMsg(null);
    setConfirmMode(null);
    startTransition(async () => {
      try {
        const res = await captureClosingLinesAction(includeProps);
        setMsg(res.message);
        router.refresh();
      } catch (e) {
        setMsg(e instanceof Error ? e.message : "Capture failed.");
      }
    });
  }

  return (
    <div className="flex flex-col items-end gap-1">
      {confirmMode ? (
        <div className="flex items-center gap-1.5">
          <Button size="sm" variant="default" onClick={() => run(confirmMode === "props")} disabled={pending}>
            <Clock className="mr-1.5 h-3.5 w-3.5" />
            {pending ? "Capturing…" : confirmMode === "props" ? "Confirm prop close (uses cr)" : "Confirm team close"}
          </Button>
          <Button size="sm" variant="ghost" onClick={() => setConfirmMode(null)} disabled={pending}>
            Cancel
          </Button>
        </div>
      ) : (
        <div className="flex gap-1.5">
          <Button
            size="sm"
            variant="secondary"
            onClick={() => setConfirmMode(defaultIncludeProps ? "props" : "team")}
            disabled={pending}
          >
            <Clock className="mr-1.5 h-3.5 w-3.5" />
            {pending
              ? "Capturing…"
              : defaultIncludeProps
                ? "Capture prop closing lines"
                : "Capture team lines"}
          </Button>
          {!defaultIncludeProps && (
            <Button
              size="sm"
              variant="ghost"
              onClick={() => setConfirmMode("props")}
              disabled={pending}
              title="Also re-fetches uncaptured player props (uses Odds API credits)"
            >
              + props
            </Button>
          )}
        </div>
      )}
      {msg && <p className="max-w-xs text-right text-xs text-muted-foreground">{msg}</p>}
    </div>
  );
}
