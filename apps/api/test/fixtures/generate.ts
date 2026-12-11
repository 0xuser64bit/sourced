/**
 * Writes the test documents to `samples/` at the repository root, for trying the app by
 * hand: `npm run fixtures -w @sourced/api`.
 */
import { mkdir, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import {
  annualReportPdf,
  hiddenTextPdf,
  policyText,
  sampleDocx,
  scannedPdf,
  twoColumnPdf,
  visibleInjectionPdf,
} from "./documents.js";

const out = fileURLToPath(new URL("../../../../samples/", import.meta.url));

const files: [string, () => Promise<Buffer> | Buffer][] = [
  ["annual-report-2024.pdf", annualReportPdf],
  ["remote-work-policy.md", () => policyText(1)],
  ["v2/remote-work-policy.md", () => policyText(2)],
  ["service-level-agreement.docx", sampleDocx],
  ["committee-bulletin.pdf", twoColumnPdf],
  ["contract-with-hidden-text.pdf", hiddenTextPdf],
  ["supplier-checklist-with-injection.pdf", visibleInjectionPdf],
  ["scanned-page.pdf", scannedPdf],
];

await mkdir(`${out}v2`, { recursive: true });
for (const [name, make] of files) {
  await writeFile(`${out}${name}`, await make());
  console.log(`samples/${name}`);
}
