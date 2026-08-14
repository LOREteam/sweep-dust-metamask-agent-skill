import { createHash } from "node:crypto";

export function publicTokenFingerprint(chainId: number, token: string): string {
  return createHash("sha256")
    .update("sweep-dust-public-token-v1\0", "utf8")
    .update(`${chainId}:${token.toLowerCase()}`, "utf8")
    .digest("hex")
    .slice(0, 16);
}
