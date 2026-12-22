import { resolveTxt } from "node:dns/promises";
import {
  evaluateBimiTxtRecords,
  evaluateDmarcTxtRecords,
} from "../domain/bimi.mjs";

async function lookupTxt(host: string): Promise<string[]> {
  try {
    const records = await resolveTxt(host);
    return records.map((chunks) => chunks.join(""));
  } catch (error) {
    const code = error && typeof error === "object" && "code" in error
      ? String(error.code)
      : "";
    if (["ENODATA", "ENOTFOUND", "NXDOMAIN", "ENORECORD"].includes(code)) return [];
    throw new Error("DNS lookup is temporarily unavailable. Try the BIMI check again shortly.");
  }
}

export type BimiDnsCheckReport = {
  checkedAt: string;
  dmarc: ReturnType<typeof evaluateDmarcTxtRecords>;
  bimi: ReturnType<typeof evaluateBimiTxtRecords>;
};

export async function checkBimiDns(
  domain: string,
  logoUrl: string,
  certificateUrl: string | null,
): Promise<BimiDnsCheckReport> {
  const dmarcHost = "_dmarc." + domain;
  const bimiHost = "default._bimi." + domain;
  const [dmarcRecords, bimiRecords] = await Promise.all([
    lookupTxt(dmarcHost),
    lookupTxt(bimiHost),
  ]);

  return {
    checkedAt: new Date().toISOString(),
    dmarc: evaluateDmarcTxtRecords(dmarcRecords, dmarcHost),
    bimi: evaluateBimiTxtRecords(
      bimiRecords,
      { logoUrl, certificateUrl: certificateUrl ?? "" },
      bimiHost,
    ),
  };
}
