import { createHash, randomBytes, scrypt, timingSafeEqual } from 'crypto';

const SALT_BYTES = 16;
const KEY_BYTES = 64;
const HEX_REGEX = /^[0-9a-f]+$/i;

function scryptAsync(
  password: string,
  salt: Buffer,
  keylen: number,
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(password, salt, keylen, (err, derivedKey) => {
      if (err) {
        reject(err);
        return;
      }
      resolve(derivedKey);
    });
  });
}

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(SALT_BYTES);
  const derived = await scryptAsync(password, salt, KEY_BYTES);
  return `scrypt$${salt.toString('hex')}$${derived.toString('hex')}`;
}

export async function verifyPassword(
  password: string,
  storedHash: string,
): Promise<boolean> {
  if (!password || !storedHash || typeof storedHash !== 'string') return false;
  const parts = storedHash.split('$');
  if (parts.length !== 3) return false;
  const [prefix, saltHex, keyHex] = parts;
  if (prefix !== 'scrypt') return false;
  if (
    !saltHex ||
    saltHex.length !== SALT_BYTES * 2 ||
    !HEX_REGEX.test(saltHex)
  ) {
    return false;
  }
  if (!keyHex || keyHex.length !== KEY_BYTES * 2 || !HEX_REGEX.test(keyHex)) {
    return false;
  }

  const salt = Buffer.from(saltHex, 'hex');
  const expectedKey = Buffer.from(keyHex, 'hex');
  const derivedKey = await scryptAsync(password, salt, KEY_BYTES);
  if (derivedKey.length !== expectedKey.length) return false;
  return timingSafeEqual(derivedKey, expectedKey);
}

export function timingSafeStringEqual(a: string, b: string): boolean {
  const hashA = createHash('sha256').update(a, 'utf8').digest();
  const hashB = createHash('sha256').update(b, 'utf8').digest();
  return timingSafeEqual(hashA, hashB);
}

export function generateSessionToken(): string {
  return randomBytes(32).toString('hex');
}

export function hashSessionToken(rawToken: string): string {
  return createHash('sha256').update(rawToken, 'utf8').digest('hex');
}

export function parseCookie(
  cookieHeader: string | undefined,
  name: string,
): string | undefined {
  if (!cookieHeader || !name) return undefined;
  const segments = cookieHeader.split(';');
  for (const segment of segments) {
    const eqIndex = segment.indexOf('=');
    if (eqIndex === -1) continue;
    const key = segment.slice(0, eqIndex).trim();
    if (key !== name) continue;
    const rawValue = segment.slice(eqIndex + 1).trim();
    if (!rawValue) return undefined;
    try {
      const decoded = decodeURIComponent(rawValue);
      return decoded || undefined;
    } catch {
      return undefined;
    }
  }
  return undefined;
}
