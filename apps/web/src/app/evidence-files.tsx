import type { EvidenceFile } from "@software-factory/foreman";
import { isImageEvidence } from "@software-factory/foreman/client";

/** Where the evidence route serves one of a Verifier Run's files. */
export function evidenceUrl(runId: string, path: string): string {
  return `/api/evidence/${encodeURIComponent(runId)}/${path.split("/").map(encodeURIComponent).join("/")}`;
}

/**
 * The evidence files a Verifier Run kept, each linked, with screenshots shown
 * small inline so the owner sees them without opening anything.
 */
export function EvidenceFiles({
  runId,
  files,
}: {
  runId: string | undefined;
  files: readonly EvidenceFile[] | undefined;
}) {
  if (runId === undefined || files === undefined || files.length === 0) return null;
  return (
    <ul className="evidence-files" aria-label="Evidence files">
      {files.map((file) => {
        const url = evidenceUrl(runId, file.path);
        return (
          <li key={file.path}>
            <a href={url} target="_blank" rel="noreferrer">
              {file.path}
            </a>
            {isImageEvidence(file) && (
              // eslint-disable-next-line @next/next/no-img-element -- evidence is served as is, not optimised
              <img src={url} alt={file.path} className="evidence-thumbnail" loading="lazy" />
            )}
          </li>
        );
      })}
    </ul>
  );
}
