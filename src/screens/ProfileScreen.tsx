import { useEffect, useRef, useState } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import {
  TonConnectButton,
  TonConnectUIProvider,
  useTonAddress,
  useTonConnectUI,
} from '@tonconnect/ui-react';
import {
  ArrowLeft,
  ArrowUpFromLine,
  ChevronDown,
  Clock,
  HelpCircle,
  Lock,
  ShieldAlert,
  Wallet,
  type LucideIcon,
} from 'lucide-react';
import { useGameStore, isAdminAccount } from '../game/store/GameStore';

interface ProfileScreenProps {
  onBack: () => void;
}

const WITHDRAW_LOCKED_MESSAGE =
  '$NEON withdrawals open after the TGE (Token Generation Event). Until then, NEON stays in your garage balance.';

function formatTimestamp(timestamp: number): string {
  return new Date(timestamp).toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

/** UQ…xyz1 style truncation for a wallet address too long to show in full inside a small card. */
function truncateAddress(address: string): string {
  if (address.length <= 14) return address;
  return `${address.slice(0, 8)}…${address.slice(-4)}`;
}

/** The Player Profile — wallet connection, $NEON balance, and transaction history. Cross-device
 * sync (see useCloudSync.ts) runs entirely silently in the background; there is deliberately no
 * "Device Sync" diagnostic panel or manual "Sync Now" control here anymore — that level of
 * detail (local vs. server Scrap, last pull/push timestamps) was too technical for end users and
 * had no actionable button for them to press anyway. */
type ProfileScreenAllProps = ProfileScreenProps & { onReplayTutorial?: () => void };

// Served from public/, so this resolves to <site origin>/tonconnect-manifest.json in every
// environment (local dev, Netlify) without hardcoding a domain here — see that file's own
// comment for what needs to stay in sync with it (name, icon, and above all the "url" field,
// which must match wherever this is actually deployed for wallets to trust the connection).
const TON_CONNECT_MANIFEST_URL = `${window.location.origin}/tonconnect-manifest.json`;

/** The provider lives here rather than around the whole app in main.tsx: this is the only
 * screen that touches TonConnect, and keeping it here lets the ~half of the bundle that is the
 * TonConnect SDK + UI load in this screen's lazy chunk instead of on first paint. Re-mounting
 * the provider every time Profile opens is safe — @tonconnect/ui-react keeps one module-level
 * TonConnectUI instance and hands the same one back on every mount. */
export function ProfileScreen(props: ProfileScreenAllProps) {
  return (
    <TonConnectUIProvider manifestUrl={TON_CONNECT_MANIFEST_URL}>
      <ProfileScreenContent {...props} />
    </TonConnectUIProvider>
  );
}

function ProfileScreenContent({ onBack, onReplayTutorial }: ProfileScreenAllProps) {
  const neon = useGameStore((state) => state.neon);
  const neonHistory = useGameStore((state) => state.neonHistory);
  const storeWalletAddress = useGameStore((state) => state.walletAddress);
  const setWalletAddress = useGameStore((state) => state.setWalletAddress);

  const [message, setMessage] = useState<string | null>(null);
  const [isHistoryExpanded, setIsHistoryExpanded] = useState(false);

  // TonConnectUIProvider (see main.tsx) owns the actual connection *on this device*.
  // useTonAddress() only ever reflects a session this exact browser/app instance holds — it
  // knows nothing about a wallet linked from a different device, and correctly returns '' the
  // very first time this device has never connected one itself.
  //
  // Bug this guards against: naively doing `setWalletAddress(liveTonAddress || null)`
  // unconditionally clobbered a walletAddress that had just arrived via cross-device sync (e.g.
  // linked on a Mac, opened on an iPhone that has never connected a wallet locally) back to null
  // the instant this screen mounted on the *other* device — because that device's own
  // useTonAddress() is legitimately empty, but that emptiness doesn't mean "the player has no
  // wallet," just "not connected *here*." hasConnectedLocallyRef tracks whether *this* mount
  // ever actually saw a real local connection; only then does a later empty value get treated as
  // a genuine disconnect worth writing back to the store. Until that happens, a synced address
  // from elsewhere is left alone.
  const liveTonAddress = useTonAddress();
  const hasConnectedLocallyRef = useRef(false);
  useEffect(() => {
    if (liveTonAddress) {
      hasConnectedLocallyRef.current = true;
      setWalletAddress(liveTonAddress);
    } else if (hasConnectedLocallyRef.current) {
      setWalletAddress(null);
    }
  }, [liveTonAddress, setWalletAddress]);

  const hasWallet = storeWalletAddress !== null;
  // Genuinely connected right here vs. just known-synced-from-elsewhere. Both render the exact
  // same address card (storeWalletAddress is identical either way, since it's the synced,
  // cross-device value) — the *only* difference is whether a Disconnect control shows up too,
  // since only a device with a real local session has anything to actually disconnect.
  const isConnectedOnThisDevice = liveTonAddress !== '';
  const [tonConnectUI] = useTonConnectUI();

  const handleWithdrawClick = () => {
    setMessage(WITHDRAW_LOCKED_MESSAGE);
    window.setTimeout(() => setMessage(null), 4000);
  };

  const handleDisconnect = () => {
    void tonConnectUI.disconnect();
  };

  return (
    <motion.div
      initial={{ opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, y: -8 }}
      transition={{ duration: 0.2 }}
      className="flex flex-col gap-4"
    >
      <div className="flex items-center">
        <button
          type="button"
          onClick={onBack}
          className="flex w-10 items-center gap-1 text-xs font-bold text-neutral-300"
        >
          <ArrowLeft className="h-3.5 w-3.5" strokeWidth={2.5} />
          Back
        </button>
        <p className="flex-1 text-center font-display text-sm font-bold uppercase tracking-wide text-neon-cyan">
          Player Profile
        </p>
        <div className="flex w-10 justify-end">
          {onReplayTutorial && (
            <button
              type="button"
              onClick={onReplayTutorial}
              className="-m-2 flex h-10 w-10 items-center justify-center rounded-lg text-neutral-400 transition-colors hover:text-neutral-100 active:bg-white/[0.06]"
              aria-label="How to play"
            >
              <HelpCircle className="h-5 w-5" strokeWidth={1.75} />
            </button>
          )}
        </div>
      </div>

      <div className="panel-cut border border-neon-magenta/40 bg-neon-magenta/[0.08] p-4 text-center">
        <p className="font-mono text-xs uppercase tracking-wider text-neon-magenta/80">
          NEON balance
        </p>
        <p className="mt-1 font-display text-3xl font-bold tabular-nums text-neon-magenta">
          {neon} NEON
        </p>
      </div>

      <div className={hasWallet ? 'grid grid-cols-2 gap-3' : 'grid grid-cols-1 gap-3'}>
        <div className="panel-cut flex flex-col items-center justify-center gap-3 border border-neon-cyan/40 bg-neon-cyan/[0.06] p-4">
          <p className="font-mono text-xs uppercase tracking-wider text-neon-cyan">TON wallet</p>
          {hasWallet ? (
            // Same card, same address, on every device — storeWalletAddress is the one synced,
            // cross-device value, so this never depends on whether *this* device is the one that
            // actually holds the live TonConnect session. Disconnect is the only thing that does:
            // it only appears where there's a real local session to actually tear down.
            <>
              <div className="flex items-center gap-1.5 rounded-lg border border-neon-cyan/30 bg-black/30 px-3 py-1.5">
                <Wallet className="h-3.5 w-3.5 shrink-0 text-neon-cyan" strokeWidth={2} />
                <span className="font-mono text-xs text-neon-cyan">
                  {truncateAddress(storeWalletAddress)}
                </span>
              </div>
              {isConnectedOnThisDevice && (
                <button
                  type="button"
                  onClick={handleDisconnect}
                  className="text-[9px] uppercase tracking-wider text-neutral-600 underline decoration-dotted underline-offset-2 hover:text-neutral-400"
                >
                  Disconnect
                </button>
              )}
            </>
          ) : (
            <TonConnectButton />
          )}
        </div>
        {hasWallet && (
          <LockedActionButton icon={ArrowUpFromLine} label="Withdraw" onClick={handleWithdrawClick} />
        )}
      </div>

      <AnimatePresence>
        {message && (
          <motion.p
            initial={{ opacity: 0, y: -6 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0 }}
            className="rounded-lg border border-amber/40 bg-amber/10 px-3 py-2 text-center text-xs font-medium text-amber"
          >
            {message}
          </motion.p>
        )}
      </AnimatePresence>

      <div>
        <p className="mb-2 flex items-center gap-1.5 font-mono text-xs uppercase tracking-wider text-neutral-500">
          <Clock className="h-3.5 w-3.5" strokeWidth={2} />
          History
        </p>
        {neonHistory.length === 0 ? (
          <p className="rounded-xl border border-neutral-800 bg-bg-panel p-4 text-center text-xs text-neutral-600">
            No transactions yet.
          </p>
        ) : (
          <div className="flex flex-col gap-2">
            <div className="flex flex-col gap-1.5">
              {neonHistory.slice(0, isHistoryExpanded ? neonHistory.length : 3).map((entry) => (
                <div
                  key={entry.id}
                  className="flex items-center justify-between rounded-lg border border-neutral-800 bg-bg-panel px-3 py-2"
                >
                  <div>
                    <p className="text-sm text-neutral-200">{entry.label}</p>
                    <p className="text-[10px] text-neutral-600">
                      {formatTimestamp(entry.timestamp)}
                    </p>
                  </div>
                  <span
                    className={`font-mono text-sm tabular-nums ${
                      entry.amount >= 0 ? 'text-toxic-green' : 'text-danger-red'
                    }`}
                  >
                    {entry.amount >= 0 ? '+' : ''}
                    {entry.amount} NEON
                  </span>
                </div>
              ))}
            </div>

            {neonHistory.length > 3 && (
              <motion.button
                type="button"
                onClick={() => setIsHistoryExpanded((expanded) => !expanded)}
                whileTap={{ scale: 0.98 }}
                className="flex h-10 items-center justify-center gap-1.5 rounded-lg border border-neutral-800 text-sm text-neutral-400 transition-colors active:bg-neutral-800"
              >
                {isHistoryExpanded ? 'Show less' : `Show all ${neonHistory.length}`}
                <ChevronDown
                  className={`h-4 w-4 transition-transform duration-200 ${isHistoryExpanded ? 'rotate-180' : ''}`}
                  strokeWidth={1.75}
                />
              </motion.button>
            )}
          </div>
        )}
      </div>

      {isAdminAccount() && <AdminPanel />}

      <p className="text-center text-[10px] text-neutral-700">Build {__BUILD_ID__}</p>
    </motion.div>
  );
}

/** Only ever rendered for the single hardcoded admin Telegram account (see isAdminAccount in
 * GameStore.ts) — grants arbitrary $NEON/Scrap and jumps the car between tiers, for testing and
 * support without needing to grind or edit localStorage by hand. Replaces the old always-visible
 * debug Prev/Next car buttons that used to sit on GarageScreen's car card. */
function AdminPanel() {
  const carTier = useGameStore((state) => state.carTier);
  const car = useGameStore((state) => state.car);
  const adminGrantNeon = useGameStore((state) => state.adminGrantNeon);
  const adminGrantScrap = useGameStore((state) => state.adminGrantScrap);
  const adminNextCar = useGameStore((state) => state.adminNextCar);
  const adminPrevCar = useGameStore((state) => state.adminPrevCar);
  const adminSendNeon = useGameStore((state) => state.adminSendNeon);

  const [neonInput, setNeonInput] = useState('1000');
  const [scrapInput, setScrapInput] = useState('100000');
  const [sendTargetId, setSendTargetId] = useState('');
  const [sendAmount, setSendAmount] = useState('100');
  const [isSending, setIsSending] = useState(false);
  const [sendStatus, setSendStatus] = useState<{ ok: boolean; message: string } | null>(null);

  const sendTargetValid = /^\d{3,20}$/.test(sendTargetId.trim());
  const sendAmountValue = Number(sendAmount);
  const sendAmountValid = Number.isInteger(sendAmountValue) && sendAmountValue > 0;

  const handleSendNeon = async () => {
    if (!sendTargetValid || !sendAmountValid || isSending) return;
    setIsSending(true);
    setSendStatus(null);
    const targetId = sendTargetId.trim();
    try {
      const { newBalance } = await adminSendNeon(targetId, sendAmountValue);
      setSendStatus({
        ok: true,
        message: `Sent ${sendAmountValue.toLocaleString()} NEON to ${targetId} — their balance: ${newBalance.toLocaleString()}`,
      });
    } catch (err) {
      setSendStatus({ ok: false, message: err instanceof Error ? err.message : 'Transfer failed' });
    } finally {
      setIsSending(false);
    }
  };

  const handleGrantNeon = () => {
    const amount = Number(neonInput);
    if (Number.isFinite(amount) && amount > 0) adminGrantNeon(amount);
  };

  const handleGrantScrap = () => {
    const amount = Number(scrapInput);
    if (Number.isFinite(amount) && amount > 0) adminGrantScrap(amount);
  };

  return (
    <div className="rounded-xl border-2 border-danger-red/50 bg-danger-red/5 p-4">
      <p className="flex items-center gap-1.5 font-display text-xs font-medium text-danger-red">
        <ShieldAlert className="h-3.5 w-3.5" strokeWidth={2} />
        Admin Panel
      </p>

      <div className="mt-3 flex items-center gap-2">
        <input
          type="number"
          value={neonInput}
          onChange={(event) => setNeonInput(event.target.value)}
          className="w-full rounded-lg border border-neutral-700 bg-black/40 px-2.5 py-1.5 font-mono text-xs text-neon-magenta outline-none focus:border-neon-magenta/60"
        />
        <button
          type="button"
          onClick={handleGrantNeon}
          className="shrink-0 rounded-lg border border-neon-magenta bg-neon-magenta/10 px-3 py-1.5 font-mono text-xs font-bold uppercase tracking-wide text-neon-magenta"
        >
          + NEON
        </button>
      </div>

      <div className="mt-2 flex items-center gap-2">
        <input
          type="number"
          value={scrapInput}
          onChange={(event) => setScrapInput(event.target.value)}
          className="w-full rounded-lg border border-neutral-700 bg-black/40 px-2.5 py-1.5 font-mono text-xs text-scrap outline-none focus:border-scrap/60"
        />
        <button
          type="button"
          onClick={handleGrantScrap}
          className="shrink-0 rounded-lg border border-scrap bg-scrap/10 px-3 py-1.5 font-mono text-xs font-bold uppercase tracking-wide text-scrap"
        >
          + SCRAP
        </button>
      </div>

      <div className="mt-4 border-t border-danger-red/20 pt-3">
        <p className="font-mono text-[11px] uppercase tracking-wider text-neutral-400">Send NEON to a player</p>
        <input
          type="text"
          inputMode="numeric"
          placeholder="Telegram ID, e.g. 123456789"
          value={sendTargetId}
          onChange={(event) => {
            setSendTargetId(event.target.value.replace(/[^\d]/g, ''));
            setSendStatus(null);
          }}
          className="mt-2 w-full rounded-lg border border-neutral-700 bg-black/40 px-2.5 py-1.5 font-mono text-xs text-neutral-100 outline-none placeholder:text-neutral-600 focus:border-neon-magenta/60"
        />
        <div className="mt-2 flex items-center gap-2">
          <input
            type="number"
            min={1}
            step={1}
            value={sendAmount}
            onChange={(event) => {
              setSendAmount(event.target.value);
              setSendStatus(null);
            }}
            className="w-full rounded-lg border border-neutral-700 bg-black/40 px-2.5 py-1.5 font-mono text-xs text-neon-magenta outline-none focus:border-neon-magenta/60"
          />
          <button
            type="button"
            onClick={handleSendNeon}
            disabled={!sendTargetValid || !sendAmountValid || isSending}
            className="shrink-0 rounded-lg border border-neon-magenta bg-neon-magenta/10 px-3 py-1.5 font-mono text-xs font-bold uppercase tracking-wide text-neon-magenta disabled:cursor-not-allowed disabled:opacity-40"
          >
            {isSending ? 'Sending…' : 'Send'}
          </button>
        </div>
        {sendStatus && (
          <p className={`mt-2 font-mono text-[11px] ${sendStatus.ok ? 'text-toxic-green' : 'text-danger-red'}`}>
            {sendStatus.message}
          </p>
        )}
      </div>

      <div className="mt-3 flex items-center justify-between gap-2">
        <button
          type="button"
          onClick={adminPrevCar}
          className="flex-1 rounded-lg border border-neutral-700 bg-black/30 py-2 font-mono text-xs font-bold uppercase tracking-wide text-neutral-300"
        >
          ◀ Prev Car
        </button>
        <span className="shrink-0 font-mono text-[11px] text-neutral-500">
          {car.name} (T{carTier})
        </span>
        <button
          type="button"
          onClick={adminNextCar}
          className="flex-1 rounded-lg border border-neutral-700 bg-black/30 py-2 font-mono text-xs font-bold uppercase tracking-wide text-neutral-300"
        >
          Next Car ▶
        </button>
      </div>
    </div>
  );
}

interface LockedActionButtonProps {
  icon: LucideIcon;
  label: string;
  onClick: () => void;
}

/** Still visually "locked" (matches the old Deposit/Withdraw ActionCard look) but genuinely
 * clickable now — Withdraw needs to explain *why* it's locked (the TGE message), not just show
 * a static "Soon" badge with nothing behind it. */
function LockedActionButton({ icon: Icon, label, onClick }: LockedActionButtonProps) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="flex flex-col items-center gap-2 rounded-xl border border-neutral-800 bg-bg-panel/60 p-4 opacity-80 transition-opacity hover:opacity-100"
    >
      <Icon className="h-6 w-6 text-neutral-400" strokeWidth={1.75} />
      <p className="text-xs font-bold uppercase tracking-wide text-neutral-400">{label}</p>
      <span className="flex items-center gap-1 rounded-full border border-neutral-700 bg-black/40 px-2 py-0.5 text-[10px] uppercase tracking-wider text-neutral-500">
        <Lock className="h-3 w-3" strokeWidth={2} />
        Soon
      </span>
    </button>
  );
}
