import { useState } from 'react';
import { Download, Share, X } from 'lucide-react';
import { usePWAInstall } from '../pwa/usePWA';

export function PWAInstallButton() {
  const { isInstallable, isInstalled, isIOS, install } = usePWAInstall();
  const [showIOSGuide, setShowIOSGuide] = useState(false);

  if (isInstalled) {
    return null;
  }

  if (isInstallable) {
    return (
      <button
        type="button"
        onClick={() => void install()}
        className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-semibold text-slate-950 bg-amber-400 hover:bg-amber-300 shadow-lg transition-colors cursor-pointer whitespace-nowrap"
      >
        <Download className="w-3.5 h-3.5" />
        Install App
      </button>
    );
  }

  if (isIOS) {
    return (
      <>
        <button
          type="button"
          onClick={() => setShowIOSGuide(true)}
          className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-medium text-slate-100 border border-white/15 hover:border-amber-400/60 shadow-lg transition-colors cursor-pointer whitespace-nowrap"
          style={{ backgroundColor: 'rgba(15, 23, 42, 0.84)' }}
        >
          <Download className="w-3.5 h-3.5 text-amber-300" />
          Install App
        </button>

        {showIOSGuide && (
          <div
            className="fixed inset-0 z-50 flex items-center justify-center p-4"
            style={{ backgroundColor: 'rgba(2, 6, 23, 0.72)' }}
          >
            <div
              className="w-full max-w-sm rounded-2xl border border-white/15 p-5 shadow-2xl text-slate-100"
              style={{ backgroundColor: 'rgba(15, 23, 42, 0.96)' }}
            >
              <div className="flex items-center justify-between gap-3 mb-2">
                <h3
                  className="text-base font-semibold text-white"
                  style={{ fontFamily: 'var(--font-display)' }}
                >
                  Install Aether Island
                </h3>
                <button
                  type="button"
                  onClick={() => setShowIOSGuide(false)}
                  aria-label="Close install instructions"
                  className="p-1 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
              <p className="text-xs text-slate-300 leading-relaxed">
                Add to your Home Screen to play offline with zero Safari toolbar:
              </p>
              <ol className="mt-3 space-y-2 text-xs text-slate-200">
                <li className="flex items-center gap-2">
                  <span className="inline-flex items-center justify-center w-5 h-5 rounded-md bg-slate-800 text-amber-300 font-semibold shrink-0">
                    1
                  </span>
                  <span>
                    Tap the <Share className="inline w-3.5 h-3.5 text-cyan-300 mx-0.5" />{' '}
                    <strong>Share</strong> button in Safari.
                  </span>
                </li>
                <li className="flex items-center gap-2">
                  <span className="inline-flex items-center justify-center w-5 h-5 rounded-md bg-slate-800 text-amber-300 font-semibold shrink-0">
                    2
                  </span>
                  <span>
                    Choose <strong>Add to Home Screen</strong>.
                  </span>
                </li>
              </ol>
              <button
                type="button"
                onClick={() => setShowIOSGuide(false)}
                className="mt-4 w-full py-2 rounded-lg text-xs font-semibold text-slate-950 bg-amber-400 hover:bg-amber-300 cursor-pointer"
              >
                Got it
              </button>
            </div>
          </div>
        )}
      </>
    );
  }

  return null;
}
