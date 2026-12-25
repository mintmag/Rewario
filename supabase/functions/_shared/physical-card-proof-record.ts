/**
 * Rewario immutable physical-card proof revision and approval contract.
 * Hashes bind approval to the exact rendered proof bytes and canonical inputs.
 * Storage, database writes and print dispatch are deliberately outside this module.
 */
import {
  buildPhysicalCardProofGeometry,
  validatePhysicalCardProofContent,
  type PhysicalCardPrintSpecification,
  type PhysicalCardProofContent,
} from "./physical-card-proof.ts";

export interface PhysicalCardProofRevisionInput {
  printJobId: string;
  revisionNumber: number;
  specification: PhysicalCardPrintSpecification;
  content: PhysicalCardProofContent;
  artworkSha256: string;
  renderedProofSha256: string;
  privateArtifactReference: string;
  generatedAt: string;
}
export interface ImmutablePhysicalCardProofRevision {
  readonly schemaVersion: 1;
  readonly printJobId: string;
  readonly revisionNumber: number;
  readonly geometry: ReturnType<typeof buildPhysicalCardProofGeometry>;
  readonly content: PhysicalCardProofContent;
  readonly artworkSha256: string;
  readonly renderedProofSha256: string;
  readonly privateArtifactReference: string;
  readonly generatedAt: string;
  readonly revisionSha256: string;
}
export interface PhysicalCardProofApproval {
  readonly revisionSha256: string;
  readonly approvedBy: string;
  readonly approvedAt: string;
  readonly decision: "approved";
}
const SHA256 = /^[a-f0-9]{64}$/i;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const PRIVATE_REFERENCE = /^[A-Za-z0-9/_-]{1,240}$/;

function canonical(value: unknown): string {
  if (value === null || typeof value === "string" || typeof value === "boolean") return JSON.stringify(value);
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new Error("Proof snapshot contains a non-finite number.");
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) return "[" + value.map(canonical).join(",") + "]";
  if (typeof value === "object") {
    const record = value as Record<string, unknown>;
    return "{" + Object.keys(record).sort().map((key) => JSON.stringify(key) + ":" + canonical(record[key])).join(",") + "}";
  }
  throw new Error("Proof snapshot contains an unsupported value.");
}
async function sha256(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}
function validTimestamp(value: string, label: string): string {
  if (typeof value !== "string" || !Number.isFinite(Date.parse(value)) || !value.endsWith("Z") && !/[+-]\d{2}:\d{2}$/.test(value)) {
    throw new Error("Proof " + label + " must be an ISO-8601 timestamp with timezone.");
  }
  return new Date(value).toISOString();
}

export async function createImmutablePhysicalCardProofRevision(
  input: PhysicalCardProofRevisionInput,
): Promise<ImmutablePhysicalCardProofRevision> {
  if (!input || !UUID.test(input.printJobId)) throw new Error("A valid print-job UUID is required.");
  if (!Number.isSafeInteger(input.revisionNumber) || input.revisionNumber < 1) throw new Error("Proof revision number must be a positive integer.");
  if (!SHA256.test(input.artworkSha256) || !SHA256.test(input.renderedProofSha256)) throw new Error("Artwork and rendered proof SHA-256 digests are required.");
  if (typeof input.privateArtifactReference !== "string" || !PRIVATE_REFERENCE.test(input.privateArtifactReference) ||
      input.privateArtifactReference.startsWith("/") || input.privateArtifactReference.includes("..") ||
      /^https?:/i.test(input.privateArtifactReference)) {
    throw new Error("A private storage object reference is required; public URLs are not accepted.");
  }
  const geometry = buildPhysicalCardProofGeometry(input.specification);
  const content = validatePhysicalCardProofContent(input.content);
  const generatedAt = validTimestamp(input.generatedAt, "generation time");
  const snapshot = {
    schemaVersion: 1 as const,
    printJobId: input.printJobId.toLowerCase(),
    revisionNumber: input.revisionNumber,
    geometry,
    content,
    artworkSha256: input.artworkSha256.toLowerCase(),
    renderedProofSha256: input.renderedProofSha256.toLowerCase(),
    privateArtifactReference: input.privateArtifactReference,
    generatedAt,
  };
  const revisionSha256 = await sha256(canonical(snapshot));
  return Object.freeze({ ...snapshot, revisionSha256 });
}

export function approvePhysicalCardProofRevision(
  revision: ImmutablePhysicalCardProofRevision,
  decision: { approvedBy: string; approvedAt: string; confirmedRevisionSha256: string },
): PhysicalCardProofApproval {
  if (!revision || !SHA256.test(revision.revisionSha256)) throw new Error("A valid immutable proof revision is required.");
  if (!decision || typeof decision.approvedBy !== "string" || !UUID.test(decision.approvedBy)) {
    throw new Error("An authenticated reviewer UUID is required.");
  }
  if (decision.confirmedRevisionSha256 !== revision.revisionSha256) {
    throw new Error("The proof changed after review. Generate and review the latest revision again.");
  }
  return Object.freeze({
    revisionSha256: revision.revisionSha256,
    approvedBy: decision.approvedBy.toLowerCase(),
    approvedAt: validTimestamp(decision.approvedAt, "approval time"),
    decision: "approved" as const,
  });
}
