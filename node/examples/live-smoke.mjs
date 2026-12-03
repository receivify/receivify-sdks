// Live smoke test for the Receivify Node SDK. Talks to a REAL server and creates ONE real
// invoice (USDT on Polygon, 1.00 USD), then cancels it.
//
//   RECEIVIFY_URL=https://receivify.io RECEIVIFY_API_KEY=rcv_live_... node examples/live-smoke.mjs
//
// Config comes ONLY from the environment. The API key is never printed, logged or written.
// Exit code 0 = every step passed; 1 = a step failed (the failing step is printed).

import { createHmac, randomBytes } from 'node:crypto';
import {
  Receivify,
  ReceivifyApiError,
  verifyWebhook,
  describeVerification,
  parseWebhook,
  signWebhook,
  SIGNATURE_HEADER,
} from '../src/index.js';

const LANG = 'node';
const ASSET = 'usdt';
const CHAIN = 'polygon';
const AMOUNT_FIAT = '1.00';
const CURRENCY = 'USD';
const BTCPAY_COINS = ['btc', 'ltc', 'doge', 'xmr', 'bch', 'zec'];

let step = 'setup';
const log = (msg) => console.log(`[${LANG}] ${msg}`);

function check(cond, what) {
  if (!cond) throw new Error(`assertion failed: ${what}`);
}

function describeError(err) {
  if (err instanceof ReceivifyApiError) {
    return `API error ${err.code ?? '(no code)'} (HTTP ${err.status ?? '?'}): ${err.detail ?? err.message}`;
  }
  return err && err.message ? err.message : String(err);
}

