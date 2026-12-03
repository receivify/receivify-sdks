//! Live smoke test for the Receivify Rust SDK. Talks to a REAL server and creates ONE real
//! invoice (USDT on Polygon, 1.00 USD), then cancels it.
//!
//! ```sh
//! RECEIVIFY_URL=https://receivify.io RECEIVIFY_API_KEY=rcv_live_... cargo run --example live_smoke
//! ```
//!
//! Config comes ONLY from the environment. The API key is never printed, logged or written.
//! Exit code 0 = every step passed; 1 = a step failed (the failing step is printed).

use std::collections::hash_map::DefaultHasher;
use std::hash::{Hash, Hasher};
use std::process::ExitCode;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use hmac::{Hmac, Mac};
use receivify::webhooks::{self, VerifyOptions, WebhookError, SIGNATURE_HEADER};
use receivify::{Client, CreateInvoice, Error, Invoice, InvoiceStatus, ListParams, RequestOptions};
use sha2::Sha256;

const LANG: &str = "rust";
const ASSET: &str = "usdt";
const CHAIN: &str = "polygon";
const AMOUNT_FIAT: &str = "1.00";
const CURRENCY: &str = "USD";
const BTCPAY_COINS: [&str; 6] = ["btc", "ltc", "doge", "xmr", "bch", "zec"];

enum Fail {
    Sdk(Error),
    Assert(String),
}

impl From<Error> for Fail {
    fn from(e: Error) -> Self {
        Fail::Sdk(e)
    }
}

fn describe(f: &Fail) -> String {
    match f {
        Fail::Assert(m) => format!("assertion failed: {m}"),
        Fail::Sdk(e) => match e.as_api() {
            Some(api) => {
                let code = if api.raw_code.is_empty() {
                    "(no code)"
                } else {
                    api.raw_code.as_str()
                };
                format!("API error {} (HTTP {}): {}", code, api.status, api.detail)
            }
            None => e.to_string(),
        },
    }
}

fn check(cond: bool, what: impl Into<String>) -> Result<(), Fail> {
    if cond {
        Ok(())
    } else {
        Err(Fail::Assert(what.into()))
    }
}

/// Independent implementation of the documented scheme: HMAC-SHA256(secret, "<t>.<rawBody>").
fn sign(body: &[u8], t: i64, secret: &str) -> String {
    let mut mac = Hmac::<Sha256>::new_from_slice(secret.as_bytes()).expect("any key length");
    mac.update(format!("{t}.").as_bytes());
    mac.update(body);
    let hex: String = mac
        .finalize()
        .into_bytes()
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect();
    format!("t={t},v1={hex}")
}

/// A throwaway secret; it never leaves this process, so std-only randomness is enough.
fn throwaway_secret() -> String {
    let mut out = String::from("whsec_smoke_");
    for i in 0..2u64 {
        let mut h = DefaultHasher::new();
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos()
            .hash(&mut h);
        std::process::id().hash(&mut h);
        i.hash(&mut h);
        out.push_str(&format!("{:016x}", h.finish()));
    }
    out
}

fn iso(unix: i64) -> String {
    // Civil-from-days (Howard Hinnant), UTC, millisecond precision fixed at .000.
    let days = unix.div_euclid(86_400);
    let secs = unix.rem_euclid(86_400);
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = yoe + era * 400 + if m <= 2 { 1 } else { 0 };
    format!(
        "{y:04}-{m:02}-{d:02}T{:02}:{:02}:{:02}.000Z",
        secs / 3600,
        secs % 3600 / 60,
        secs % 60
    )
}

fn log(msg: impl AsRef<str>) {
    println!("[{LANG}] {}", msg.as_ref());
}

