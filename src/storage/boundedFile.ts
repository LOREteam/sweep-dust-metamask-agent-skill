import {
  closeSync,
  constants,
  fchmodSync,
  fstatSync,
  fsyncSync,
  lstatSync,
  openSync,
  readFileSync,
  writeFileSync,
  type Stats,
} from "node:fs";

export interface BoundedRegularFileOptions {
  minBytes?: number;
  maxBytes: number;
  description: string;
}

export function readBoundedUtf8File(path: string, options: BoundedRegularFileOptions): string {
  return readBoundedRegularFile(path, options).toString("utf8");
}

export function readBoundedJsonFile(path: string, options: BoundedRegularFileOptions): unknown {
  const raw = readBoundedUtf8File(path, options);
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    throw new Error(`${options.description} contains malformed JSON`);
  }
}

export function appendBoundedRegularFile(
  path: string,
  value: string,
  options: Pick<BoundedRegularFileOptions, "maxBytes" | "description">,
): void {
  const bytes = Buffer.from(value, "utf8");
  if (bytes.byteLength > options.maxBytes) {
    throw new Error(`${options.description} append exceeds the bounded file size`);
  }

  let beforeOpen: Stats | undefined;
  try {
    beforeOpen = lstatSync(path);
    assertBoundedRegularFile(beforeOpen, 0, options.maxBytes, options.description);
  } catch (error) {
    if (!isMissingFileError(error)) {
      throw error;
    }
  }

  const flags = constants.O_WRONLY | constants.O_APPEND | constants.O_CREAT |
    (process.platform === "win32" ? 0 : constants.O_NOFOLLOW);
  const descriptor = openSync(path, flags, 0o600);
  try {
    const opened = fstatSync(descriptor);
    const afterOpen = lstatSync(path);
    assertBoundedRegularFile(opened, 0, options.maxBytes, options.description);
    assertBoundedRegularFile(afterOpen, 0, options.maxBytes, options.description);
    if ((beforeOpen && !sameFile(beforeOpen, opened)) || !sameFile(opened, afterOpen)) {
      throw new Error(`${options.description} changed while it was being opened`);
    }
    if (opened.size + bytes.byteLength > options.maxBytes) {
      throw new Error(`${options.description} exceeds the bounded file size`);
    }
    if (process.platform !== "win32") {
      fchmodSync(descriptor, 0o600);
    }
    writeFileSync(descriptor, bytes);
    fsyncSync(descriptor);
  } finally {
    closeSync(descriptor);
  }
}

/** Reads the same bounded regular file that was validated, without reopening its path. */
export function readBoundedRegularFile(
  path: string,
  options: BoundedRegularFileOptions,
): Buffer {
  const minBytes = options.minBytes ?? 0;
  const beforeOpen = lstatSync(path);
  assertBoundedRegularFile(beforeOpen, minBytes, options.maxBytes, options.description);

  const flags = constants.O_RDONLY |
    (process.platform === "win32" ? 0 : constants.O_NOFOLLOW);
  const descriptor = openSync(path, flags);
  try {
    const opened = fstatSync(descriptor);
    const afterOpen = lstatSync(path);
    assertBoundedRegularFile(opened, minBytes, options.maxBytes, options.description);
    assertBoundedRegularFile(afterOpen, minBytes, options.maxBytes, options.description);
    if (!sameFile(beforeOpen, opened) || !sameFile(opened, afterOpen)) {
      throw new Error(`${options.description} changed while it was being opened`);
    }

    const bytes = readFileSync(descriptor);
    const afterRead = fstatSync(descriptor);
    if (
      bytes.byteLength !== opened.size ||
      opened.size !== afterRead.size ||
      opened.mtimeMs !== afterRead.mtimeMs ||
      opened.ctimeMs !== afterRead.ctimeMs
    ) {
      throw new Error(`${options.description} changed while it was being read`);
    }
    return bytes;
  } finally {
    closeSync(descriptor);
  }
}

function assertBoundedRegularFile(
  stats: Stats,
  minBytes: number,
  maxBytes: number,
  description: string,
): void {
  if (
    !stats.isFile() ||
    stats.isSymbolicLink() ||
    stats.nlink !== 1 ||
    !Number.isSafeInteger(stats.size) ||
    stats.size < minBytes ||
    stats.size > maxBytes
  ) {
    throw new Error(`${description} must be a bounded regular file`);
  }
}

function sameFile(left: Stats, right: Stats): boolean {
  return left.dev === right.dev && left.ino === right.ino;
}

function isMissingFileError(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === "ENOENT";
}