async function main() {
  const url = process.env.RECEIVIFY_URL;
  const apiKey = process.env.RECEIVIFY_API_KEY;
  if (!url || !apiKey) {
    console.error(`[${LANG}] RECEIVIFY_URL and RECEIVIFY_API_KEY must both be set`);
    process.exitCode = 2;
    return;
  }
  if (BTCPAY_COINS.includes(ASSET)) throw new Error('refusing to use a BTCPay coin');

  const client = new Receivify(url, apiKey, { timeout: 30_000 });
  log(`target ${client.apiUrl}`);

  let invoice = null;
  let cancelled = false;
  try {
    // 1. read-only
    step = '1 read-only (listTickers)';
    const tickers = await client.listTickers();
    check(Array.isArray(tickers?.data), 'tickers.data is an array');
    check(typeof tickers.has_more === 'boolean', 'tickers.has_more is a boolean');
    const listed = tickers.data.some((t) => t.ticker === `${ASSET}_${CHAIN}` || (t.ticker?.startsWith(ASSET) && t.chain === CHAIN));
    log(`step 1 ok: GET /api/v1/tickers -> ${tickers.data.length} tickers (${ASSET} on ${CHAIN} listed: ${listed ? 'yes' : 'no'})`);

    // 2. create one invoice
    step = '2 create invoice';
    const unix = Math.floor(Date.now() / 1000);
    const reference = `sdk-smoke-${LANG}-${unix}`;
    invoice = await client.createInvoice(
      {
        asset: ASSET,
        chain: CHAIN,
        amount_fiat: AMOUNT_FIAT,
        currency: CURRENCY,
        reference,
        metadata: { sdk_smoke: LANG },
      },
      { idempotencyKey: `${reference}-create` },
    );
    check(typeof invoice?.id === 'string' && invoice.id.length > 0, 'invoice.id present');
    check(!BTCPAY_COINS.includes(invoice.asset), 'invoice is not a BTCPay coin');
    check(invoice.asset === ASSET, `invoice.asset == ${ASSET} (got ${invoice.asset})`);
    check(invoice.chain === CHAIN, `invoice.chain == ${CHAIN} (got ${invoice.chain})`);
    check(invoice.reference === reference, `invoice.reference == ${reference} (got ${invoice.reference})`);
    check(invoice.fiat_currency === CURRENCY, `invoice.fiat_currency == ${CURRENCY} (got ${invoice.fiat_currency})`);
    check(invoice.amount_fiat === AMOUNT_FIAT, `invoice.amount_fiat == ${AMOUNT_FIAT} (got ${invoice.amount_fiat})`);
    check(typeof invoice.amount_expected === 'string' && /^[0-9]+$/.test(invoice.amount_expected) && invoice.amount_expected !== '0', 'amount_expected is a positive base-unit string');
    check(invoice.status === 'pending', `status == pending (got ${invoice.status})`);
    check(typeof invoice.address === 'string' && invoice.address.length > 0, 'address present');
    check(typeof invoice.checkout_url === 'string' && invoice.checkout_url.length > 0, 'checkout_url present');
    log(`step 2 ok: created invoice reference=${reference}`);
    log(`  id=${invoice.id}`);
    log(`  address=${invoice.address}`);
    log(`  amount=${invoice.amount_decimal ?? '?'} ${invoice.asset} on ${invoice.chain} (${invoice.amount_expected} base units, ${invoice.amount_fiat} ${invoice.fiat_currency})`);
    log(`  checkout_url=${invoice.checkout_url}`);

    // 3. fetch + list
    step = '3 get + list invoice';
    const fetched = await client.getInvoice(invoice.id);
    for (const k of ['id', 'reference', 'asset', 'chain', 'address', 'amount_expected', 'amount_fiat', 'fiat_currency', 'checkout_url', 'status']) {
      check(fetched[k] === invoice[k], `getInvoice().${k} matches create (${fetched[k]} vs ${invoice[k]})`);
    }
    let found = false;
    let scanned = 0;
    for await (const inv of client.invoices({ limit: 50 })) {
      scanned += 1;
      if (inv.id === invoice.id) { found = true; break; }
      if (scanned >= 500) break;
    }
    check(found, `invoice ${invoice.id} appears in listInvoices (scanned ${scanned})`);
    log(`step 3 ok: getInvoice fields match; found in listInvoices after ${scanned} item(s)`);

    // 4. webhook signature (local throwaway secret, nothing sent anywhere)
    step = '4 webhook verify';
    const secret = `whsec_smoke_${randomBytes(16).toString('hex')}`;
    const now = Math.floor(Date.now() / 1000);
    const body = JSON.stringify({
      event: 'invoice.paid',
      sequence: 1,
      created_at: new Date(now * 1000).toISOString(),
      data: {
        id: invoice.id,
        reference: invoice.reference,
        status: 'paid',
        amount_expected: invoice.amount_expected,
        amount_received: invoice.amount_expected,
        address: invoice.address,
        paid_at: new Date(now * 1000).toISOString(),
      },
    });
    // Independent implementation of the documented scheme: HMAC-SHA256(secret, "<t>.<rawBody>").
    const sign = (b, t, s) => `t=${t},v1=${createHmac('sha256', s).update(`${t}.${b}`, 'utf8').digest('hex')}`;
    const header = sign(body, now, secret);
    check(signWebhook(body, secret, now) === header, 'SDK signWebhook matches independent HMAC');
    check(verifyWebhook(body, header, [secret]) === true, `genuine body verifies (${describeVerification(body, header, [secret]).reason})`);
    check(client.verifyWebhook(body, header, [secret]) === true, 'client.verifyWebhook accepts genuine body');
    const parsed = parseWebhook(body, header, [secret]);
    check(parsed.event === 'invoice.paid' && parsed.data.id === invoice.id, 'parseWebhook returns the envelope');
    const tampered = body.replace(`"amount_received":"${invoice.amount_expected}"`, '"amount_received":"999999999999"');
    check(tampered !== body, 'tampered body differs');
    check(verifyWebhook(tampered, header, [secret]) === false, 'tampered body is rejected');
    check(describeVerification(tampered, header, [secret]).reason === 'no_match', 'tampered reason is no_match');
    check(verifyWebhook(body, header, [`${secret}x`]) === false, 'wrong secret is rejected');
    const stale = sign(body, now - 3600, secret);
    check(describeVerification(body, stale, [secret]).reason === 'stale_timestamp', 'hour-old timestamp is rejected as stale');
    log(`step 4 ok: ${SIGNATURE_HEADER} verified; tampered body, wrong secret and stale timestamp rejected`);

    // 5. cancel
    step = '5 cancel invoice';
    const c = await client.cancelInvoice(invoice.id);
    cancelled = true;
    check(c.id === invoice.id, 'cancel returns the same invoice');
    check(c.status === 'cancelled', `cancelled status (got ${c.status})`);
    const after = await client.getInvoice(invoice.id);
    check(after.status === 'cancelled', `getInvoice after cancel shows cancelled (got ${after.status})`);
    log('step 5 ok: POST /api/v1/invoices/{id}/cancel -> cancelled');

    log('PASS');
  } catch (err) {
    console.error(`[${LANG}] FAIL at step ${step}: ${describeError(err)}`);
    if (invoice && !cancelled) {
      try {
        await client.cancelInvoice(invoice.id);
        console.error(`[${LANG}] cleanup: cancelled invoice ${invoice.id}`);
      } catch (e) {
        console.error(`[${LANG}] cleanup: could not cancel ${invoice.id}: ${describeError(e)} (it will expire on its own)`);
      }
    }
    // exitCode, not process.exit(): exiting while fetch sockets are closing trips a libuv
    // assertion on Windows (Node 24) and turns exit code 1 into a crash code.
    process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error(`[${LANG}] FAIL at step ${step}: ${describeError(err)}`);
  process.exitCode = 1;
});
