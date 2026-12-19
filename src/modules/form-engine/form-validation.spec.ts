import { BadRequestException } from '@nestjs/common';
import {
  parseOrderQuantity,
  validateAndNormalizePayload,
  validateFormDefinition,
} from './form-validation';

describe('form-validation', () => {
  const crmFields = [
    { name: 'fname', type: 'text', label: 'نام', required: true },
    { name: 'lname', type: 'text', label: 'نام خانوادگی', required: true },
    {
      name: 'mobile',
      type: 'tel',
      label: 'موبایل',
      required: true,
      pattern: '^09[0-9]{9}$',
    },
    { name: 'city_id', type: 'number', label: 'شهر', required: true, min: 1 },
    {
      name: 'gender',
      type: 'select',
      label: 'جنسیت',
      required: true,
      options: [
        { value: 'female', label: 'زن' },
        { value: 'male', label: 'مرد' },
      ],
    },
    {
      name: 'address',
      type: 'textarea',
      label: 'آدرس',
      required: true,
      minLength: 3,
      maxLength: 200,
    },
    {
      name: 'postal_code',
      type: 'text',
      label: 'کد پستی',
      required: true,
      pattern: '^[0-9]{10}$',
    },
  ];

  it('validates attached products (one or multiple) and detects missing webhook fields', () => {
    expect(() =>
      validateFormDefinition({
        body: crmFields,
        paymentEnabled: true,
        productIds: [],
      }),
    ).toThrow(BadRequestException);

    expect(() =>
      validateFormDefinition({
        body: crmFields,
        paymentEnabled: true,
        productIds: ['p1', 'p2'],
        attachedProducts: [{ id: 'p1', sku: '490' }],
      }),
    ).toThrow(/یافت نشد/);

    expect(() =>
      validateFormDefinition({
        body: crmFields,
        paymentEnabled: true,
        productIds: ['p1', 'p2'],
        attachedProducts: [
          { id: 'p1', sku: '490' },
          { id: 'p2', sku: null },
        ],
        webhookUrl: 'https://crm.example.com/orders',
        webhookMethod: 'POST',
        webhookBodyTemplate: '{"sku":$product_sku$}',
      }),
    ).toThrow(/SKU/);

    expect(() =>
      validateFormDefinition({
        body: crmFields,
        paymentEnabled: true,
        productIds: ['p1', 'p2'],
        attachedProducts: [
          { id: 'p1', sku: '490' },
          { id: 'p2', sku: '491' },
        ],
        webhookUrl: 'https://crm.example.com/orders?inv=$invoice_id$',
        webhookMethod: 'POST',
        webhookBodyTemplate:
          '{"products":[{"price_id":$product_sku$,"quantity":$quantity$}],"city_id":$city_id$,"postal_code":"$postal_code$"}',
      }),
    ).not.toThrow();

    expect(() =>
      validateFormDefinition({
        body: crmFields.filter((f) => f.name !== 'postal_code'),
        paymentEnabled: true,
        productIds: ['p1'],
        attachedProduct: { id: 'p1', sku: '490' },
        webhookUrl: 'https://crm.example.com/orders',
        webhookMethod: 'POST',
        webhookBodyTemplate:
          '{"postal_code":"$postal_code$","fname":"$fname$"}',
      }),
    ).toThrow(/postal_code/);

    expect(() =>
      validateFormDefinition({
        body: crmFields,
        paymentEnabled: false,
        productIds: [],
        webhookUrl: 'https://crm.example.com/orders',
        webhookMethod: 'POST',
        webhookBodyTemplate: '{"sku":$product_sku$}',
      }),
    ).toThrow(/پرداخت آنلاین فرم غیرفعال/);

    expect(() =>
      validateFormDefinition({
        body: crmFields,
        paymentEnabled: true,
        productIds: ['p1'],
        attachedProduct: { id: 'p1', sku: null },
        webhookUrl: 'https://crm.example.com/orders',
        webhookMethod: 'POST',
        webhookBodyTemplate: '{"sku":$product_sku$}',
      }),
    ).toThrow(/SKU/);

    expect(() =>
      validateFormDefinition({
        body: crmFields,
        paymentEnabled: true,
        productIds: ['p1'],
        attachedProduct: { id: 'p1', sku: '490' },
        webhookUrl: 'https://crm.example.com/orders?inv=$invoice_id$',
        webhookMethod: 'POST',
        webhookHeaders: { 'X-Amount': 'toRial($payment_amount$)' },
        webhookBodyTemplate:
          '{"products":[{"price_id":$product_sku$,"quantity":$quantity$}],"city_id":$city_id$,"postal_code":"$postal_code$"}',
      }),
    ).not.toThrow();
  });

  it('normalizes Persian/Arabic digits and validates required, pattern, select, and number fields', () => {
    const normalized = validateAndNormalizePayload(crmFields, {
      fname: ' رامین ',
      lname: 'فیروز',
      mobile: '۰۹۳۵۸۸۲۹۰۴۸',
      city_id: '۱۲۴۳',
      gender: 'female',
      address: 'تهران، خیابان آزادی',
      postal_code: '۱۲۳۴۵۶۷۸۹۰',
    });

    expect(normalized).toEqual({
      fname: 'رامین',
      lname: 'فیروز',
      mobile: '09358829048',
      city_id: '1243',
      gender: 'female',
      address: 'تهران، خیابان آزادی',
      postal_code: '1234567890',
    });

    expect(() =>
      validateAndNormalizePayload(crmFields, {
        fname: '   ',
        lname: 'فیروز',
        mobile: '09358829048',
        city_id: '1243',
        gender: 'female',
        address: 'test',
        postal_code: '1234567890',
      }),
    ).toThrow(BadRequestException);

    expect(() =>
      validateAndNormalizePayload(crmFields, {
        fname: 'رامین',
        lname: 'فیروز',
        mobile: '09358829048',
        city_id: '1243',
        gender: 'invalid_option',
        address: 'test',
        postal_code: '1234567890',
      }),
    ).toThrow(BadRequestException);

    expect(() =>
      validateAndNormalizePayload(crmFields, {
        fname: 'رامین',
        lname: 'فیروز',
        mobile: '09358829048',
        city_id: '1243',
        gender: 'female',
        address: 'test',
        postal_code: '123',
      }),
    ).toThrow(BadRequestException);
  });

  it('validates order quantity properly', () => {
    expect(parseOrderQuantity(undefined)).toBe(1);
    expect(parseOrderQuantity('')).toBe(1);
    expect(parseOrderQuantity('۲')).toBe(2);
    expect(parseOrderQuantity(5)).toBe(5);
    expect(() => parseOrderQuantity(0)).toThrow(BadRequestException);
    expect(() => parseOrderQuantity(-2)).toThrow(BadRequestException);
    expect(() => parseOrderQuantity('1.5')).toThrow(BadRequestException);
    expect(() => parseOrderQuantity('abc')).toThrow(BadRequestException);
  });

  it('validates abandoned cart webhook configuration requirements', () => {
    expect(() =>
      validateFormDefinition({
        body: crmFields,
        paymentEnabled: true,
        productIds: ['p1'],
        attachedProducts: [{ id: 'p1', sku: '490' }],
        abandonedCartEnabled: true,
        abandonedWebhookUrl: '',
      }),
    ).toThrow(/آدرس وب‌هوک/);

    expect(() =>
      validateFormDefinition({
        body: crmFields.filter((f) => f.name !== 'mobile'),
        otpField: 'mobile',
        paymentEnabled: true,
        productIds: ['p1'],
        attachedProducts: [{ id: 'p1', sku: '490' }],
        abandonedCartEnabled: true,
        abandonedWebhookUrl: 'https://crm.example.com/abandoned',
      }),
    ).toThrow(/شماره موبایل/);

    expect(() =>
      validateFormDefinition({
        body: crmFields.filter((f) => f.name !== 'postal_code'),
        paymentEnabled: true,
        productIds: ['p1'],
        attachedProducts: [{ id: 'p1', sku: '490' }],
        abandonedCartEnabled: true,
        abandonedWebhookUrl: 'https://crm.example.com/abandoned',
        abandonedWebhookMethod: 'POST',
        abandonedWebhookBodyTemplate:
          '{"mobile":"$mobile$","postal_code":"$postal_code$"}',
      }),
    ).toThrow(/postal_code/);

    expect(() =>
      validateFormDefinition({
        body: crmFields,
        paymentEnabled: true,
        productIds: ['p1'],
        attachedProducts: [{ id: 'p1', sku: '490' }],
        abandonedCartEnabled: true,
        abandonedWebhookUrl: 'https://crm.example.com/abandoned',
        abandonedWebhookMethod: 'POST',
        abandonedWebhookBodyTemplate:
          '{"event":"$webhook_event$","mobile":"$mobile$","paid":"$payment_paid$","error":"$payment_error$","products":$order_products_json$}',
      }),
    ).not.toThrow();
  });
});
