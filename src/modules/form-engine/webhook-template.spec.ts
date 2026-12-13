import {
  buildWebhookContext,
  renderWebhookBody,
  renderWebhookHeaders,
  renderWebhookUrl,
  validateJsonBodyTemplate,
} from './webhook-template';

describe('webhook-template', () => {
  const form = {
    key: 'crm_order',
    title: 'CRM Order Form',
    slug: 'crm-order',
    sendUtmToWebhook: true,
  };

  it('renders the exact CRM JSON payload with numeric sku, quantity, Rial total_discount, city_id, and invoice_id', () => {
    const crmTemplate = `{
  "products": [
    {
      "price_id": $product_sku$,
      "quantity": $quantity$
    }
  ],
  "shipping_info": {
    "cost": 0
  },
  "discount_value": 0,
  "discount_details": {
    "products": $discount_products_toRial_json$
  },
  "city_id": $city_id$,
  "fname": "$fname$",
  "lname": "$lname$",
  "tel": "$mobile$",
  "force_posting": "no",
  "description": "invoice_id : $invoice_id$",
  "mobile": "$mobile$",
  "paid": "$payment_paid$",
  "gender": "$gender$",
  "address": "$address$",
  "postal_code": "$postal_code$",
  "gateway_name": "sikaap_com"
}`;

    const ctx = buildWebhookContext(form, {
      id: 'sub-1',
      createdAt: new Date('2026-12-13T10:00:00.000Z'),
      payload: {
        city_id: '1243',
        fname: 'رامین',
        lname: 'فیروز',
        mobile: '09358829048',
        gender: 'female',
        address: 'test',
        postal_code: '1234567890',
        quantity: '2',
      },
      payment: {
        id: 'pay-1',
        invoiceNumber: 9999,
        productId: 'prod-1',
        quantity: 2,
        unitPrice: 500000,
        unitSpecialPrice: 275000,
        amount: 550000,
        status: 'COMPLETED',
        refId: '101202',
        verifiedAt: new Date('2026-12-13T10:01:00.000Z'),
        settledAt: new Date('2026-12-13T10:02:00.000Z'),
        product: {
          id: 'prod-1',
          title: 'Package A',
          sku: '490',
          price: 500000,
          specialPrice: 275000,
        },
      },
    });

    const rendered = JSON.parse(renderWebhookBody(crmTemplate, ctx, true));
    expect(rendered).toEqual({
      products: [
        {
          price_id: 490,
          quantity: 2,
        },
      ],
      shipping_info: {
        cost: 0,
      },
      discount_value: 0,
      discount_details: {
        products: [
          {
            price_id: 490,
            total_discount: 4500000,
          },
        ],
      },
      city_id: 1243,
      fname: 'رامین',
      lname: 'فیروز',
      tel: '09358829048',
      force_posting: 'no',
      description: 'invoice_id : 9999',
      mobile: '09358829048',
      paid: 'yes',
      gender: 'female',
      address: 'test',
      postal_code: '1234567890',
      gateway_name: 'sikaap_com',
    });
  });

  it('produces empty discount_details.products when product has no specialPrice', () => {
    const ctx = buildWebhookContext(form, {
      id: 'sub-2',
      createdAt: new Date('2026-12-13T10:00:00.000Z'),
      payload: {
        city_id: '1243',
      },
      payment: {
        id: 'pay-2',
        invoiceNumber: 1002,
        productId: 'prod-2',
        quantity: 3,
        unitPrice: 100000,
        unitSpecialPrice: null,
        amount: 300000,
        status: 'COMPLETED',
        refId: '9988',
        verifiedAt: new Date(),
        settledAt: new Date(),
        product: {
          id: 'prod-2',
          title: 'Regular Item',
          sku: '401',
          price: 100000,
          specialPrice: null,
        },
      },
    });

    const template =
      '{"products":$order_products_json$,"discount_details":{"products":$discount_products_toRial_json$},"total_discount_rial":$total_discount_toRial$}';
    expect(JSON.parse(renderWebhookBody(template, ctx, true))).toEqual({
      products: [{ price_id: 401, quantity: 3 }],
      discount_details: { products: [] },
      total_discount_rial: 0,
    });
  });

  it('handles string SKU even when unquoted in JSON template', () => {
    const ctx = buildWebhookContext(form, {
      id: 'sub-3',
      createdAt: new Date(),
      payload: {},
      payment: {
        id: 'pay-3',
        invoiceNumber: 55,
        productId: 'prod-3',
        quantity: 1,
        unitPrice: 200000,
        unitSpecialPrice: 150000,
        amount: 150000,
        status: 'COMPLETED',
        refId: '44',
        verifiedAt: new Date(),
        settledAt: new Date(),
        product: {
          id: 'prod-3',
          title: 'String SKU Item',
          sku: 'SKU-ABC',
          price: 200000,
          specialPrice: 150000,
        },
      },
    });

    const template =
      '{"products":[{"price_id":$product_sku$,"quantity":$quantity$}],"discount_details":{"products":$discount_products_toRial_json$}}';
    expect(JSON.parse(renderWebhookBody(template, ctx, true))).toEqual({
      products: [{ price_id: 'SKU-ABC', quantity: 1 }],
      discount_details: {
        products: [{ price_id: 'SKU-ABC', total_discount: 500000 }],
      },
    });
  });

  it('supports toRial, _toRial, toNumber, toString, and variables across URL, headers, and body while preserving leading zeros and escaping quotes', () => {
    const ctx = buildWebhookContext(form, {
      id: 'sub-4',
      createdAt: new Date('2026-12-13T10:00:00.000Z'),
      payload: {
        city_id: '۱۲۴۳',
        mobile: '09358829048',
        custom_fee: '1500',
        address: 'خیابان "آزادی"\nپلاک ۱۲',
        utm_source: 'instagram',
      },
      payment: {
        id: 'pay-4',
        invoiceNumber: 77,
        productId: 'prod-4',
        quantity: 2,
        unitPrice: 100000,
        unitSpecialPrice: 80000,
        amount: 160000,
        status: 'COMPLETED',
        refId: '555',
        verifiedAt: new Date(),
        settledAt: new Date(),
        product: {
          id: 'prod-4',
          title: 'Item',
          sku: '0042',
          price: 100000,
          specialPrice: 80000,
        },
      },
    });

    const url = renderWebhookUrl(
      'https://crm.example.com/orders?inv=$invoice_id$&amount=toRial($payment_amount$)&disc=$total_discount_toRial$',
      ctx,
    );
    expect(url).toBe(
      'https://crm.example.com/orders?inv=77&amount=1600000&disc=400000&utm_source=instagram',
    );

    const headers = renderWebhookHeaders(
      {
        Authorization: 'Bearer token-$form_key$',
        'X-Amount-Rial': 'toRial($payment_amount$)',
        'X-Custom': '$custom_fee_toRial$',
        'X-Unsafe': 'abc\r\nInjected: 1',
      },
      ctx,
    );
    expect(headers).toEqual({
      Authorization: 'Bearer token-crm_order',
      'X-Amount-Rial': '1600000',
      'X-Custom': '15000',
      'X-Unsafe': 'abcInjected: 1',
    });

    const body = JSON.parse(
      renderWebhookBody(
        '{"sku":$product_sku$,"city":$city_id$,"mobile":$mobile$,"amount_rial":toRial($payment_amount$),"disc_rial":toRial({total_discount}),"fee_rial":$custom_fee_toRial$,"str_inv":toString($invoice_id$),"address":"$address$"}',
        ctx,
        true,
      ),
    );
    expect(body).toEqual({
      sku: '0042',
      city: 1243,
      mobile: '09358829048',
      amount_rial: 1600000,
      disc_rial: 400000,
      fee_rial: 15000,
      str_inv: '77',
      address: 'خیابان "آزادی"\nپلاک ۱۲',
    });
  });

  it('rejects malformed JSON body templates during config validation', () => {
    expect(() =>
      validateJsonBodyTemplate('{"fname": "$fname$", "bad": }'),
    ).toThrow();
    expect(() =>
      validateJsonBodyTemplate(
        '{"products":[{"price_id":$product_sku$,"quantity":$quantity$}],"city_id":$city_id$}',
      ),
    ).not.toThrow();
  });
});
