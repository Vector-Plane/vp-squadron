import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createPublicKey,
  diffieHellman,
  generateKeyPairSync,
  hkdfSync,
  type KeyObject,
  randomBytes,
} from "node:crypto";
import { check } from "../policies/files.js";

const format = "squadron/sealed/v1";
const cipherName = "aes-256-gcm";
const tagBytes = 16;
const headerBytes = 1024;
// Header line and authentication tag around content of the same length.
export const sealOverhead = headerBytes + tagBytes;

export interface SealHeader {
  format: typeof format;
  id: string;
  createdAt: string;
  recipient: string;
  ephemeral: string;
  nonce: string;
}

export function rawPublic(key: KeyObject) {
  const half = key.type === "private" ? createPublicKey(key) : key;
  const { x } = half.export({ format: "jwk" });
  return Buffer.from(String(x), "base64url");
}

export function publicKey(raw: Buffer) {
  return createPublicKey({
    format: "jwk",
    key: { kty: "OKP", crv: "X25519", x: raw.toString("base64url") },
  });
}

export const fingerprint = (key: KeyObject) =>
  createHash("sha256").update(rawPublic(key)).digest("hex");

function contentKey(
  privateKey: KeyObject,
  peer: KeyObject,
  ephemeral: Buffer,
  recipient: Buffer,
) {
  return Buffer.from(
    hkdfSync(
      "sha256",
      diffieHellman({ privateKey, publicKey: peer }),
      Buffer.concat([ephemeral, recipient]),
      format,
      32,
    ),
  );
}

// The ephemeral pair is new for every call, so a content key and its nonce
// serve one file. The whole header line is authenticated with the content.
export function seal(
  content: Buffer,
  recipient: KeyObject,
  { id, createdAt }: Pick<SealHeader, "id" | "createdAt">,
) {
  const pair = generateKeyPairSync("x25519");
  const ephemeral = rawPublic(pair.publicKey);
  const nonce = randomBytes(12);
  const header: SealHeader = {
    format,
    id,
    createdAt,
    recipient: fingerprint(recipient),
    ephemeral: ephemeral.toString("base64url"),
    nonce: nonce.toString("base64url"),
  };
  const line = Buffer.from(JSON.stringify(header) + "\n");
  const key = contentKey(
    pair.privateKey,
    recipient,
    ephemeral,
    rawPublic(recipient),
  );
  const cipher = createCipheriv(cipherName, key, nonce, {
    authTagLength: tagBytes,
  });
  cipher.setAAD(line);
  const body = cipher.update(content);
  return Buffer.concat([line, body, cipher.final(), cipher.getAuthTag()]);
}

// Structure only. Nothing here is authenticated until the content is opened.
export function readHeader(data: Buffer) {
  const end = data.subarray(0, headerBytes).indexOf(0x0a);
  const invalid = "Invalid sealed backup header";
  check(end > 0 && data.length > end + 1 + tagBytes, invalid);
  const text = data.toString("utf8", 0, end);
  let v: Partial<Record<keyof SealHeader, unknown>>;
  try {
    v = Object(JSON.parse(text));
  } catch {
    throw Error(invalid);
  }
  // Rebuilding the line rejects unknown, missing and reordered fields.
  const header: SealHeader = {
    format,
    id: String(v.id),
    createdAt: String(v.createdAt),
    recipient: String(v.recipient),
    ephemeral: String(v.ephemeral),
    nonce: String(v.nonce),
  };
  check(
    JSON.stringify(header) === text &&
      /^[0-9a-f]{64}$/.test(header.recipient) &&
      /^[\w-]{43}$/.test(header.ephemeral) &&
      /^[\w-]{16}$/.test(header.nonce),
    invalid,
  );
  return { header, bodyStart: end + 1 };
}

export function unseal(data: Buffer, identity: KeyObject) {
  const { header, bodyStart } = readHeader(data);
  check(
    header.recipient === fingerprint(identity),
    "Sealed backup needs a different recovery key",
  );
  try {
    const ephemeral = Buffer.from(header.ephemeral, "base64url");
    const key = contentKey(
      identity,
      publicKey(ephemeral),
      ephemeral,
      rawPublic(identity),
    );
    const cipher = createDecipheriv(
      cipherName,
      key,
      Buffer.from(header.nonce, "base64url"),
      { authTagLength: tagBytes },
    );
    cipher.setAAD(data.subarray(0, bodyStart));
    cipher.setAuthTag(data.subarray(-tagBytes));
    const content = cipher.update(data.subarray(bodyStart, -tagBytes));
    // Nothing leaves this function unless final() accepts the tag.
    return { header, content: Buffer.concat([content, cipher.final()]) };
  } catch {
    throw Error("Sealed backup is damaged or was changed");
  }
}
