import { CircleAlert } from "lucide-react";
import { TONE_CLASSES } from "@/lib/tones";
import { cn } from "@/lib/utils";
import type { SandboxNetworkView } from "@/server/sandbox-network";

/** Where agent sandboxes may connect: locked to the gateway's allowlist, or open (FACTORY_SANDBOX_EGRESS=open). */
export function SandboxNetwork({ view }: { view: SandboxNetworkView }) {
  if (view.mode === "locked") {
    return (
      <div className="flex flex-col gap-2 text-sm">
        <p className="m-0 font-medium">Sandbox network: locked</p>
        <p className="m-0 text-xs leading-relaxed text-muted-foreground">
          Agents reach the outside only through the factory&apos;s gateway, which adds the factory&apos;s tokens itself, and only these hosts:
        </p>
        <ul aria-label="Allowed hosts" className="m-0 flex list-none flex-wrap gap-1.5 p-0">
          {view.allow.map((host) => (
            <li key={host}>
              <code className="rounded-md border border-border-subtle px-1.5 py-0.5 font-mono text-xs">{host}</code>
            </li>
          ))}
        </ul>
        <p className="m-0 text-xs leading-relaxed text-muted-foreground">
          Change the list with <code className="font-mono">FACTORY_SANDBOX_EGRESS_ALLOW</code> in the env file.
        </p>
      </div>
    );
  }
  const warning =
    view.mode === "open"
      ? {
          title: "Sandbox network: open",
          text: (
            <>
              Agents in their sandboxes can reach any host, and hold the factory&apos;s Claude credential (API key or token). Remove{" "}
              <code className="font-mono">FACTORY_SANDBOX_EGRESS=open</code> from the env file to lock them to the gateway.
            </>
          ),
        }
      : { title: "Sandbox network: not valid", text: <>{view.problem}. Real agents won&apos;t start until it&apos;s fixed in the env file.</> };
  return (
    <div className="flex flex-col gap-2 text-sm">
      <p className={cn("m-0 flex items-center gap-2 font-medium", TONE_CLASSES.needsYou.text)}>
        <CircleAlert aria-hidden className="size-3.5 shrink-0" />
        {warning.title}
      </p>
      <p className="m-0 text-xs leading-relaxed text-muted-foreground">{warning.text}</p>
    </div>
  );
}
