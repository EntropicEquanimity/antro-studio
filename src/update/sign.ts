import { createPrivateKey, createPublicKey, generateKeyPairSync, sign, verify } from "node:crypto";

/**
 * Release signatures, the same scheme as antro (internal/update/sign.go): an ed25519 signature
 * of SHA256SUMS, base64, published as SHA256SUMS.sig. The private key is a base64 32-byte seed
 * (the SIGNING_KEY Actions secret); the public key is base64 32 bytes (RELEASE_PUBKEY, written
 * into release.json by the release build). Someone who could change the public releases repo
 * still can't make a copy of the studio install their build.
 */
export const SIG_ASSET = "SHA256SUMS.sig";
export const SUMS_ASSET = "SHA256SUMS";

const b64url = (b: Buffer) => b.toString("base64url");

/** A new key pair: the seed for SIGNING_KEY and the public key for RELEASE_PUBKEY, both base64. */
export function generateKey(): { seed: string; publicKey: string } {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const jwk = privateKey.export({ format: "jwk" });
  return {
    seed: Buffer.from(jwk.d!, "base64url").toString("base64"),
    publicKey: Buffer.from(publicKey.export({ format: "jwk" }).x!, "base64url").toString("base64"),
  };
}

function decode(b64: string, size: number, what: string): Buffer {
  const b = Buffer.from(b64.trim(), "base64");
  if (b.length !== size || b.toString("base64") !== b64.trim()) throw new Error(what);
  return b;
}

/** Sign msg with a base64 seed; returns the base64 signature. */
export function signMessage(seed: string, msg: Buffer): string {
  const d = decode(seed, 32, "SIGNING_KEY is not a base64 ed25519 seed");
  // The public half is needed for a JWK; derive it from the seed.
  const tmp = createPrivateKey({ key: { kty: "OKP", crv: "Ed25519", d: b64url(d), x: b64url(Buffer.alloc(32)) }, format: "jwk" });
  const x = createPublicKey(tmp).export({ format: "jwk" }).x!;
  const key = createPrivateKey({ key: { kty: "OKP", crv: "Ed25519", d: b64url(d), x }, format: "jwk" });
  return sign(null, msg, key).toString("base64");
}

/** Throws unless sig is a valid base64 signature of msg by the base64 public key. */
export function verifySignature(publicKey: string, msg: Buffer, sig: string): void {
  let pub: Buffer;
  try {
    pub = decode(publicKey, 32, "bad key");
  } catch {
    throw new Error("the built-in release key is invalid");
  }
  const key = createPublicKey({ key: { kty: "OKP", crv: "Ed25519", x: b64url(pub) }, format: "jwk" });
  let ok = false;
  try {
    ok = verify(null, msg, key, Buffer.from(sig.trim(), "base64"));
  } catch {
    ok = false;
  }
  if (!ok) throw new Error("the release signature doesn't match; not installing it");
}

/** Parse SHA256SUMS ("<hex>  <name>" per line) into name -> hex. */
export function parseSums(text: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const line of text.split(/\r?\n/)) {
    const m = /^([0-9a-f]{64})\s+\*?(.+)$/i.exec(line.trim());
    if (m) out.set(m[2].trim(), m[1].toLowerCase());
  }
  return out;
}
