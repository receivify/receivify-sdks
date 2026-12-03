import test from 'node:test';
import assert from 'node:assert/strict';

import { Receivify } from '../src/index.js';
import { constantFetch, pathOf, queryOf } from './helpers.js';

const URL_BASE = 'https://receivify.io';
const KEY = 'rcv_live_supersecretkeyvalue';

function client(fetchImpl) {
  return new Receivify(URL_BASE, KEY, { fetch: fetchImpl, sleep: async () => {} });
}

const BATCH = {
  id: 'acfb218e-04fa-4633-9b3e-d12e16f46037',
  asset: 'usdc',
  reference: 'payroll-2026-10',
  status: 'pending',
  status_reason: null,
  funding_address: '0xF72cD53c4511eCD4d508fA8a2a439BA86A8a4283',
  funding_required: '5000000',
  funding_required_decimal: '5',
  funding_gas_required: '120000000000000',
  funded_at: null,
  funding_expires_at: '2026-11-05T12:00:00.000Z',
  chain: 'base',
  txid: null,
  count: 2,
  total: '5000000',
  total_decimal: '5',
  tally: { pending: 2 },
  items: [
    { id: 'i1', address: '0xC4A78Ef5dC8dDC269A8193D5E9771bB6Cc3245Ea', chain: 'base', amount: '2000000', amount_decimal: '2', reference: 'alice', status: 'pending', txid: null, error: null },
    { id: 'i2', address: '0x103F14b5223A81C62Dc84B53F0c3BF9993c7637d', chain: 'base', amount: '3000000', amount_decimal: '3', reference: 'bob', status: 'pending', txid: null, error: null },
  ],
  created_at: '2026-10-22T12:00:00.000Z',
  updated_at: null,
};

const PARAMS = {
  asset: 'usdc',
  chain: 'base',
  reference: 'payroll-2026-10',
  items: [
    { address: BATCH.items[0].address, amount: '2', reference: 'alice' },
    { address: BATCH.items[1].address, amount: '3', reference: 'bob' },
  ],
};

test('createPayoutBatch POSTs the batch, forwards a caller Idempotency-Key, no dry_run', async () => {
  const f = constantFetch({ status: 201, body: BATCH });
  const batch = await client(f).createPayoutBatch(PARAMS, { idempotencyKey: 'payroll-2026-10-try-1' });
  const call = f.only();
  assert.equal(call.method, 'POST');
  assert.equal(pathOf(call.url), '/api/v1/payouts/batch');
  assert.deepEqual(queryOf(call.url), {});
  assert.deepEqual(call.json, PARAMS);
  assert.equal(call.headers['idempotency-key'], 'payroll-2026-10-try-1');
  assert.equal(batch.funding_address, BATCH.funding_address);
  assert.equal(batch.items.length, 2);
});

test('createPayoutBatch { dryRun: true } sends ?dry_run=1 and never leaks dryRun into the body', async () => {
  const f = constantFetch({ status: 200, body: BATCH });
  await client(f).createPayoutBatch(PARAMS, { dryRun: true });
  const call = f.only();
  assert.deepEqual(queryOf(call.url), { dry_run: '1' });
  assert.equal(call.json.dryRun, undefined);
  assert.equal(call.json.dry_run, undefined);
});

test('listPayoutBatches sends only limit/cursor; listPayoutBatchChains is a plain GET', async () => {
  const f = constantFetch({ status: 200, body: { data: [BATCH], has_more: false, next_cursor: null } });
  const c = client(f);
  await c.listPayoutBatches({ limit: 10, cursor: 'abc', status: 'ignored' });
  assert.equal(pathOf(f.calls[0].url), '/api/v1/payouts/batch');
  assert.deepEqual(queryOf(f.calls[0].url), { limit: '10', cursor: 'abc' });
  await c.listPayoutBatchChains();
  assert.equal(pathOf(f.calls[1].url), '/api/v1/payouts/batch/chains');
  assert.equal(f.calls[1].method, 'GET');
});

test('payoutBatches() auto-paginates', async () => {
  let n = 0;
  const pages = [
    { data: [BATCH], has_more: true, next_cursor: 'p2' },
    { data: [{ ...BATCH, id: 'second' }], has_more: false, next_cursor: null },
  ];
  const f = constantFetch(null);
  const fetchImpl = async (url, init) => { await f(url, init); return { status: 200, ok: true, headers: new Headers(), text: async () => JSON.stringify(pages[n++]) }; };
  const ids = [];
  for await (const b of client(fetchImpl).payoutBatches()) ids.push(b.id);
  assert.deepEqual(ids, [BATCH.id, 'second']);
  assert.equal(queryOf(f.calls[1].url).cursor, 'p2');
});

test('estimateNetworkFees is public (no Authorization) and passes only its filters', async () => {
  const f = constantFetch({ status: 200, body: { data: [], has_more: false, next_cursor: null } });
  await client(f).estimateNetworkFees({ chain: 'base', asset: 'usdc', bogus: 'x' });
  const call = f.only();
  assert.equal(pathOf(call.url), '/api/v1/fees/estimate');
  assert.deepEqual(queryOf(call.url), { chain: 'base', asset: 'usdc' });
  assert.equal(call.headers.authorization, undefined);
});

test('getPayoutStatus / getAccount / getFeeTier hit their read-only endpoints with the key', async () => {
  const f = constantFetch({ status: 200, body: {} });
  const c = client(f);
  await c.getPayoutStatus();
  await c.getAccount();
  await c.getFeeTier();
  assert.deepEqual(f.calls.map((x) => [x.method, pathOf(x.url)]), [
    ['GET', '/api/v1/payout-status'],
    ['GET', '/api/v1/account'],
    ['GET', '/api/v1/fees/tier'],
  ]);
  for (const x of f.calls) assert.equal(x.headers.authorization, `Bearer ${KEY}`);
});
