/** Toast for request outcomes. Errors stay until dismissed; successes fade after four seconds. */
import { useEffect } from 'react';
import type { Notice as NoticeData } from '../../hooks/useDispatchController';

export function Notice({ notice, onDismiss }: { notice: NoticeData | null; onDismiss: () => void }) {
  useEffect(() => {
    if (!notice || notice.kind === 'error') return;
    const timer = setTimeout(onDismiss, 4000);
    return () => clearTimeout(timer);
  }, [notice, onDismiss]);

  return (
    <div aria-live="polite" className="fixed bottom-4 left-1/2 z-40 w-[min(720px,calc(100vw-32px))] -translate-x-1/2">
      {notice ? (
        <div role={notice.kind === 'error' ? 'alert' : 'status'}
          className={`flex items-center gap-2.5 rounded-md border py-2 pr-2 pl-3.5 shadow-lg ${notice.kind === 'error'
            ? 'border-[#f1c4bf] bg-danger-bg text-danger' : 'border-[#b7dcc8] bg-ok-bg text-ok'}`}>
          {notice.code ? <code className="rounded bg-black/5 px-1.5 py-px text-[11px] font-bold">{notice.code}</code> : null}
          <span className="flex-1">{notice.message}</span>
          <button type="button" className="btn btn-ghost px-2 text-lg" aria-label="Dismiss" onClick={onDismiss}>×</button>
        </div>
      ) : null}
    </div>
  );
}
