import { useEffect, useRef, useState } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { createPortal } from 'react-dom';
import {
  X,
  Rocket,
  Star,
  Timer,
  Loader2,
  Zap,
} from 'lucide-react';
import { useGameStore } from '../game/store/GameStore';
import { WebApp, isRunningInTelegram } from '../lib/telegram';
import {
  OVERCLOCK,
  MEGA_OVERCLOCK,
  isOverclockActive,
  isMegaOverclockActive,
  NEON_TO_SCRAP_RATE,
  NEON_EXCHANGE_PACKAGES,
} from '../game/config/economy';

const CREATE_INVOICE_ENDPOINT = '/api/create-invoice';

interface ShopModalProps {
  onClose: () => void;
}

/** One of the two Stars-purchasable boost tiers — see create-invoice.mts/telegram-webhook.mts
 * for the matching server-side item ids. */
type BoostItem = 'overclock_24h' | 'mega_overclock_72h' | 'buy_neon_50' | 'buy_neon_200' | 'buy_neon_1000';

function formatDuration(ms: number): string {
  const totalMinutes = Math.max(0, Math.ceil(ms / 60000));
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  return `${hours}h ${minutes}m`;
}

/** How long to wait for the Overclock webhook's grant to sync down before giving up on showing
 * a live "Confirming..." state — useCloudSync (mounted once at the app root) polls every ~2s
 * regardless of this modal, so this is generous slack for that plus normal webhook latency, not
 * a tight timeout. Not giving up sooner avoids flashing a wrong "still syncing" message for what
 * is, the overwhelming majority of the time, just two or three ordinary poll cycles. */
const CONFIRMATION_TIMEOUT_MS = 20_000;

/** The Shop: the premium "1 Day Boost" and "Mega Overclock (72h)" Telegram
 * Stars boosts, and the NEON → Scrap Exchange grid. Both boost tiers extend the exact same
 * `boostEndsAt` clock (see getBoostedScrapEarned in economy.ts) — buying either one, in either
 * order, just pushes that one shared countdown further out. Mega Overclock *additionally* tracks
 * its own `megaBoostEndsAt`, which is what raises the AFK/offline cap to 72h for as long as it's
 * running (see getEffectiveMaxOfflineSeconds in economy.ts) — a privilege the plain 24h tier
 * never grants, even if bought while a Mega boost is already active. Mirrors the Garage's other
 * modals (DailyRewardScreen) for a visually consistent overlay/panel structure. */
