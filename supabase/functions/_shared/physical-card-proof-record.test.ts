import {
  approvePhysicalCardProofRevision,
  createImmutablePhysicalCardProofRevision,
} from "./physical-card-proof-record.ts";

const input = {
  printJobId: "123e4567-e89b-42d3-a456-426614174000",
  revisionNumber: 1,
  specification: { widthMm: 148, heightMm: 207.2, bleedRequired: true, safeMarginMm: 5, dpi: 300 },
  content: { side: "inside" as const, message: "Thank you for choosing Rewario.", senderDisplayName: "Rewario" },
  artworkSha256: "a".repeat(64),
  renderedProofSha256: "b".repeat(64),
  privateArtifactReference: "print-proofs/job-123/revision-1/proof.pdf",
  generatedAt: "2026-12-24T18:00:00.000Z",
};
Deno.test("proof revision is deterministic, hash-bound and immutable", async () => {
  const first = await createImmutablePhysicalCardProofRevision(input);
  const second = await createImmutablePhysicalCardProofRevision(input);
  if (first.revisionSha256 !== second.revisionSha256) throw new Error("Equivalent snapshots produced different hashes.");
  if (!Object.isFrozen(first)) throw new Error("Proof revision must be immutable in memory.");
  if (first.geometry.bleedMm !== 3 || first.content.message !== input.content.message) throw new Error("Proof snapshot omitted geometry or content.");
});
Deno.test("approval binds the exact reviewed revision and reviewer", async () => {
  const revision = await createImmutablePhysicalCardProofRevision(input);
  const approval = approvePhysicalCardProofRevision(revision, {
    approvedBy: "123e4567-e89b-42d3-a456-426614174001",
    approvedAt: "2026-12-24T18:05:00.000Z",
    confirmedRevisionSha256: revision.revisionSha256,
  });
  if (approval.revisionSha256 !== revision.revisionSha256 || approval.decision !== "approved") throw new Error("Approval is not bound to the revision.");
  let rejected = false;
  try {
    approvePhysicalCardProofRevision(revision, {
      approvedBy: "123e4567-e89b-42d3-a456-426614174001",
      approvedAt: "2026-12-24T18:05:00.000Z",
      confirmedRevisionSha256: "c".repeat(64),
    });
  } catch { rejected = true; }
  if (!rejected) throw new Error("A stale proof approval was accepted.");
});
Deno.test("proof revisions reject public artifact URLs and invalid digests", async () => {
  for (const change of [
    { privateArtifactReference: "https://example.com/proof.pdf" },
    { artworkSha256: "not-a-hash" },
    { privateArtifactReference: "../public/proof.pdf" },
    { renderedProofSha256: "g".repeat(64) },
  ]) {
    let rejected = false;
    try { await createImmutablePhysicalCardProofRevision({ ...input, ...change }); } catch { rejected = true; }
    if (!rejected) throw new Error("Unsafe proof revision input was accepted.");
  }
});
Deno.test("approval requires a reviewer identity and timezone-aware timestamp", async () => {
  const revision = await createImmutablePhysicalCardProofRevision(input);
  let rejected = false;
  try {
    approvePhysicalCardProofRevision(revision, {
      approvedBy: "not-a-user",
      approvedAt: "2026-12-24T18:05:00",
      confirmedRevisionSha256: revision.revisionSha256,
    });
  } catch { rejected = true; }
  if (!rejected) throw new Error("Invalid approval identity/time was accepted.");
});
