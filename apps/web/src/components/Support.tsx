import { useEffect, useState } from 'react';
import { branding } from '../lib/branding';
import { useStore } from '../store';
import { Modal } from './ui';

const isPayPal = (url: string) => /^https:\/\/(www\.)?paypal\.(me|com)\//i.test(url);

/**
 * "Buy me a coffee": present but quiet.
 *  - a small link in the landscapes footer and in the keyboard-shortcuts dialog,
 *  - one small, dismissible card after the user got real value out of the app (an export or an
 *    applied AI sync), at most once, snoozed for 60 days on "Not now", gone for good on
 *    "Don't ask again" or after they open the support link.
 * Never shown when the deployment has no support link (white labeling) or in read-only views.
 */

const KEY = 'archlens.support';
const MOMENTS_BEFORE_NUDGE = 2;
const SNOOZE_MS = 60 * 24 * 60 * 60 * 1000;

interface NudgeState {
  moments: number;
  snoozedUntil?: number;
  done?: boolean;
}

function load(): NudgeState {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? 'null') as NudgeState | null;
    return v && typeof v.moments === 'number' ? v : { moments: 0 };
  } catch {
    return { moments: 0 };
  }
}

function save(s: NudgeState) {
  try {
    localStorage.setItem(KEY, JSON.stringify(s));
  } catch {
    // Storage unavailable (private mode): the card may simply show again next time.
  }
}

export function supportEnabled(): boolean {
  return !!branding().supportUrl;
}

/** Call after something useful succeeded. May show the support card, once. */
export function noteValueMoment(now = Date.now()) {
  if (!supportEnabled()) return;
  const s = load();
  s.moments += 1;
  save(s);
  if (s.done || (s.snoozedUntil && s.snoozedUntil > now)) return;
  if (s.moments >= MOMENTS_BEFORE_NUDGE) useStore.setState({ supportNudge: true });
}

function finishNudge(how: 'snooze' | 'never') {
  const s = load();
  if (how === 'never') s.done = true;
  else {
    s.snoozedUntil = Date.now() + SNOOZE_MS;
    s.moments = 0;
  }
  save(s);
  useStore.setState({ supportNudge: false });
}

function Cup({ className = '' }: { className?: string }) {
  return (
    <span aria-hidden className={className}>
      ☕
    </span>
  );
}

/** The dialog with the QR code and the link. */
export function SupportDialog({ onClose }: { onClose: () => void }) {
  const b = branding();
  // The QR code library loads with the dialog, not with every page.
  const [qr, setQr] = useState<{ src: string; link: string } | null>(null);
  useEffect(() => {
    let live = true;
    void import('../lib/qr').then(
      (m) =>
        live &&
        setQr({
          src: b.supportQrUrl || m.paymentQrDataUrl(b.supportUrl),
          link: m.prettyLink(b.supportUrl),
        }),
    );
    return () => {
      live = false;
    };
  }, [b.supportQrUrl, b.supportUrl]);
  return (
    <Modal title="Buy me a coffee" onClose={onClose}>
      <div className="space-y-3 text-sm text-slate-600 dark:text-slate-300">
        <p>
          {b.name} is free and open source, built in spare time. If it saves you time, a coffee is a
          lovely thank-you. Nothing is held back either way.
        </p>
        {qr ? (
          <img
            src={qr.src}
            alt={`QR code for ${qr.link}: scan it with your phone camera`}
            className="mx-auto w-56 rounded-xl shadow-sm"
            data-testid="support-qr"
          />
        ) : (
          <div className="mx-auto aspect-square w-56 rounded-xl bg-slate-100 dark:bg-slate-800" />
        )}
        <div className="text-center">
          <a
            href={b.supportUrl}
            target="_blank"
            rel="noreferrer"
            className={`inline-flex items-center gap-1.5 rounded-full px-4 py-1.5 font-semibold text-white ${
              isPayPal(b.supportUrl)
                ? 'bg-[#0070e0] hover:bg-[#003087]'
                : 'bg-brand-600 hover:bg-brand-700'
            }`}
            data-testid="support-link"
            onClick={() => finishNudge('never')}
          >
            <Cup /> Open {isPayPal(b.supportUrl) ? 'PayPal' : 'the link'}
          </a>
        </div>
        <p className="text-center text-xs text-slate-400">Thank you, it genuinely helps.</p>
      </div>
    </Modal>
  );
}

/** A small text link that opens the support dialog. Renders nothing when support is off. */
export function SupportLink({ className = '' }: { className?: string }) {
  const [open, setOpen] = useState(false);
  if (!supportEnabled()) return null;
  return (
    <>
      <button
        type="button"
        className={`inline-flex items-center gap-1 underline-offset-2 hover:text-brand-600 hover:underline dark:hover:text-brand-300 ${className}`}
        onClick={() => setOpen(true)}
        data-testid="support-open"
      >
        <Cup /> Buy me a coffee
      </button>
      {open && <SupportDialog onClose={() => setOpen(false)} />}
    </>
  );
}

/** The one-time card shown after a value moment (bottom-left, out of the way). */
export function SupportNudge() {
  const visible = useStore((s) => s.supportNudge);
  const [dialog, setDialog] = useState(false);
  if (!supportEnabled()) return null;
  return (
    <>
      {visible && !dialog && (
        <div
          role="complementary"
          aria-label="Support"
          data-testid="support-nudge"
          className="fixed bottom-4 left-4 z-40 w-72 animate-[pop_160ms_ease-out] rounded-xl border border-slate-200 bg-white p-3 text-sm shadow-lg dark:border-slate-700 dark:bg-slate-900"
        >
          <div className="flex gap-2.5">
            <Cup className="text-xl leading-none" />
            <div className="min-w-0">
              <p className="text-slate-700 dark:text-slate-200">
                Glad that worked. If {branding().name} saves you time, you can buy me a coffee.
              </p>
              <div className="mt-2 flex flex-wrap gap-x-3 gap-y-1 text-xs">
                <button
                  type="button"
                  className="font-medium text-brand-600 hover:underline dark:text-brand-300"
                  onClick={() => setDialog(true)}
                >
                  Show the QR code
                </button>
                <button
                  type="button"
                  className="text-slate-500 hover:underline"
                  onClick={() => finishNudge('snooze')}
                >
                  Not now
                </button>
                <button
                  type="button"
                  className="text-slate-400 hover:underline"
                  onClick={() => finishNudge('never')}
                >
                  Don&apos;t ask again
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
      {dialog && (
        <SupportDialog
          onClose={() => {
            setDialog(false);
            finishNudge('never');
          }}
        />
      )}
    </>
  );
}
