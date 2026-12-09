// Verify a Counter activation key on the central side.
//
// The same format the app checks offline (src/shared/lib/activationCode.ts and
// src/main/services/activation.ts): Crockford base32 of `payload || signature`,
// an Ed25519 signature by the vendor. Only the public key is here, so nothing
// in this file can mint a key. Kept free of Deno-only APIs so the app's test
// suite can run it against the committed test vector (tests/cloudBackup.test.ts)
// and the two copies can't drift apart unnoticed.

/** Must equal PUBLIC_KEY_B64 in src/main/services/activation.ts. */
export const PUBLIC_KEY_B64 = "MCowBQYDK2VwAyEACrdtetbw5qr7qYM9NRHNfshzDAcRCNlWx9tY/kZZn1g=";

const ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const DECODE = new Map<string, number>();
for (let i = 0; i < ALPHABET.length; i++) DECODE.set(ALPHABET[i], i);
DECODE.set("I", 1);
DECODE.set("L", 1);
DECODE.set("O", 0);

const SIGNATURE_BYTES = 64;
const MACHINE_HASH_BYTES = 10;
const MAX_KEY_CHARS = 400;

function base32Decode(input: string): Uint8Array {
  const out: number[] = [];
  let acc = 0;
  let bits = 0;
  for (const ch of input) {
    const v = DECODE.get(ch);
    if (v === undefined) throw new Error("invalid character in key");
    acc = ((acc << 5) | v) & 0xffff;
    bits += 5;
    if (bits >= 8) {
      out.push((acc >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Uint8Array.from(out);
}

function base32Encode(bytes: Uint8Array): string {
  let out = "";
  let acc = 0;
  let bits = 0;
  for (const b of bytes) {
    acc = ((acc << 8) | b) & 0xffff;
    bits += 8;
    while (bits >= 5) {
      out += ALPHABET[(acc >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += ALPHABET[(acc << (5 - bits)) & 31];
  return out;
}

function b64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export interface VerifiedInstall {
  /** 16 characters, no dashes: the machine code the shop read out. */
  machineCode: string;
  licensee: string;
}

/** The key's machine code and licensee if the vendor signed it, else null. */
export async function verifyActivationKey(key: unknown): Promise<VerifiedInstall | null> {
  if (typeof key !== "string" || key.length > MAX_KEY_CHARS * 2) return null;
  const clean = key.replace(/[^0-9A-Za-z]/g, "").toUpperCase();
  if (!clean || clean.length > MAX_KEY_CHARS) return null;
  try {
    const bytes = base32Decode(clean);
    if (bytes.length <= SIGNATURE_BYTES + 5) return null;
    const payload = bytes.slice(0, bytes.length - SIGNATURE_BYTES);
    const signature = bytes.slice(bytes.length - SIGNATURE_BYTES);

    const publicKey = await crypto.subtle.importKey(
      "spki", b64ToBytes(PUBLIC_KEY_B64), { name: "Ed25519" }, false, ["verify"],
    );
    if (!await crypto.subtle.verify({ name: "Ed25519" }, publicKey, signature, payload)) return null;

    // Signed, so the fields are the vendor's from here on.
    if (payload[0] !== 1 || (payload[1] & 0x01) === 0) return null; // version 1, machine-bound
    if (payload.length < 4 + MACHINE_HASH_BYTES + 1) return null;
    const machineHash = payload.slice(4, 4 + MACHINE_HASH_BYTES);
    const nameLen = payload[4 + MACHINE_HASH_BYTES];
    const nameStart = 4 + MACHINE_HASH_BYTES + 1;
    if (payload.length < nameStart + nameLen) return null;
    const licensee = new TextDecoder().decode(payload.slice(nameStart, nameStart + nameLen));
    return { machineCode: base32Encode(machineHash), licensee };
  } catch {
    return null;
  }
}