export function ShopModal({ onClose }: ShopModalProps) {
  useEffect(() => {
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = 'unset';
    };
  }, []);

  const neon = useGameStore((state) => state.neon);
  const boostEndsAt = useGameStore((state) => state.boostEndsAt);
  const megaBoostEndsAt = useGameStore((state) => state.megaBoostEndsAt);
  const exchangeNeonForScrap = useGameStore((state) => state.exchangeNeonForScrap);

  const [now, setNow] = useState(() => Date.now());
  const [isPurchasing, setIsPurchasing] = useState(false);
  // Set the instant Telegram's own UI reports the payment succeeded; cleared once the relevant
  // boost field actually changes (see the effect below). There is deliberately no client-side
  // action that sets boostEndsAt/megaBoostEndsAt directly — see their own doc comments in
  // game/types/index.ts — so this is *waiting for telegram-webhook.mts's write to sync down*,
  // not a fake progress bar standing in for an instant grant.
  const [isConfirmingPayment, setIsConfirmingPayment] = useState(false);
  const boostEndsAtBeforePurchaseRef = useRef<number | null>(null);
  const neonBeforePurchaseRef = useRef<number | null>(null);
  const megaBoostEndsAtBeforePurchaseRef = useRef<number | null>(null);
  const pendingItemRef = useRef<BoostItem | null>(null);
  const [message, setMessage] = useState<{ text: string; variant: 'error' | 'success' } | null>(
    null,
  );

  // The Overclock countdowns (if active) need a live clock of their own — this modal can be
  // left open across either boost expiring, or across a purchase's confirmation window.
  useEffect(() => {
    const interval = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(interval);
  }, []);

  const boostActive = isOverclockActive(boostEndsAt, now);
  const megaActive = isMegaOverclockActive(megaBoostEndsAt, now);

  const showMessage = (text: string, variant: 'error' | 'success' = 'error') => {
    setMessage({ text, variant });
    window.setTimeout(() => setMessage(null), 3500);
  };

  // Detects the moment the webhook's grant actually lands: whichever field the *pending*
  // purchase's item is supposed to move genuinely moved past whatever it was right before this
  // purchase. Nothing here *triggers* a sync — useCloudSync's own interval does that on its own
  // regardless of this modal — this just reacts once it does.
  useEffect(() => {
    if (!isConfirmingPayment || !pendingItemRef.current) return;
    const boostBefore = boostEndsAtBeforePurchaseRef.current;
    const megaBefore = megaBoostEndsAtBeforePurchaseRef.current;
    const neonBefore = neonBeforePurchaseRef.current;
    const boostLanded = boostEndsAt !== null && (boostBefore === null || boostEndsAt > boostBefore);
    const megaLanded =
      megaBoostEndsAt !== null && (megaBefore === null || megaBoostEndsAt > megaBefore);
    const neonLanded = neonBefore !== null && neon > neonBefore;
    const pendingItem: string = pendingItemRef.current;
    const isMega = pendingItem === 'mega_overclock_72h';
    const isNeon = pendingItem.startsWith('buy_neon');
    const landed = isMega ? megaLanded : isNeon ? neonLanded : boostLanded;
    if (landed) {
      setIsConfirmingPayment(false);
      pendingItemRef.current = null;
      showMessage(
        isMega
          ? 'Mega Overclock active — 72h of triple Scrap and a longer AFK cap'
          : isNeon
            ? 'NEON added to your balance'
            : 'Overclock active — the Auto-Mechanic is on the clock',
        'success',
      );
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isConfirmingPayment, boostEndsAt, megaBoostEndsAt, neon]);

  // Gives up *displaying* the wait after a while — not a claim the payment failed (as far as
  // this client knows, Telegram already reported success on-device), just an acknowledgment that
  // sync is taking longer than usual; the grant itself, once the webhook processes it, still
  // lands on its own via the next poll regardless of whether this modal is even still open.
  useEffect(() => {
    if (!isConfirmingPayment) return;
    const timeoutId = window.setTimeout(() => {
      setIsConfirmingPayment(false);
      pendingItemRef.current = null;
      showMessage('Payment received — still syncing, check back in a moment.', 'success');
    }, CONFIRMATION_TIMEOUT_MS);
    return () => window.clearTimeout(timeoutId);
  }, [isConfirmingPayment]);

  /** Kicks off the Telegram Stars checkout for either boost tier: asks the backend for a real
   * invoice URL (backed by Telegram's own createInvoiceLink — see create-invoice.mts), then hands
   * it to Telegram's native payment sheet via WebApp.openInvoice. That callback reporting 'paid'
   * is *not* itself proof of payment (it's the client reporting what its own UI did) — the boost
   * is only ever actually granted server-side, once Telegram separately confirms the charge to
   * telegram-webhook.mts. This just starts waiting for that to sync down. */
  const handleBuy = async (item: BoostItem) => {
    if (isPurchasing || isConfirmingPayment) return;
    if (!isRunningInTelegram()) {
      showMessage('Open this from Telegram to buy with Stars.');
      return;
    }

    setIsPurchasing(true);
    try {
      const res = await fetch(CREATE_INVOICE_ENDPOINT, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ initData: WebApp.initData, item }),
        cache: 'no-store',
      });
      const body = (await res.json().catch(() => null)) as
        | { invoiceUrl?: string; error?: string }
        | null;
      if (!res.ok || !body?.invoiceUrl) {
        throw new Error(body?.error || 'Could not start checkout.');
      }

      const invoiceUrl = body.invoiceUrl;
      pendingItemRef.current = item;
      boostEndsAtBeforePurchaseRef.current = boostEndsAt;
      megaBoostEndsAtBeforePurchaseRef.current = megaBoostEndsAt;
      neonBeforePurchaseRef.current = neon;
      WebApp.openInvoice(invoiceUrl, (status) => {
        setIsPurchasing(false);
        if (status === 'paid') {
          setIsConfirmingPayment(true);
        } else if (status === 'failed') {
          showMessage('Payment failed — try again.');
        }
        // 'cancelled' / 'pending' — no message; the player just backed out, or Telegram is
        // still resolving it and may fire this callback again.
      });
    } catch (err) {
      setIsPurchasing(false);
      showMessage(err instanceof Error ? err.message : 'Could not start checkout.');
    }
  };

  const handleExchange = (neonAmount: number) => {
    if (!exchangeNeonForScrap(neonAmount)) {
      showMessage('Not enough NEON.');
      return;
    }
    showMessage(
      `Exchanged ${neonAmount.toLocaleString()} NEON for ${(neonAmount * NEON_TO_SCRAP_RATE).toLocaleString()} Scrap.`,
      'success',
    );
  };

  const purchaseDisabled = isPurchasing || isConfirmingPayment;

  // Portaled to <body>: rendered in place, the modal lived inside the app shell's own
  // stacking context (see .bg-cyber-grid > * in index.css), so no z-index could lift it above
  // the bottom nav, which covered its lower part.
  return createPortal(
    <motion.div
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      onClick={onClose}
      className="fixed inset-0 z-[9999] flex items-center justify-center bg-black/75 px-4 backdrop-blur-sm"
    >
      <motion.div
        initial={{ opacity: 0, y: -24, scale: 0.95 }}
        animate={{ opacity: 1, y: 0, scale: 1 }}
        exit={{ opacity: 0, y: -24, scale: 0.95 }}
        transition={{ duration: 0.25, ease: 'easeOut' }}
        onClick={(event) => event.stopPropagation()}
        className="panel-cut max-h-[85vh] w-full max-w-sm overflow-y-auto border border-neutral-700 bg-bg-panel p-4 text-left shadow-lg scrollbar-hide"
      >
        <div className="mb-3 flex items-center justify-between">
          <p className="font-display text-sm font-semibold uppercase tracking-wider text-neutral-100">
            Shop
          </p>
          <button
            type="button"
            onClick={onClose}
            className="p-1 text-neutral-500 hover:text-neutral-300"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div
          className={`rounded-lg border p-4 ${boostActive ? 'border-amber/60' : 'border-neutral-800'} bg-black/20`}
        >
          <div className="flex items-center gap-1.5 text-amber">
            <Rocket className="h-4 w-4" strokeWidth={2} />
            <p className="font-display text-sm font-semibold uppercase tracking-wide text-neutral-100">
              1 day boost
            </p>
          </div>
          <p className="mt-1.5 text-sm text-neutral-500">
            24 hours of 3× Scrap production, unlimited Energy and a higher critical merge chance
          </p>

          {boostActive && (
            <div className="mt-3 flex items-center justify-center gap-1.5 rounded-lg border border-amber/40 bg-amber/5 py-2.5">
              <Timer className="h-3.5 w-3.5 text-amber" strokeWidth={2} />
              <span className="font-mono text-sm tabular-nums text-amber">
                Active — {formatDuration((boostEndsAt as number) - now)} left
              </span>
            </div>
          )}

          <motion.button
            type="button"
            onClick={() => handleBuy('overclock_24h')}
            disabled={purchaseDisabled}
            whileTap={!purchaseDisabled ? { scale: 0.97 } : undefined}
            className="mt-4 flex h-11 w-full items-center justify-center gap-2 rounded-lg bg-amber text-sm font-semibold text-black transition-colors active:bg-amber/85 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {isPurchasing || (isConfirmingPayment && pendingItemRef.current === 'overclock_24h') ? (
              <Loader2 className="h-4 w-4 animate-spin" strokeWidth={2} />
            ) : (
              <Star className="h-4 w-4" fill="currentColor" strokeWidth={1.5} />
            )}
            {isPurchasing
              ? 'Processing…'
              : isConfirmingPayment && pendingItemRef.current === 'overclock_24h'
                ? 'Confirming payment…'
                : boostActive
                  ? `Extend +24h — ${OVERCLOCK.STARS_PRICE}`
                  : `Buy — ${OVERCLOCK.STARS_PRICE}`}
          </motion.button>
        </div>

        <div
          className={`mt-3 rounded-lg border p-4 ${megaActive ? 'border-amber/60' : 'border-neutral-800'} bg-black/20`}
        >
          <div className="flex items-center gap-1.5 text-amber">
            <Zap className="h-4 w-4" strokeWidth={2} fill="currentColor" />
            <p className="font-display text-sm font-semibold uppercase tracking-wide text-neutral-100">
              3 day boost
            </p>
          </div>
          <p className="mt-1.5 text-sm text-neutral-500">
            72 hours of 3× Scrap production, unlimited Energy, a higher critical merge chance and a 72-hour AFK cap
          </p>

          {megaActive && (
            <div className="mt-3 flex items-center justify-center gap-1.5 rounded-lg border border-amber/40 bg-amber/5 py-2.5">
              <Timer className="h-3.5 w-3.5 text-amber" strokeWidth={2} />
              <span className="font-mono text-sm tabular-nums text-amber">
                Active — {formatDuration((megaBoostEndsAt as number) - now)} left
              </span>
            </div>
          )}

          <motion.button
            type="button"
            onClick={() => handleBuy('mega_overclock_72h')}
            disabled={purchaseDisabled}
            whileTap={!purchaseDisabled ? { scale: 0.97 } : undefined}
            className="mt-4 flex h-11 w-full items-center justify-center gap-2 rounded-lg bg-amber text-sm font-semibold text-black transition-colors active:bg-amber/85 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {isPurchasing ||
            (isConfirmingPayment && pendingItemRef.current === 'mega_overclock_72h') ? (
              <Loader2 className="h-4 w-4 animate-spin" strokeWidth={2} />
            ) : (
              <Star className="h-4 w-4" fill="currentColor" strokeWidth={1.5} />
            )}
            {isPurchasing
              ? 'Processing…'
              : isConfirmingPayment && pendingItemRef.current === 'mega_overclock_72h'
                ? 'Confirming payment…'
                : megaActive
                  ? `Extend +72h — ${MEGA_OVERCLOCK.STARS_PRICE}`
                  : `Buy — ${MEGA_OVERCLOCK.STARS_PRICE}`}
          </motion.button>
        </div>

        
        <div className="mt-5">
          <p className="font-mono text-xs uppercase tracking-wider text-neutral-500">Buy NEON with Stars</p>
          <div className="mt-2 grid grid-cols-3 gap-2">
            {[
              { id: 'buy_neon_50', neon: 50, price: 15 },
              { id: 'buy_neon_200', neon: 200, price: 49 },
              { id: 'buy_neon_1000', neon: 1000, price: 499 }
            ].map((pkg) => (
              <motion.button
                key={pkg.id}
                type="button"
                onClick={() => handleBuy(pkg.id as BoostItem)}
                disabled={purchaseDisabled}
                whileTap={!purchaseDisabled ? { scale: 0.95 } : undefined}
                className="flex flex-col items-center gap-2 rounded-lg border border-neutral-800 bg-black/20 py-3 transition-colors active:bg-neutral-800 disabled:cursor-not-allowed disabled:opacity-50"
              >
                <span className="font-display text-base font-semibold tabular-nums text-neon-magenta">
                  {pkg.neon}
                </span>
                <div className="flex items-center gap-1 font-mono text-xs tabular-nums text-amber">
                  {isPurchasing || (isConfirmingPayment && pendingItemRef.current === pkg.id) ? (
                    <Loader2 className="h-3 w-3 animate-spin" strokeWidth={2} />
                  ) : (
                    <Star className="h-3 w-3" fill="currentColor" />
                  )}
                  {pkg.price}
                </div>
              </motion.button>
            ))}
          </div>
        </div>

        <div className="mt-4">
          <p className="font-mono text-xs uppercase tracking-wider text-neutral-500">NEON → Scrap</p>
          <p className="mt-1 text-xs text-neutral-600">
            1 NEON = {NEON_TO_SCRAP_RATE.toLocaleString()} Scrap, one way only
          </p>

          <div className="mt-2 grid grid-cols-3 gap-2">
            {NEON_EXCHANGE_PACKAGES.map((pkg) => {
              const affordable = neon >= pkg.neon;
              return (
                <motion.button
                  key={pkg.neon}
                  type="button"
                  onClick={() => handleExchange(pkg.neon)}
                  disabled={!affordable}
                  whileTap={affordable ? { scale: 0.95 } : undefined}
                  className={`flex flex-col items-center gap-1.5 rounded-lg border border-neutral-800 bg-black/20 py-3 transition-colors active:bg-neutral-800 disabled:cursor-not-allowed ${
                    affordable ? '' : 'opacity-40'
                  }`}
                >
                  <span className="font-display text-base font-semibold tabular-nums text-neon-magenta">
                    {pkg.neon}
                  </span>
                  <span className="font-mono text-xs tabular-nums text-scrap">
                    {pkg.scrap.toLocaleString()}
                  </span>
                </motion.button>
              );
            })}
          </div>
        </div>

        <AnimatePresence>
          {message && (
            <motion.p
              initial={{ opacity: 0, y: -6 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0 }}
              className={`mt-3 text-center text-sm font-medium ${
                message.variant === 'success' ? 'text-toxic-green' : 'text-danger-red'
              }`}
            >
              {message.text}
            </motion.p>
          )}
        </AnimatePresence>
      </motion.div>
    </motion.div>,
    document.body,
  );
}
