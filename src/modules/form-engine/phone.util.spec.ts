import {
  canonicalizePhone,
  extractPhoneFromPayload,
  hasFormPhoneField,
  isValidPhoneNumber,
  resolveFormPhoneFieldName,
} from './phone.util';

describe('phone.util', () => {
  it('canonicalizes Iranian mobile variants consistently', () => {
    expect(canonicalizePhone('09123456789')).toBe('09123456789');
    expect(canonicalizePhone('۰۹۱۲-۳۴۵ ۶۷۸۹')).toBe('09123456789');
    expect(canonicalizePhone('+989123456789')).toBe('09123456789');
    expect(canonicalizePhone('00989123456789')).toBe('09123456789');
    expect(canonicalizePhone('989123456789')).toBe('09123456789');
    expect(canonicalizePhone('9123456789')).toBe('09123456789');
    expect(isValidPhoneNumber('09123456789')).toBe(true);
    expect(isValidPhoneNumber('+989123456789')).toBe(true);
    expect(isValidPhoneNumber('1234')).toBe(false);
  });

  it('detects form phone fields by otpField, known names, or tel type', () => {
    expect(
      hasFormPhoneField({
        otpField: 'contact_num',
        body: [{ name: 'contact_num', type: 'text' }],
      }),
    ).toBe(true);
    expect(
      resolveFormPhoneFieldName({
        otpField: 'contact_num',
        body: [{ name: 'contact_num', type: 'text' }],
      }),
    ).toBe('contact_num');
    expect(
      resolveFormPhoneFieldName({
        body: [{ name: 'phoneNumber', type: 'tel' }],
      }),
    ).toBe('phoneNumber');
    expect(
      hasFormPhoneField({
        otpField: 'mobile',
        body: [{ name: 'fullName', type: 'text' }],
      }),
    ).toBe(false);
  });

  it('extracts phone numbers from payload case-insensitively', () => {
    const form = {
      otpField: 'mobile',
      body: [{ name: 'cell', type: 'tel' }],
    };
    expect(
      extractPhoneFromPayload(form, { mobile: '+98 935 882 9048' }),
    ).toEqual({
      fieldName: 'mobile',
      rawValue: '+98 935 882 9048',
      normalized: '+989358829048',
      canonical: '09358829048',
    });
    expect(extractPhoneFromPayload(form, { CELL: '۰۹۱۲۱۱۱۲۲۳۳' })).toEqual({
      fieldName: 'CELL',
      rawValue: '۰۹۱۲۱۱۱۲۲۳۳',
      normalized: '09121112233',
      canonical: '09121112233',
    });
    expect(extractPhoneFromPayload(form, { fullName: 'Ali' })).toBeNull();
  });
});
