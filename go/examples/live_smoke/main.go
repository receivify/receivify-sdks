// Command live_smoke is a live smoke test for the Receivify Go SDK. It talks to a REAL server
// and creates ONE real invoice (USDT on Polygon, 1.00 USD), then cancels it.
//
//	RECEIVIFY_URL=https://receivify.io RECEIVIFY_API_KEY=rcv_live_... go run ./examples/live_smoke
//
// Config comes ONLY from the environment. The API key is never printed, logged or written.
// Exit code 0 = every step passed; 1 = a step failed (the failing step is printed).
package main

import (
	"context"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"regexp"
	"strconv"
	"strings"
	"time"

	receivify "github.com/receivify/receivify-sdks/go"
)

const (
	lang       = "go"
	asset      = "usdt"
	chain      = "polygon"
	amountFiat = "1.00"
	currency   = "USD"
)

var btcpayCoins = map[string]bool{"btc": true, "ltc": true, "doge": true, "xmr": true, "bch": true, "zec": true}

var baseUnits = regexp.MustCompile(`^[0-9]+$`)

func logf(format string, args ...any) { fmt.Printf("["+lang+"] "+format+"\n", args...) }

type failure struct{ msg string }

func (f failure) Error() string { return f.msg }

func check(cond bool, format string, args ...any) error {
	if !cond {
		return failure{"assertion failed: " + fmt.Sprintf(format, args...)}
	}
	return nil
}

func describe(err error) string {
	var apiErr *receivify.APIError
	if errors.As(err, &apiErr) {
		code := string(apiErr.Code)
		if code == "" {
			code = "(no code)"
		}
		return fmt.Sprintf("API error %s (HTTP %d): %s", code, apiErr.StatusCode, apiErr.Detail)
	}
	return err.Error()
}

func sign(body []byte, t int64, secret string) string {
	// Independent implementation of the documented scheme: HMAC-SHA256(secret, "<t>.<rawBody>").
	mac := hmac.New(sha256.New, []byte(secret))
	mac.Write([]byte(strconv.FormatInt(t, 10) + "."))
	mac.Write(body)
	return "t=" + strconv.FormatInt(t, 10) + ",v1=" + hex.EncodeToString(mac.Sum(nil))
}

