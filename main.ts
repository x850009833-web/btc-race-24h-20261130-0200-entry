// Dual-momentum trend bot for the 24h cbBTC race (btc-race-24h-20261130-0200).
//
// Idea, derived from the competition description: the replay is long-only with
// no shorts and no leverage, cash earns nothing, and a full-size round trip
// costs about 26-44 bps in fee, slippage and price impact. So a trade must
// catch a move clearly larger than that. Bitcoin's 1-minute bars are noisy
// (many flat bars, ~7 bps per-minute volatility), but a 24-hour window holds
// a few multi-hour directional runs. This bot waits for one: it buys only
// when the price has already moved up decisively over the last 30 or 60
// minutes, rides the run with a trailing stop, and otherwise sits in cash.
// It never trades on a clock, never uses randomness, and every decision is
// exact integer arithmetic on the bars it was sent, so two runs on the same
// data answer the same orders.
//
// Entry: 30-bar return above 40 bps OR 60-bar return above 50 bps.
// Exit: a trailing stop 100 bps below the highest close since entry, which
// tightens to 75 bps once the price is 150 bps above the entry.
// Size: the whole cash balance on entry (one position, long only), the whole
// position on exit. max_slippage_bps 500 is a guard rail only; a normal fill
// moves a few tens of bps from the latest close.
//
// Re-entry guard: after a trailing-stop exit the run has just reversed, but
// the 30/60-bar returns that triggered the entry can stay positive for a
// while after the peak, so an immediate re-entry would buy straight back
// into the same fading move and pay another round trip. The bot waits 30
// bars after an exit before it may enter again; a real trend still shows
// its signal after that pause.

import { runBars } from './vendor/makefun-bars.ts';
import type { BarsState, Batch } from './vendor/makefun-bars.ts';

const SYMBOL = 'CBBTC';
const FAST_LOOKBACK = 30;
const SLOW_LOOKBACK = 60;
const ENTER_FAST_BPS = 40n;
const ENTER_SLOW_BPS = 50n;
const TRAIL_BPS = 100n;
const TIGHT_AT_BPS = 150n;
const TIGHT_BPS = 75n;
const MAX_SLIPPAGE_BPS = 500;
const REENTRY_COOLDOWN_BARS = 30;

// Closes of the bars seen so far, newest last. Only the last 61 are needed.
const closes: bigint[] = [];
let entryPrice = 0n;
let peakSinceEntry = 0n;
let lastExitSeq = -1000000;

function returnBps(now: bigint, then: bigint): bigint {
  return ((now - then) * 10000n) / then;
}

await runBars({
  onBatch(state: BarsState, batch: Batch) {
    const bar = batch.bars.find((b) => b.symbol === SYMBOL);
    if (bar === undefined) return [];
    const close = BigInt(bar.c);
    closes.push(close);
    if (closes.length > SLOW_LOOKBACK + 1) closes.shift();
    if (state.warmingUp) return [];

    const held = state.positions.get(SYMBOL);
    const qty = held === undefined ? 0n : held.qty;

    if (qty === 0n) {
      if (closes.length <= SLOW_LOOKBACK) return [];
      if (state.seq - lastExitSeq < REENTRY_COOLDOWN_BARS) return [];
      const fast = returnBps(close, closes[closes.length - 1 - FAST_LOOKBACK]);
      const slow = returnBps(close, closes[closes.length - 1 - SLOW_LOOKBACK]);
      if (fast > ENTER_FAST_BPS || slow > ENTER_SLOW_BPS) {
        entryPrice = close;
        peakSinceEntry = close;
        const room = state.weightRoom(SYMBOL);
        const spend = state.cash < room ? state.cash : room;
        if (spend <= 0n) return [];
        return [{ side: 'buy', symbol: SYMBOL, notional_quote_units: spend, max_slippage_bps: MAX_SLIPPAGE_BPS }];
      }
      return [];
    }

    if (close > peakSinceEntry) peakSinceEntry = close;
    const trail = close > (entryPrice * (10000n + TIGHT_AT_BPS)) / 10000n ? TIGHT_BPS : TRAIL_BPS;
    if (close * 10000n < peakSinceEntry * (10000n - trail)) {
      lastExitSeq = state.seq;
      return [{ side: 'sell', symbol: SYMBOL, qty, max_slippage_bps: MAX_SLIPPAGE_BPS }];
    }
    return [];
  },
});