fn run(
    client: &Client,
    step: &mut &'static str,
    created: &mut Option<Invoice>,
    cancelled: &mut bool,
) -> Result<(), Fail> {
    // 1. read-only
    *step = "1 read-only (list_tickers)";
    let tickers = client.list_tickers()?;
    let listed = tickers.data.iter().any(|t| {
        t.ticker == format!("{ASSET}_{CHAIN}")
            || (t.ticker.starts_with(ASSET) && t.chain.as_deref() == Some(CHAIN))
    });
    log(format!(
        "step 1 ok: GET /api/v1/tickers -> {} tickers ({ASSET} on {CHAIN} listed: {})",
        tickers.data.len(),
        if listed { "yes" } else { "no" }
    ));

    // 2. create one invoice
    *step = "2 create invoice";
    let unix = webhooks::now_unix();
    let reference = format!("sdk-smoke-{LANG}-{unix}");
    let mut metadata = receivify::JsonObject::new();
    metadata.insert("sdk_smoke".into(), LANG.into());
    let invoice = client.create_invoice(
        &CreateInvoice {
            asset: Some(ASSET.into()),
            chain: Some(CHAIN.into()),
            amount_fiat: Some(AMOUNT_FIAT.into()),
            currency: Some(CURRENCY.into()),
            reference: Some(reference.clone()),
            metadata: Some(metadata),
            ..Default::default()
        },
        Some(&RequestOptions::idempotency_key(format!(
            "{reference}-create"
        ))),
    )?;
    *created = Some(invoice.clone());
    check(!invoice.id.is_empty(), "invoice.id present")?;
    check(
        !BTCPAY_COINS.contains(&invoice.asset.as_str()),
        "invoice is not a BTCPay coin",
    )?;
    check(
        invoice.asset == ASSET,
        format!("invoice.asset == {ASSET} (got {})", invoice.asset),
    )?;
    check(
        invoice.chain.as_deref() == Some(CHAIN),
        format!("invoice.chain == {CHAIN} (got {:?})", invoice.chain),
    )?;
    check(
        invoice.reference.as_deref() == Some(reference.as_str()),
        format!(
            "invoice.reference == {reference} (got {:?})",
            invoice.reference
        ),
    )?;
    check(
        invoice.fiat_currency.as_deref() == Some(CURRENCY),
        format!(
            "fiat_currency == {CURRENCY} (got {:?})",
            invoice.fiat_currency
        ),
    )?;
    check(
        invoice.amount_fiat.as_deref() == Some(AMOUNT_FIAT),
        format!(
            "amount_fiat == {AMOUNT_FIAT} (got {:?})",
            invoice.amount_fiat
        ),
    )?;
    check(
        !invoice.amount_expected.is_empty()
            && invoice.amount_expected.bytes().all(|b| b.is_ascii_digit())
            && !invoice.amount_expected.trim_start_matches('0').is_empty(),
        format!(
            "amount_expected is a positive base-unit string (got {:?})",
            invoice.amount_expected
        ),
    )?;
    check(
        invoice.status == InvoiceStatus::Pending,
        format!("status == pending (got {})", invoice.status),
    )?;
    check(!invoice.address.is_empty(), "address present")?;
    check(!invoice.checkout_url.is_empty(), "checkout_url present")?;
    log(format!("step 2 ok: created invoice reference={reference}"));
    log(format!("  id={}", invoice.id));
    log(format!("  address={}", invoice.address));
    log(format!(
        "  amount={} {} on {} ({} base units, {} {})",
        invoice.amount_decimal.as_deref().unwrap_or("?"),
        invoice.asset,
        invoice.chain.as_deref().unwrap_or("?"),
        invoice.amount_expected,
        invoice.amount_fiat.as_deref().unwrap_or("?"),
        invoice.fiat_currency.as_deref().unwrap_or("?"),
    ));
    log(format!("  checkout_url={}", invoice.checkout_url));

    // 3. fetch + list
    *step = "3 get + list invoice";
    let fetched = client.get_invoice(&invoice.id)?;
    let pairs: [(&str, String, String); 10] = [
        ("id", fetched.id.clone(), invoice.id.clone()),
        (
            "reference",
            format!("{:?}", fetched.reference),
            format!("{:?}", invoice.reference),
        ),
        ("asset", fetched.asset.clone(), invoice.asset.clone()),
        (
            "chain",
            format!("{:?}", fetched.chain),
            format!("{:?}", invoice.chain),
        ),
        ("address", fetched.address.clone(), invoice.address.clone()),
        (
            "amount_expected",
            fetched.amount_expected.clone(),
            invoice.amount_expected.clone(),
        ),
        (
            "amount_fiat",
            format!("{:?}", fetched.amount_fiat),
            format!("{:?}", invoice.amount_fiat),
        ),
        (
            "fiat_currency",
            format!("{:?}", fetched.fiat_currency),
            format!("{:?}", invoice.fiat_currency),
        ),
        (
            "checkout_url",
            fetched.checkout_url.clone(),
            invoice.checkout_url.clone(),
        ),
        (
            "status",
            fetched.status.to_string(),
            invoice.status.to_string(),
        ),
    ];
    for (k, a, b) in pairs.iter() {
        check(
            a == b,
            format!("get_invoice().{k} matches create ({a} vs {b})"),
        )?;
    }
    let mut found = false;
    let mut scanned = 0usize;
    for item in client.invoices(ListParams::new().limit(50)) {
        let inv = item?;
        scanned += 1;
        if inv.id == invoice.id {
            found = true;
            break;
        }
        if scanned >= 500 {
            break;
        }
    }
    check(
        found,
        format!(
            "invoice {} appears in list_invoices (scanned {scanned})",
            invoice.id
        ),
    )?;
    log(format!(
        "step 3 ok: get_invoice fields match; found in list_invoices after {scanned} item(s)"
    ));

    // 4. webhook signature (local throwaway secret, nothing sent anywhere)
    *step = "4 webhook verify";
    let secret = throwaway_secret();
    let now = webhooks::now_unix();
    let body = serde_json::json!({
        "event": "invoice.paid",
        "sequence": 1,
        "created_at": iso(now),
        "data": {
            "id": invoice.id,
            "reference": invoice.reference,
            "status": "paid",
            "amount_expected": invoice.amount_expected,
            "amount_received": invoice.amount_expected,
            "address": invoice.address,
            "paid_at": iso(now),
        }
    })
    .to_string()
    .into_bytes();
    let header = sign(&body, now, &secret);
    let secrets = [secret.as_str()];
    let opts = VerifyOptions::default();
    check(
        webhooks::sign(&body, &secret, now) == header,
        "SDK webhooks::sign matches independent HMAC",
    )?;
    check(
        webhooks::verify(&body, &header, &secrets, opts),
        format!(
            "genuine body verifies ({:?})",
            webhooks::verify_detailed(&body, &header, &secrets, opts)
        ),
    )?;
    let event = webhooks::parse(&body, &header, &secrets, opts);
    check(
        matches!(&event, Ok(ev) if ev.event == "invoice.paid"),
        format!("parse returns the envelope ({:?})", event.as_ref().err()),
    )?;
    let needle = format!("\"amount_received\":\"{}\"", invoice.amount_expected);
    let tampered = String::from_utf8_lossy(&body)
        .replacen(&needle, "\"amount_received\":\"999999999999\"", 1)
        .into_bytes();
    check(tampered != body, "tampered body differs")?;
    check(
        !webhooks::verify(&tampered, &header, &secrets, opts),
        "tampered body is rejected",
    )?;
    check(
        webhooks::verify_detailed(&tampered, &header, &secrets, opts) == Err(WebhookError::NoMatch),
        "tampered reason is no_match",
    )?;
    let wrong = format!("{secret}x");
    check(
        !webhooks::verify(&body, &header, &[wrong.as_str()], opts),
        "wrong secret is rejected",
    )?;
    let stale = sign(&body, now - 3600, &secret);
    check(
        matches!(
            webhooks::verify_detailed(&body, &stale, &secrets, opts),
            Err(WebhookError::StaleTimestamp { .. })
        ),
        "hour-old timestamp is rejected as stale",
    )?;
    log(format!("step 4 ok: {SIGNATURE_HEADER} verified; tampered body, wrong secret and stale timestamp rejected"));

    // 5. cancel
    *step = "5 cancel invoice";
    let c = client.cancel_invoice(&invoice.id)?;
    *cancelled = true;
    check(c.id == invoice.id, "cancel returns the same invoice")?;
    check(
        c.status == InvoiceStatus::Cancelled,
        format!("cancelled status (got {})", c.status),
    )?;
    let after = client.get_invoice(&invoice.id)?;
    check(
        after.status == InvoiceStatus::Cancelled,
        format!(
            "get_invoice after cancel shows cancelled (got {})",
            after.status
        ),
    )?;
    log("step 5 ok: POST /api/v1/invoices/{id}/cancel -> cancelled");
    Ok(())
}

