import { getSandboxImages } from "@/server/foreman";

export const dynamic = "force-dynamic";

/**
 * The last build log of a Target Repo's sandbox image (`?repo=owner/name`),
 * or of the base image (no `repo`), as plain text, served like evidence files:
 * a Dockerfile's build prints what it likes, so the response is sandboxed by
 * its CSP and never sniffed into another type. Behind the owner's login like
 * every `/api/*` route.
 */
export async function GET(request: Request): Promise<Response> {
  const repo = new URL(request.url).searchParams.get("repo")?.trim() || undefined;
  let log: string | undefined;
  try {
    log = await getSandboxImages().buildLog(repo);
  } catch (error) {
    console.error("Couldn't read a sandbox image build log", error);
    return text("Couldn't read the build log.", 500);
  }
  if (log === undefined) return text(repo === undefined ? "No build log of the base image is kept yet." : `No build log of ${repo}'s image is kept yet.`, 404);
  return text(log, 200);
}

function text(body: string, status: number): Response {
  return new Response(body, {
    status,
    headers: {
      "Content-Type": "text/plain; charset=utf-8",
      "Content-Security-Policy": "sandbox; default-src 'none'",
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": "no-store",
    },
  });
}
