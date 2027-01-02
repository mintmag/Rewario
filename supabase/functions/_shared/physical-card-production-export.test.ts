import { validatePhysicalCardProductionExport, type PhysicalCardProductionExportAttestation } from "./physical-card-production-export.ts";

const SECRET = "rewario-test-attestation-secret-32-chars";
const fakePdf = new TextEncoder().encode("%PDF-1.7\n1 0 obj << /Type /Catalog >> endobj\n%%EOF");
async function hash(bytes: Uint8Array): Promise<string> {
  const stable = new Uint8Array(bytes.byteLength); stable.set(bytes);
  const digest = await crypto.subtle.digest("SHA-256", stable.buffer);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}
async function sign(attestation: PhysicalCardProductionExportAttestation): Promise<PhysicalCardProductionExportAttestation> {
  const { attestation_hmac_sha256: _signature, ...unsigned } = attestation;
  const canonical = JSON.stringify(unsigned, Object.keys(unsigned).sort());
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(SECRET), {name:"HMAC",hash:"SHA-256"}, false, ["sign"]);
  const bytes = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(canonical));
  attestation.attestation_hmac_sha256 = Array.from(new Uint8Array(bytes), (byte)=>byte.toString(16).padStart(2,"0")).join("");
  return attestation;
}
async function validAttestation(): Promise<PhysicalCardProductionExportAttestation> {
  return sign({
    pdf_sha256: await hash(fakePdf), approved_revision_sha256: "a".repeat(64),
    page_count: 2, page_order: ["outside","inside"],
    page_width_mm: 302, page_height_mm: 213.2, fold_position_mm: 151,
    color_space: "CMYK", icc_profile_name: "Configured printer profile",
    icc_profile_sha256: "b".repeat(64), output_intent_present: true,
    fonts_embedded: true, vector_artwork: true, dpi: 300, bleed_mm: 3,
    trim_width_mm: 148, trim_height_mm: 207.2,
    source_artwork_sha256: ["c".repeat(64),"d".repeat(64),"e".repeat(64)],
    converter_name: "Rewario trusted converter", converter_version: "1.0.0",
    attestation_hmac_sha256: "",
  });
}
const expected = {revisionSha256:"a".repeat(64),trimWidthMm:148,trimHeightMm:207.2};
Deno.test("validates signed two-spread CMYK folded-card export attestation and exact PDF digest", async () => {
  const result=await validatePhysicalCardProductionExport(fakePdf,await validAttestation(),expected,SECRET);
  if(result.colorSpace!=="CMYK"||result.pageCount!==2||result.bleedMm!==3||result.pdfSha256!==await hash(fakePdf))throw new Error("Valid export did not pass.");
});
Deno.test("rejects incorrect page order, RGB, missing ICC and unembedded fonts", async () => {
  const mutations=[
    (a:PhysicalCardProductionExportAttestation)=>a.page_order=["inside","outside"],
    (a:PhysicalCardProductionExportAttestation)=>a.color_space="RGB",
    (a:PhysicalCardProductionExportAttestation)=>a.output_intent_present=false,
    (a:PhysicalCardProductionExportAttestation)=>a.fonts_embedded=false,
    (a:PhysicalCardProductionExportAttestation)=>a.icc_profile_sha256="",
    (a:PhysicalCardProductionExportAttestation)=>a.vector_artwork=false,
  ];
  for(const mutate of mutations){
    const a=await validAttestation();mutate(a);
    let rejected=false;try{await validatePhysicalCardProductionExport(fakePdf,a,expected,SECRET);}catch{rejected=true;}
    if(!rejected)throw new Error("An invalid production attestation was accepted.");
  }
});
Deno.test("rejects changed PDF bytes, wrong revision and invalid print geometry", async () => {
  const a=await validAttestation();
  const cases=[
    {pdf:new TextEncoder().encode("%PDF-1.7\nchanged\n%%EOF"),attestation:a,expected},
    {pdf:fakePdf,attestation:a,expected:{...expected,revisionSha256:"f".repeat(64)}},
    {pdf:fakePdf,attestation:a,expected:{...expected,trimWidthMm:150}},
  ];
  for(const item of cases){
    let rejected=false;try{await validatePhysicalCardProductionExport(item.pdf,item.attestation,item.expected,SECRET);}catch{rejected=true;}
    if(!rejected)throw new Error("Mismatched hash, revision or geometry was accepted.");
  }
});
Deno.test("rejects forged or wrongly signed converter attestations", async () => {
  const forged=await validAttestation();forged.color_space="RGB";
  const wrongSecret=await validAttestation();
  const cases: Array<[PhysicalCardProductionExportAttestation,string]> = [[forged,SECRET],[wrongSecret,"another-secret-that-is-long-enough-123"]];
  for(const [attestation,secret] of cases){
    let rejected=false;try{await validatePhysicalCardProductionExport(fakePdf,attestation,expected,secret);}catch{rejected=true;}
    if(!rejected)throw new Error("A forged converter attestation was accepted.");
  }
});
Deno.test("rejects malformed or incomplete PDF files", async () => {
  for(const bytes of [new TextEncoder().encode("not a PDF file"),new TextEncoder().encode("%PDF-1.7\nmissing eof")]){
    let rejected=false;try{await validatePhysicalCardProductionExport(bytes,await validAttestation(),expected,SECRET);}catch{rejected=true;}
    if(!rejected)throw new Error("Malformed PDF bytes were accepted.");
  }
});
