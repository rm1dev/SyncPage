import {
  generateSessionToken,
  hashPassword,
  hashSessionToken,
  parseCookie,
  timingSafeStringEqual,
  verifyPassword,
} from './password.util';

describe('password.util', () => {
  it('hashes and verifies a valid password with unique random salts', async () => {
    const hash1 = await hashPassword('StrongPass!123');
    const hash2 = await hashPassword('StrongPass!123');

    expect(hash1).toMatch(/^scrypt\$[0-9a-f]{32}\$[0-9a-f]{128}$/);
    expect(hash2).toMatch(/^scrypt\$[0-9a-f]{32}\$[0-9a-f]{128}$/);
    expect(hash1).not.toBe(hash2);

    await expect(verifyPassword('StrongPass!123', hash1)).resolves.toBe(true);
    await expect(verifyPassword('StrongPass!123', hash2)).resolves.toBe(true);
  });

  it('rejects wrong passwords and malformed hashes', async () => {
    const hash = await hashPassword('CorrectHorseBatteryStaple');

    await expect(verifyPassword('WrongPassword', hash)).resolves.toBe(false);
    await expect(verifyPassword('', hash)).resolves.toBe(false);
    await expect(verifyPassword('abc', '')).resolves.toBe(false);
    await expect(verifyPassword('abc', 'plain$salt$key')).resolves.toBe(false);
    await expect(verifyPassword('abc', 'scrypt$short$short')).resolves.toBe(
      false,
    );
    await expect(
      verifyPassword('abc', `scrypt$${'zz'.repeat(16)}$${'ab'.repeat(64)}`),
    ).resolves.toBe(false);
  });

  it('compares strings safely with timingSafeStringEqual', () => {
    expect(timingSafeStringEqual('secret-token', 'secret-token')).toBe(true);
    expect(timingSafeStringEqual('secret-token', 'secret-tokeN')).toBe(false);
    expect(timingSafeStringEqual('short', 'much-longer-value')).toBe(false);
    expect(timingSafeStringEqual('', '')).toBe(true);
  });

  it('generates unique session tokens and hashes them deterministically', () => {
    const t1 = generateSessionToken();
    const t2 = generateSessionToken();

    expect(t1).toMatch(/^[0-9a-f]{64}$/);
    expect(t2).toMatch(/^[0-9a-f]{64}$/);
    expect(t1).not.toBe(t2);
    expect(hashSessionToken(t1)).toMatch(/^[0-9a-f]{64}$/);
    expect(hashSessionToken(t1)).toBe(hashSessionToken(t1));
    expect(hashSessionToken(t1)).not.toBe(t1);
  });

  it('parses cookies accurately without matching partial names', () => {
    const header =
      'foo=bar; other_sp_session=wrong; sp_session=abc%3D123%2Fxyz; tail=end';

    expect(parseCookie(header, 'sp_session')).toBe('abc=123/xyz');
    expect(parseCookie(header, 'foo')).toBe('bar');
    expect(parseCookie(header, 'missing')).toBeUndefined();
    expect(parseCookie(undefined, 'sp_session')).toBeUndefined();
    expect(parseCookie('sp_session=', 'sp_session')).toBeUndefined();
    expect(parseCookie('sp_session=%E0%A4%A', 'sp_session')).toBeUndefined();
  });
});
