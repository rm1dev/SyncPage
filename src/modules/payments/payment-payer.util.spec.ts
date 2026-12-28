import {
  extractPayerInfo,
  extractPayerMobile,
  extractPayerName,
  formatPaymentJalaliDate,
  matchesPayerMobile,
  matchesPayerName,
  parseJalaliDateBoundary,
  parsePositiveIntFilter,
} from './payment-payer.util';

describe('payment-payer.util', () => {
  describe('extractPayerName', () => {
    it('extracts explicit fullName and other full name variants', () => {
      expect(extractPayerName({}, { fullName: 'علی رضایی' })).toBe('علی رضایی');
      expect(extractPayerName({}, { full_name: 'مریم کریمی' })).toBe(
        'مریم کریمی',
      );
      expect(extractPayerName({}, { PAYER_NAME: 'رضا محمدی' })).toBe(
        'رضا محمدی',
      );
      expect(extractPayerName({}, { 'نام و نام خانوادگی': 'سارا حسینی' })).toBe(
        'سارا حسینی',
      );
    });

    it('joins first and last name variants and deduplicates repeated last name', () => {
      expect(extractPayerName({}, { fname: 'رامین', lname: 'فیروز' })).toBe(
        'رامین فیروز',
      );
      expect(
        extractPayerName({}, { firstName: 'نازنین', lastName: 'احمدی' }),
      ).toBe('نازنین احمدی');
      expect(extractPayerName({}, { name: 'امیر', family: 'کاظمی' })).toBe(
        'امیر کاظمی',
      );
      expect(extractPayerName({}, { name: 'فقط نام' })).toBe('فقط نام');
      expect(
        extractPayerName({}, { name: 'علی رضایی', lastName: 'رضایی' }),
      ).toBe('علی رضایی');
    });

    it('falls back to form.body labels while excluding non-person name fields', () => {
      const form = {
        body: [
          { name: 'username', label: 'نام کاربری', type: 'text' },
          { name: 'company_title', label: 'نام شرکت', type: 'text' },
          { name: 'address', label: 'آدرس کامل', type: 'text' },
          { name: 'custom_person', label: 'نام خریدار', type: 'text' },
          { name: 'custom_surname', label: 'نام خانوادگی', type: 'text' },
        ],
      };

      expect(
        extractPayerName(form, {
          username: 'user123',
          company_title: 'شرکت الف',
          address: 'تهران',
          custom_person: 'حسین',
          custom_surname: 'نوری',
        }),
      ).toBe('حسین نوری');

      expect(
        extractPayerName(form, {
          username: 'user123',
          company_title: 'شرکت الف',
          address: 'تهران',
        }),
      ).toBeNull();
    });

    it('returns null for empty or non-object payloads', () => {
      expect(extractPayerName({}, null)).toBeNull();
      expect(extractPayerName({}, undefined)).toBeNull();
      expect(extractPayerName({}, [])).toBeNull();
      expect(extractPayerName({}, { fullName: '   ' })).toBeNull();
    });
  });

  describe('extractPayerMobile', () => {
    it('extracts phone numbers using otpField, known fields, and tel type', () => {
      expect(
        extractPayerMobile(
          {
            otpField: 'contact_num',
            body: [{ name: 'contact_num', type: 'text' }],
          },
          { contact_num: '۰۹۱۲-۳۴۵ ۶۷۸۹' },
        ),
      ).toEqual({
        display: '09123456789',
        canonical: '09123456789',
        normalized: '09123456789',
      });

      expect(extractPayerMobile({}, { mobile: '+98 935 882 9048' })).toEqual({
        display: '09358829048',
        canonical: '09358829048',
        normalized: '+989358829048',
      });

      expect(
        extractPayerMobile(
          { body: [{ name: 'user_tel', type: 'tel' }] },
          { user_tel: '00989121112233' },
        ),
      ).toEqual({
        display: '09121112233',
        canonical: '09121112233',
        normalized: '00989121112233',
      });
    });

    it('falls back to extra mobile keys and Persian labels', () => {
      expect(
        extractPayerMobile({}, { cell_phone: '9129998877' })?.display,
      ).toBe('09129998877');

      expect(
        extractPayerMobile(
          { body: [{ name: 'shomareh', label: 'شماره تماس', type: 'text' }] },
          { shomareh: '۰۹۳۶۱۱۱۲۲۳۳' },
        )?.display,
      ).toBe('09361112233');

      expect(extractPayerInfo({}, { fullName: 'سارا' })).toEqual({
        name: 'سارا',
        mobile: null,
        mobileNormalized: null,
      });
    });
  });

  describe('matchesPayerName', () => {
    it('normalizes Arabic characters, ZWNJ, reversed word order, and spaces', () => {
      expect(matchesPayerName('علی رضایی', 'علي رضايي')).toBe(true);
      expect(matchesPayerName('محمدرضا کریمی', 'محمد رضا كریمی')).toBe(true);
      expect(matchesPayerName('محمد رضا کریمی', 'محمدرضا')).toBe(true);
      expect(matchesPayerName('علی رضایی', 'رضایی علی')).toBe(true);
      expect(matchesPayerName('زهرا\u200Cالسادات موسوی', 'زهرا السادات')).toBe(
        true,
      );
      expect(matchesPayerName('علی رضایی', '')).toBe(true);
      expect(matchesPayerName('علی رضایی', 'حسینی')).toBe(false);
      expect(matchesPayerName(null, 'علی')).toBe(false);
    });
  });

  describe('matchesPayerMobile', () => {
    const payer = { mobile: '09123456789', mobileNormalized: '09123456789' };

    it('matches across Persian digits, international prefixes, formatting, and partial values', () => {
      expect(matchesPayerMobile(payer, '۰۹۱۲۳۴۵۶۷۸۹')).toBe(true);
      expect(matchesPayerMobile(payer, '+989123456789')).toBe(true);
      expect(matchesPayerMobile(payer, '00989123456789')).toBe(true);
      expect(matchesPayerMobile(payer, '989123456789')).toBe(true);
      expect(matchesPayerMobile(payer, '912-345 6789')).toBe(true);
      expect(matchesPayerMobile(payer, '+98912')).toBe(true);
      expect(matchesPayerMobile(payer, '6789')).toBe(true);
      expect(matchesPayerMobile(payer, '')).toBe(true);
      expect(matchesPayerMobile(payer, '09351112233')).toBe(false);
      expect(
        matchesPayerMobile({ mobile: null, mobileNormalized: null }, '0912'),
      ).toBe(false);
    });
  });

  describe('parseJalaliDateBoundary', () => {
    const formatIsoLocalDate = (d: Date | undefined) => {
      if (!d) return '';
      return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    };

    it('converts Jalali dates accurately to Gregorian start/end boundaries', () => {
      const cases: Array<[string, string]> = [
        ['1405/01/01', '2026-03-21'],
        ['1405/02/01', '2026-04-21'],
        ['1405/10/07', '2026-12-28'],
        ['1405/12/29', '2027-03-20'],
        ['1403/12/30', '2025-03-20'],
        ['۱۴۰۵/۱۰/۰۷', '2026-12-28'],
      ];

      for (const [input, expected] of cases) {
        const start = parseJalaliDateBoundary(input, 'start');
        expect(start.invalid).toBeUndefined();
        expect(formatIsoLocalDate(start.date)).toBe(expected);
        expect(start.date?.getHours()).toBe(0);
        expect(start.date?.getMinutes()).toBe(0);
        expect(start.date?.getSeconds()).toBe(0);
        expect(start.date?.getMilliseconds()).toBe(0);

        const end = parseJalaliDateBoundary(input, 'end');
        expect(end.invalid).toBeUndefined();
        expect(formatIsoLocalDate(end.date)).toBe(expected);
        expect(end.date?.getHours()).toBe(23);
        expect(end.date?.getMinutes()).toBe(59);
        expect(end.date?.getSeconds()).toBe(59);
        expect(end.date?.getMilliseconds()).toBe(999);
      }
    });

    it('returns empty object for blank input and invalid flag for bad Jalali dates', () => {
      expect(parseJalaliDateBoundary('', 'start')).toEqual({});
      expect(parseJalaliDateBoundary('   ', 'end')).toEqual({});
      expect(parseJalaliDateBoundary('1405/12/30', 'start')).toEqual({
        invalid: true,
      });
      expect(parseJalaliDateBoundary('1405/07/31', 'start')).toEqual({
        invalid: true,
      });
      expect(parseJalaliDateBoundary('abc', 'start')).toEqual({
        invalid: true,
      });
    });
  });

  describe('formatPaymentJalaliDate', () => {
    it('formats valid Date to 1-based Jalali month and returns empty string for null', () => {
      expect(formatPaymentJalaliDate(new Date(2026, 11, 28, 14, 5, 0))).toBe(
        '1405/10/07 14:05',
      );
      expect(formatPaymentJalaliDate(null)).toBe('');
      expect(formatPaymentJalaliDate(undefined)).toBe('');
    });
  });

  describe('parsePositiveIntFilter', () => {
    it('parses hashes, Persian digits, commas, and enforces bounds', () => {
      expect(parsePositiveIntFilter('')).toEqual({});
      expect(parsePositiveIntFilter('#105', { stripHash: true })).toEqual({
        value: 105,
      });
      expect(parsePositiveIntFilter('۱۰۵')).toEqual({ value: 105 });
      expect(parsePositiveIntFilter('250,000', { stripCommas: true })).toEqual({
        value: 250000,
      });
      expect(parsePositiveIntFilter('0', { allowZero: true })).toEqual({
        value: 0,
      });
      expect(parsePositiveIntFilter('0')).toEqual({ invalid: true });
      expect(parsePositiveIntFilter('-5')).toEqual({ invalid: true });
      expect(parsePositiveIntFilter('abc')).toEqual({ invalid: true });
      expect(parsePositiveIntFilter('999999999999')).toEqual({ invalid: true });
    });
  });
});
