import { getEvidenceStore } from "@/server/foreman";

export const dynamic = "force-dynamic";

/**
 * Serves one evidence file a Verifier Run kept, for the merge Gate and the
 * Order's Holdout results. The files come from an agent, so the response
 * can't run anything on the factory's origin: it is sandboxed by its CSP and
 * never sniffed into another type.
 */
export async function GET(_request: Request, { params }: RouteContext<"/api/evidence/[runId]/[...path]">): Promise<Response> {
  const { runId, path } = await params;
  const file = await getEvidenceStore().read(runId, path.join("/"));
  if (file === undefined) return new Response("No such evidence file.", { status: 404 });
  return new Response(new Blob([file.content as Uint8Array<ArrayBuffer>]), {
    headers: {
      "Content-Type": file.contentType,
      "Content-Security-Policy": "sandbox; default-src 'none'; img-src 'self' data:; media-src 'self'; style-src 'unsafe-inline'",
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": "private, max-age=300",
    },
  });
}
