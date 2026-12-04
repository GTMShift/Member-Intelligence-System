import { useCallback, useEffect, useState } from 'react';
import { HeaderActions } from '../components/HeaderActions';
import {
  decideMemberAccessRequest,
  fetchMemberAccessRequests,
  type MemberAccessRequest,
  type MemberAccessRequestStatus,
} from '../api/memberAccessRequestsApi';

function displayValue(value: unknown): string {
  if (value === null || value === undefined || value === '') return '—';
  if (typeof value === 'boolean') return value ? 'Yes' : 'No';
  if (Array.isArray(value)) return value.map(displayValue).join(', ');
  if (typeof value === 'object') return JSON.stringify(value);
  return String(value);
}

function labelFor(key: string): string {
  return key.replace(/_/g, ' ').replace(/\b\w/g, (char) => char.toUpperCase());
}

const STATUS_STYLES: Record<MemberAccessRequestStatus, string> = {
  pending: 'bg-amber-100 text-amber-900',
  reviewed: 'bg-amber-100 text-amber-900',
  approved: 'bg-emerald-100 text-emerald-900',
  rejected: 'bg-rose-100 text-rose-900',
};

const DECIDED_REQUEST_VISIBILITY_MS = 24 * 60 * 60 * 1000;

// Hide completed decisions from this queue after a day; the request and its decision remain stored.
function decidedRequestExpiresAt(request: MemberAccessRequest): number | null {
  if (request.status !== 'approved' && request.status !== 'rejected') return null;
  const decidedAt = Date.parse(request.reviewed_at ?? request.submitted_at);
  return Number.isFinite(decidedAt) ? decidedAt + DECIDED_REQUEST_VISIBILITY_MS : null;
}

export function MemberAccessRequestsAdminPage() {
  const [requests, setRequests] = useState<MemberAccessRequest[]>([]);
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());

  const visibleRequests = requests.filter((request) => {
    const expiresAt = decidedRequestExpiresAt(request);
    return expiresAt === null || now < expiresAt;
  });
  const nextDecidedExpiry = requests.reduce<number | null>((next, request) => {
    const expiresAt = decidedRequestExpiresAt(request);
    if (expiresAt === null || expiresAt <= now) return next;
    return next === null || expiresAt < next ? expiresAt : next;
  }, null);

  const reload = useCallback(async () => {
    try {
      setRequests(await fetchMemberAccessRequests());
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load access requests.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    let active = true;
    fetchMemberAccessRequests()
      .then((items) => { if (active) setRequests(items); })
      .catch((err) => {
        if (active) setError(err instanceof Error ? err.message : 'Could not load access requests.');
      })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, []);

  useEffect(() => {
    if (nextDecidedExpiry === null) return;
    const timer = window.setTimeout(
      () => setNow(Date.now()),
      Math.max(0, nextDecidedExpiry - Date.now()),
    );
    return () => window.clearTimeout(timer);
  }, [nextDecidedExpiry]);

  const decide = async (request: MemberAccessRequest, decision: 'approved' | 'rejected') => {
    setBusyId(request.id);
    setError(null);
    try {
      await decideMemberAccessRequest(request.id, decision, notes[request.id] ?? '');
      await reload();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not update this request.');
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="flex min-h-screen flex-col bg-surface">
      <header className="bg-charcoal">
        <div className="mx-auto flex max-w-[90rem] items-center justify-between gap-3 px-4 py-4 sm:px-6">
          <div className="min-w-0">
            <h1 className="text-base font-semibold text-white sm:text-lg">SolutionExec Member Intelligence Platform</h1>
            <p className="text-sm text-white/60">Member access requests</p>
          </div>
          <HeaderActions />
        </div>
      </header>

      <main className="mx-auto w-full max-w-[90rem] flex-1 px-4 py-8 sm:px-6">
        <div className="mb-6 rounded-xl border border-amber-200 bg-amber-50 px-5 py-4 text-sm leading-6 text-amber-950">
          Accept creates or reuses the member record and links the applicant’s account. Approved and rejected requests are hidden here after 24 hours; pending requests remain until decided. Request history and member access are retained.
        </div>

        {error && <p role="alert" className="mb-5 rounded-lg bg-rose-50 px-4 py-3 text-sm text-rose-800">{error}</p>}
        {loading ? (
          <p className="text-sm text-slate-600">Loading requests…</p>
        ) : visibleRequests.length === 0 ? (
          <div className="rounded-xl border border-slate-200 bg-white p-8 text-sm text-slate-600">
            {requests.length === 0 ? 'There are no member access requests yet.' : 'There are no requests to display.'}
          </div>
        ) : (
          <div className="space-y-5">
            {visibleRequests.map((request) => {
              const submitted = request.submitted_data ?? {};
              const name = `${displayValue(submitted.first_name)} ${displayValue(submitted.last_name)}`;
              return (
                <article key={request.id} className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm sm:p-6">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div>
                      <h2 className="text-lg font-semibold text-slate-900">{name}</h2>
                      <p className="mt-1 text-sm text-slate-600">{request.email}</p>
                      <p className="mt-1 text-xs text-slate-500">Submitted {new Date(request.submitted_at).toLocaleString()}</p>
                    </div>
                    <span className={`rounded-full px-3 py-1 text-xs font-semibold capitalize ${STATUS_STYLES[request.status]}`}>
                    {request.status === 'reviewed' ? 'Decision needed' : request.status}
                    </span>
                  </div>

                  <details className="mt-5 rounded-lg border border-slate-200 bg-slate-50 px-4 py-3">
                    <summary className="cursor-pointer text-sm font-medium text-slate-800">View submitted profile details</summary>
                    <dl className="mt-4 grid gap-x-6 gap-y-3 sm:grid-cols-2 lg:grid-cols-3">
                      {Object.entries(submitted).map(([key, value]) => (
                        <div key={key} className="min-w-0">
                          <dt className="text-xs font-semibold text-slate-500">{labelFor(key)}</dt>
                          <dd className="mt-0.5 break-words text-sm text-slate-900">{displayValue(value)}</dd>
                        </div>
                      ))}
                    </dl>
                  </details>

                  {request.review_note && <p className="mt-4 text-sm text-slate-600">Decision note: {request.review_note}</p>}
                  {(request.status === 'pending' || request.status === 'reviewed') && (
                    <div className="mt-5 border-t border-slate-100 pt-4">
                      <label className="block text-xs font-medium text-slate-600" htmlFor={`note-${request.id}`}>Decision note (optional)</label>
                      <textarea
                        id={`note-${request.id}`}
                        rows={2}
                        maxLength={1000}
                        value={notes[request.id] ?? ''}
                        onChange={(event) => setNotes((current) => ({ ...current, [request.id]: event.target.value }))}
                        className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-slate-500 focus:outline-none"
                      />
                      <div className="mt-3 flex flex-wrap gap-2">
                        <button type="button" disabled={busyId === request.id} onClick={() => void decide(request, 'approved')} className="rounded-lg bg-charcoal px-4 py-2 text-sm font-medium text-white disabled:opacity-50">
                          {busyId === request.id ? 'Saving…' : 'Accept and add member'}
                        </button>
                        <button type="button" disabled={busyId === request.id} onClick={() => void decide(request, 'rejected')} className="rounded-lg border border-rose-200 px-4 py-2 text-sm font-medium text-rose-800 hover:bg-rose-50 disabled:opacity-50">
                          Reject
                        </button>
                      </div>
                    </div>
                  )}
                </article>
              );
            })}
          </div>
        )}
      </main>
    </div>
  );
}
