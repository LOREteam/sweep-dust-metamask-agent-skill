import { readBoundedJsonFile, readBoundedUtf8File } from "../storage/boundedFile.js";

export const maxOperatorArtifactBytes = 16 * 1024 * 1024;

export function readOperatorJsonArtifact(path: string, description: string): unknown {
  return readBoundedJsonFile(path, {
    maxBytes: maxOperatorArtifactBytes,
    description,
  });
}

export function readOperatorTextArtifact(path: string, description: string): string {
  return readBoundedUtf8File(path, {
    maxBytes: maxOperatorArtifactBytes,
    description,
  });
}
