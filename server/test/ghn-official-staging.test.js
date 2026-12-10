'use strict';

const assert = require('node:assert/strict');
const http = require('node:http');
const test = require('node:test');
const { verifyGhnConnection } = require('../providers/shipping');
const { mergeCredentialUpdates } = require('../providers/credentials');

test('GHN verification follows the official staging province API with Token and integer ShopId', async (t) => {
  let requestCount = 0;
  const server = http.createServer((req, res) => {
    requestCount += 1;
    assert.equal(req.method, 'GET');
    assert.equal(req.url, '/shiip/public-api/v3/master-data/province/all?offset=0&limit=200');
    assert.equal(req.headers.token, 'staging-token-fixture');
    assert.equal(req.headers.shopid, '6790898');
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ code: 200, message: 'Success', data: [{ _id: 1000001, name: 'Hồ Chí Minh' }] }));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));

  const result = await verifyGhnConnection({
    NODE_ENV: 'test',
    GHN_TOKEN: 'staging-token-fixture',
    GHN_SHOP_ID: '6790898',
    GHN_SANDBOX: 'true',
    GHN_ENDPOINT: `http://127.0.0.1:${server.address().port}/shiip/public-api/v2/shipping-order/create`,
  });

  assert.equal(result.ok, true);
  assert.equal(result.shopId, '6790898');
  assert.equal(result.provinceCount, 1);
  assert.equal(requestCount, 1);
  assert.equal(JSON.stringify(result).includes('staging-token-fixture'), false);
});

test('GHN rejects malformed Shop IDs and environment flags before storing them', async () => {
  const result = await verifyGhnConnection({ GHN_TOKEN: 'token', GHN_SHOP_ID: '5630710x' });
  assert.equal(result.code, 'ghn_shop_invalid');
  assert.throws(() => mergeCredentialUpdates({}, { GHN_SHOP_ID: '5630710x' }), /Shop ID GHN phải là số nguyên/);
  assert.throws(() => mergeCredentialUpdates({}, { GHN_SANDBOX: 'sandbox' }), /Môi trường GHN chỉ nhận true/);
});
