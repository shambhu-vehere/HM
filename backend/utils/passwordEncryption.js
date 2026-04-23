import crypto from "crypto";
import fs from "fs";
import path from "path";

const ENC_PREFIX = "pkpkpkpkpk";
const LEGACY_ENC_PREFIXES = ["ENC1$"];

function getMatchedPrefix(token) {
  if (typeof token !== "string") return null;
  if (token.startsWith(ENC_PREFIX)) return ENC_PREFIX;
  for (const p of LEGACY_ENC_PREFIXES) {
    if (token.startsWith(p)) return p;
  }
  return null;
}

function getEncryptionSecret() {
  const envSecret =
    process.env.VHEERE_PASSWORD_ENC_KEY ||
    process.env.PASSWORD_ENC_KEY ||
    process.env.SSH_PASSWORD ||
    process.env.LOGSTASH_PASSWORD ||
    "";

  // Fallback: generate (or reuse) a local key file next to runtime data.
  const runtimeBackendDir = process.env.VEHERE_BACKEND_DIR
    ? path.resolve(process.env.VEHERE_BACKEND_DIR)
    : process.cwd();
  const keyFile = path.join(runtimeBackendDir, "data", ".password-enc-key");
  try {
    if (fs.existsSync(keyFile)) {
      return String(fs.readFileSync(keyFile, "utf-8")).trim();
    }

    // If a stable env secret exists, persist it into the key file so
    // packaged/offline runs use the same encryption key.
    if (envSecret) {
      const dir = path.dirname(keyFile);
      if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(keyFile, String(envSecret), "utf-8");
      return String(envSecret);
    }

    const dir = path.dirname(keyFile);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    const key = crypto.randomBytes(32).toString("hex");
    fs.writeFileSync(keyFile, key, "utf-8");
    return key;
  } catch {
    return "";
  }
}

function getAesKeyFromSecret(secret) {
  // Derive a stable 32-byte key from the secret.
  return crypto.createHash("sha256").update(secret, "utf8").digest();
}

export function isEncryptedToken(value) {
  return Boolean(getMatchedPrefix(value));
}

export function isEncryptedTokenWithCurrentPrefix(value) {
  return typeof value === "string" && value.startsWith(ENC_PREFIX);
}

export function encryptPassword(plain) {
  const secret = getEncryptionSecret();
  if (!secret) throw new Error("Password encryption secret is missing (set VHEERE_PASSWORD_ENC_KEY or PASSWORD_ENC_KEY).");

  const plaintext = plain == null ? "" : String(plain);
  if (!plaintext) return "";

  const key = getAesKeyFromSecret(secret);
  const iv = crypto.randomBytes(12); // 96-bit IV for GCM
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  const ciphertext = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();

  // token = ENC1$base64(iv || tag || ciphertext)
  const tokenBuf = Buffer.concat([iv, tag, ciphertext]);
  return `${ENC_PREFIX}${tokenBuf.toString("base64")}`;
}

export function decryptPassword(token) {
  if (!token) return "";
  const matchedPrefix = getMatchedPrefix(token);
  if (!matchedPrefix) return String(token); // legacy plaintext

  const secret = getEncryptionSecret();
  if (!secret) throw new Error("Password decryption secret is missing (set VHEERE_PASSWORD_ENC_KEY or PASSWORD_ENC_KEY).");

  const key = getAesKeyFromSecret(secret);
  const b64 = token.slice(matchedPrefix.length);
  const buf = Buffer.from(b64, "base64");
  if (buf.length < 12 + 16) throw new Error("Invalid encrypted token (too short).");

  const iv = buf.subarray(0, 12);
  const tag = buf.subarray(12, 28);
  const ciphertext = buf.subarray(28);

  const decipher = crypto.createDecipheriv("aes-256-gcm", key, iv);
  decipher.setAuthTag(tag);
  const plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString("utf8");
  return plaintext;
}

export function encryptIfNeeded(value) {
  if (!value) return "";
  if (!isEncryptedToken(value)) return encryptPassword(value);
  if (isEncryptedTokenWithCurrentPrefix(value)) return String(value);
  // Legacy token: decrypt and re-encrypt using the current prefix.
  return encryptPassword(decryptPassword(value));
}