func main() {
	url := os.Getenv("RECEIVIFY_URL")
	apiKey := os.Getenv("RECEIVIFY_API_KEY")
	if url == "" || apiKey == "" {
		fmt.Fprintln(os.Stderr, "["+lang+"] RECEIVIFY_URL and RECEIVIFY_API_KEY must both be set")
		os.Exit(2)
	}
	if btcpayCoins[asset] {
		panic("refusing to use a BTCPay coin")
	}

	client, err := receivify.NewClient(url, apiKey, receivify.WithTimeout(30*time.Second))
	if err != nil {
		fmt.Fprintf(os.Stderr, "[%s] FAIL at step setup: %s\n", lang, describe(err))
		os.Exit(1)
	}
	logf("target %s", client.APIURL())

	ctx := context.Background()
	step := "setup"
	var invoice *receivify.Invoice
	cancelled := false

	run := func() error {
		// 1. read-only
		step = "1 read-only (ListTickers)"
		tickers, err := client.ListTickers(ctx)
		if err != nil {
			return err
		}
		listed := false
		for _, t := range tickers.Data {
			if t.Ticker == asset+"_"+chain || (strings.HasPrefix(t.Ticker, asset) && t.Chain == chain) {
				listed = true
			}
		}
		yn := map[bool]string{true: "yes", false: "no"}
		logf("step 1 ok: GET /api/v1/tickers -> %d tickers (%s on %s listed: %s)", len(tickers.Data), asset, chain, yn[listed])

		// 2. create one invoice
		step = "2 create invoice"
		reference := fmt.Sprintf("sdk-smoke-%s-%d", lang, time.Now().Unix())
		invoice, err = client.CreateInvoice(ctx, &receivify.CreateInvoiceParams{
			Asset:      asset,
			Chain:      chain,
			AmountFiat: amountFiat,
			Currency:   currency,
			Reference:  reference,
			Metadata:   map[string]any{"sdk_smoke": lang},
		}, receivify.RequestOptions{IdempotencyKey: reference + "-create"})
		if err != nil {
			invoice = nil
			return err
		}
		for _, e := range []error{
			check(invoice.ID != "", "invoice.ID present"),
			check(!btcpayCoins[invoice.Asset], "invoice is not a BTCPay coin"),
			check(invoice.Asset == asset, "invoice.Asset == %s (got %s)", asset, invoice.Asset),
			check(invoice.Chain == chain, "invoice.Chain == %s (got %s)", chain, invoice.Chain),
			check(invoice.Reference == reference, "invoice.Reference == %s (got %s)", reference, invoice.Reference),
			check(invoice.FiatCurrency == currency, "FiatCurrency == %s (got %s)", currency, invoice.FiatCurrency),
			check(invoice.AmountFiat == amountFiat, "AmountFiat == %s (got %s)", amountFiat, invoice.AmountFiat),
			check(baseUnits.MatchString(invoice.AmountExpected) && strings.TrimLeft(invoice.AmountExpected, "0") != "", "AmountExpected is a positive base-unit string (got %q)", invoice.AmountExpected),
			check(invoice.Status == receivify.InvoiceStatusPending, "Status == pending (got %s)", invoice.Status),
			check(invoice.Address != "", "Address present"),
			check(invoice.CheckoutURL != "", "CheckoutURL present"),
		} {
			if e != nil {
				return e
			}
		}
		logf("step 2 ok: created invoice reference=%s", reference)
		logf("  id=%s", invoice.ID)
		logf("  address=%s", invoice.Address)
		logf("  amount=%s %s on %s (%s base units, %s %s)", invoice.AmountDecimal, invoice.Asset, invoice.Chain, invoice.AmountExpected, invoice.AmountFiat, invoice.FiatCurrency)
		logf("  checkout_url=%s", invoice.CheckoutURL)

		// 3. fetch + list
		step = "3 get + list invoice"
		fetched, err := client.GetInvoice(ctx, invoice.ID)
		if err != nil {
			return err
		}
		pairs := [][3]string{
			{"id", fetched.ID, invoice.ID},
			{"reference", fetched.Reference, invoice.Reference},
			{"asset", fetched.Asset, invoice.Asset},
			{"chain", fetched.Chain, invoice.Chain},
			{"address", fetched.Address, invoice.Address},
			{"amount_expected", fetched.AmountExpected, invoice.AmountExpected},
			{"amount_fiat", fetched.AmountFiat, invoice.AmountFiat},
			{"fiat_currency", fetched.FiatCurrency, invoice.FiatCurrency},
			{"checkout_url", fetched.CheckoutURL, invoice.CheckoutURL},
			{"status", string(fetched.Status), string(invoice.Status)},
		}
		for _, p := range pairs {
			if e := check(p[1] == p[2], "GetInvoice().%s matches create (%s vs %s)", p[0], p[1], p[2]); e != nil {
				return e
			}
		}
		it := client.ListInvoicesAutoPaging(ctx, &receivify.ListInvoicesParams{Limit: 50})
		found, scanned := false, 0
		for it.Next() {
			scanned++
			if it.Current().ID == invoice.ID {
				found = true
				break
			}
			if scanned >= 500 {
				break
			}
		}
		if err := it.Err(); err != nil {
			return err
		}
		if e := check(found, "invoice %s appears in ListInvoices (scanned %d)", invoice.ID, scanned); e != nil {
			return e
		}
		logf("step 3 ok: GetInvoice fields match; found in ListInvoices after %d item(s)", scanned)

		// 4. webhook signature (local throwaway secret, nothing sent anywhere)
		step = "4 webhook verify"
		rb := make([]byte, 16)
		if _, err := rand.Read(rb); err != nil {
			return err
		}
		secret := "whsec_smoke_" + hex.EncodeToString(rb)
		now := time.Now().Unix()
		ts := time.Unix(now, 0).UTC().Format("2006-01-02T15:04:05.000Z")
		body, err := json.Marshal(map[string]any{
			"event":      "invoice.paid",
			"sequence":   1,
			"created_at": ts,
			"data": map[string]any{
				"id":              invoice.ID,
				"reference":       invoice.Reference,
				"status":          "paid",
				"amount_expected": invoice.AmountExpected,
				"amount_received": invoice.AmountExpected,
				"address":         invoice.Address,
				"paid_at":         ts,
			},
		})
		if err != nil {
			return err
		}
		header := sign(body, now, secret)
		tampered := []byte(strings.Replace(string(body), `"amount_received":"`+invoice.AmountExpected+`"`, `"amount_received":"999999999999"`, 1))
		var whErr *receivify.WebhookError
		tamperedErr := receivify.CheckWebhook(tampered, header, []string{secret})
		staleErr := receivify.CheckWebhook(body, sign(body, now-3600, secret), []string{secret})
		event, parseErr := receivify.ParseWebhook(body, header, []string{secret})
		for _, e := range []error{
			check(receivify.SignWebhook(body, secret, time.Unix(now, 0)) == header, "SDK SignWebhook matches independent HMAC"),
			check(receivify.VerifyWebhook(body, header, []string{secret}), "genuine body verifies (%v)", receivify.CheckWebhook(body, header, []string{secret})),
			check(parseErr == nil && event != nil && event.Event == receivify.EventInvoicePaid, "ParseWebhook returns the envelope (%v)", parseErr),
			check(string(tampered) != string(body), "tampered body differs"),
			check(!receivify.VerifyWebhook(tampered, header, []string{secret}), "tampered body is rejected"),
			check(errors.As(tamperedErr, &whErr) && whErr.Reason == receivify.ReasonNoMatch, "tampered reason is no_match (%v)", tamperedErr),
			check(!receivify.VerifyWebhook(body, header, []string{secret + "x"}), "wrong secret is rejected"),
			check(errors.As(staleErr, &whErr) && whErr.Reason == receivify.ReasonStaleTimestamp, "hour-old timestamp is rejected as stale (%v)", staleErr),
		} {
			if e != nil {
				return e
			}
		}
		logf("step 4 ok: %s verified; tampered body, wrong secret and stale timestamp rejected", receivify.SignatureHeader)

		// 5. cancel
		step = "5 cancel invoice"
		c, err := client.CancelInvoice(ctx, invoice.ID)
		if err != nil {
			return err
		}
		cancelled = true
		after, err := client.GetInvoice(ctx, invoice.ID)
		if err != nil {
			return err
		}
		for _, e := range []error{
			check(c.ID == invoice.ID, "cancel returns the same invoice"),
			check(c.Status == receivify.InvoiceStatusCancelled, "cancelled status (got %s)", c.Status),
			check(after.Status == receivify.InvoiceStatusCancelled, "GetInvoice after cancel shows cancelled (got %s)", after.Status),
		} {
			if e != nil {
				return e
			}
		}
		logf("step 5 ok: POST /api/v1/invoices/{id}/cancel -> cancelled")
		return nil
	}

	if err := run(); err != nil {
		fmt.Fprintf(os.Stderr, "[%s] FAIL at step %s: %s\n", lang, step, describe(err))
		if invoice != nil && !cancelled {
			if _, cerr := client.CancelInvoice(ctx, invoice.ID); cerr != nil {
				fmt.Fprintf(os.Stderr, "[%s] cleanup: could not cancel %s: %s (it will expire on its own)\n", lang, invoice.ID, describe(cerr))
			} else {
				fmt.Fprintf(os.Stderr, "[%s] cleanup: cancelled invoice %s\n", lang, invoice.ID)
			}
		}
		os.Exit(1)
	}
	logf("PASS")
}