fn main() -> ExitCode {
    let url = std::env::var("RECEIVIFY_URL").unwrap_or_default();
    let api_key = std::env::var("RECEIVIFY_API_KEY").unwrap_or_default();
    if url.is_empty() || api_key.is_empty() {
        eprintln!("[{LANG}] RECEIVIFY_URL and RECEIVIFY_API_KEY must both be set");
        return ExitCode::from(2);
    }
    assert!(
        !BTCPAY_COINS.contains(&ASSET),
        "refusing to use a BTCPay coin"
    );

    let client = match Client::builder(url)
        .api_key(api_key)
        .timeout(Duration::from_secs(30))
        .build()
    {
        Ok(c) => c,
        Err(e) => {
            eprintln!("[{LANG}] FAIL at step setup: {}", describe(&Fail::Sdk(e)));
            return ExitCode::from(1);
        }
    };
    log(format!("target {}", client.base_url()));

    let mut step: &'static str = "setup";
    let mut created: Option<Invoice> = None;
    let mut cancelled = false;
    match run(&client, &mut step, &mut created, &mut cancelled) {
        Ok(()) => {
            log("PASS");
            ExitCode::SUCCESS
        }
        Err(f) => {
            eprintln!("[{LANG}] FAIL at step {step}: {}", describe(&f));
            if let (Some(inv), false) = (&created, cancelled) {
                match client.cancel_invoice(&inv.id) {
                    Ok(_) => eprintln!("[{LANG}] cleanup: cancelled invoice {}", inv.id),
                    Err(e) => eprintln!(
                        "[{LANG}] cleanup: could not cancel {}: {} (it will expire on its own)",
                        inv.id,
                        describe(&Fail::Sdk(e))
                    ),
                }
            }
            ExitCode::from(1)
        }
    }
}
