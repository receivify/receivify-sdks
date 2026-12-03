package io.receivify;

/** The settlement backends that can derive an address. */
public final class Providers {
    private Providers() {
    }

    /** Bitcoin Core. */
    public static final String BITCOIND = "bitcoind";
    /** The UTXO family (BTC/LTC/DOGE/BCH/ZEC/XMR) settled on Receivify's own nodes. */
    public static final String UTXO = "utxo";
    /** EVM chains. */
    public static final String EVM = "evm";
    /** Solana. */
    public static final String SOLANA = "solana";
    /** Tron. */
    public static final String TRON = "tron";
}
