import { readFile } from "node:fs/promises";
import path from "node:path";

export interface ClientBuildVerification {
  app: string;
  serviceId: string;
  commit: string;
  verified: boolean;
  clientAssetsContainingCommit: string[];
  serverBundleContainsCommit: boolean;
  verifiedAt: string;
}

export async function readClientBuildVerification(): Promise<ClientBuildVerification | null> {
  try {
    const file = path.resolve("build/client/pikmora-build-verification.json");
    const contents = await readFile(file, "utf8");
    const value = JSON.parse(contents) as ClientBuildVerification;
    if (
      value.app !== "Pikmora Perks" ||
      value.serviceId !== "srv-dc2k6dd9fdbs73fuf0d0" ||
      typeof value.commit !== "string" ||
      !/^[a-f0-9]{40}$/i.test(value.commit) ||
      value.verified !== true ||
      !Array.isArray(value.clientAssetsContainingCommit) ||
      value.clientAssetsContainingCommit.length === 0 ||
      value.serverBundleContainsCommit !== true
    ) {
      return null;
    }
    return value;
  } catch {
    return null;
  }
}
