import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { getMember } from '../api/membersApi';
import { updateMemberAsAdmin, type AdminUpdateMemberInput } from '../api/adminUpdateMember';
import { calculateFitScore, suggestIcpBucket, type IcpBucketSuggestion } from '../api/icpScoring';
import { createNotification } from '../api/notificationsApi';
import { useAuth } from '../context/authShared';
import type { EnrichmentResult, MemberDataEntry, MemberDetail } from '../types/api';
import { formatPhone, formatTimestamp, fullName, latestTimestamp } from '../utils/format';
import { formatEmploymentDate } from '../lib/employmentForm';
import { formatEnrichmentStartDate, normalizeFullEnrichRecord } from '../utils/enrichment';
import { EnrichmentReviewPanel } from './EnrichmentReviewPanel';
import { InteractionTimeline } from './InteractionTimeline';
import { ScoreBreakdownCard } from './ScoreBreakdownCard';
import { authenticatedFetch } from '../lib/authenticatedFetch';

function summarizeEnrichmentResult(result: EnrichmentResult): string {
  const contact = result.contact;
  const position = contact?.profile?.position;
  const parts: string[] = [];
  if (contact?.most_probable_email) {
    parts.push(`Work email: ${contact.most_probable_email}`);
  }
  if (contact?.most_probable_phone) {
    parts.push(`Phone: ${contact.most_probable_phone}`);
  }
  if (position?.title) {
    parts.push(`Job title: ${position.title}`);
  }
  if (position?.seniority) {
    parts.push(`Seniority: ${position.seniority}`);
  }
  const jobStart = formatEnrichmentStartDate(position?.start_at);
  if (jobStart) {
    parts.push(`Job start: ${jobStart}`);
  }
  if (position?.company?.name) {
    parts.push(`Company: ${position.company.name}`);
  }
  if (contact?.profile?.location) {
    parts.push(`Location: ${contact.profile.location}`);
  }
  return parts.length > 0 ? parts.join('; ') : 'No new fields returned';
}

// NOTE: aligned to the icp_bucket enum from migration 021 / Meghan's taxonomy.
// If these values drift from the DB enum, the bucket <select> will silently
// fail to persist on save (Postgres will reject the enum value).
const BUCKET_OPTIONS = [
  { value: '', label: 'Select a category' },
  { value: 'primary_icp', label: 'Primary ICP' },
  { value: 'secondary_icp', label: 'Secondary ICP' },
  { value: 'watchlist', label: 'Watchlist' },
  { value: 'between_jobs', label: 'Between Jobs' },
  { value: 'consultant', label: 'Consultant' },
  { value: 'partner_sponsor', label: 'Partner / Sponsor' },
  { value: 'icp_no', label: 'Not ICP' },
  { value: 'manual_review', label: 'Manual Review' },
] as const;

const BUCKET_LABELS: Record<string, string> = Object.fromEntries(
  BUCKET_OPTIONS.filter((o) => o.value).map((o) => [o.value, o.label]),
);

// Buckets that support fit scoring
const SCORED_BUCKETS = ['primary_icp', 'secondary_icp'];

// NOTE: aligned to the seniority tiers used by calculate_fit_score's scoring
// table (Global VP/SVP=50, VP=45, Senior Director=35, Director=30). If the
// member_profile.seniority_level column still stores the old labels
// (C-Suite / Manager / Individual Contributor), this dropdown and the
// scoring function will disagree — reconcile before shipping.
const SENIORITY_OPTIONS = [
  { value: '', label: 'Select seniority' },
  { value: 'C-Suite', label: 'C-Suite' },
  { value: 'Global VP', label: 'Global VP' },
  { value: 'SVP', label: 'SVP' },
  { value: 'VP', label: 'VP' },
  { value: 'Senior Director', label: 'Senior Director' },
  { value: 'Director', label: 'Director' },
  { value: 'Senior Manager', label: 'Senior Manager' },
  { value: 'Manager', label: 'Manager' },
  { value: 'Team Lead', label: 'Team Lead' },
  { value: 'Senior Individual Contributor', label: 'Senior Individual Contributor' },
  { value: 'Individual Contributor', label: 'Individual Contributor' },
] as const;

type EditFormState = {
  first_name: string;
  last_name: string;
  linkedin_url: string;
  phone: string;
  job_title: string;
  current_job_start_date: string;
  seniority_level: string;
  company_name: string;
  country: string;
  state_region: string;
  city: string;
  bucket: string;
  fit_score: string;
  tag_note: string;
};

function normalizeLinkedInUrl(input: string): string {
  let url = input.trim();
  if (!url) return url;
  url = url.replace(/^https?:\/\//i, '');
  if (!/^www\./i.test(url)) {
    url = `www.${url}`;
  }
  return `https://${url}`;
}

interface MemberProfileCardProps {
  memberId: string;
}

interface ProfileField {
  label: string;
  value: string | null | undefined;
}

// Labels and values sit in a constrained two-column grid so each value stays
// close to its label instead of being pushed to the far edge of the card.
function FieldGrid({ fields, emptyMessage }: { fields: ProfileField[]; emptyMessage: string }) {
  const visible = fields.filter((f) => f.value);
  if (visible.length === 0) {
    return <p className="text-sm text-slate-500">{emptyMessage}</p>;
  }
  return (
    <dl className="max-w-2xl divide-y divide-slate-100">
      {visible.map((field) => (
        <div
          key={field.label}
          className="grid grid-cols-[7rem_minmax(0,1fr)] gap-3 py-1.5 sm:grid-cols-[10rem_minmax(0,1fr)] sm:gap-4"
        >
          <dt className="text-sm text-slate-500">{field.label}</dt>
          <dd className="break-words text-sm text-slate-900">{field.value}</dd>
        </div>
      ))}
    </dl>
  );
}

function TierSection({
  title,
  description,
  tierColor,
  action,
  children,
}: {
  title: string;
  description: string;
  tierColor: 'neutral' | 'sage' | 'orange';
  action?: React.ReactNode;
  children: React.ReactNode;
}) {
  const borderColors = {
    neutral: 'border-charcoal/15',
    sage: 'border-sage/30',
    orange: 'border-orange/25',
  };
  const badgeColors = {
    neutral: 'bg-charcoal/5 text-charcoal',
    sage: 'bg-sage-tint text-sage',
    orange: 'bg-orange/10 text-orange-dark',
  };
  return (
    <section className={`rounded-xl border ${borderColors[tierColor]} bg-white p-5`}>
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <h3 className="text-base font-semibold text-slate-900">{title}</h3>
        <span className={`rounded-full px-2 py-0.5 text-xs font-medium ${badgeColors[tierColor]}`}>
          {description}
        </span>
        {action && <div className="ml-auto">{action}</div>}
      </div>
      {children}
    </section>
  );
}

const FEEDBACK_PROMPT_LABELS: Record<string, string> = {
  challenge: 'What are your top 3 challenges right now?',
  event_feedback: 'Event feedback',
  interest: 'Personal interests',
  mandate: 'Team dynamics / mandates',
};

function FeedbackPrompts({
  entries,
  onReportCorrection,
}: {
  entries: MemberDataEntry[];
  onReportCorrection?: () => void;
}) {
  const feedbackEntries = entries.filter(
    (e) =>
      e.tier === 'user_editable' &&
      ['challenge', 'event_feedback', 'interest', 'mandate'].includes(e.category),
  );
  if (feedbackEntries.length === 0) {
    return (
      <div className="flex flex-col items-start gap-3 rounded-lg border border-dashed border-slate-300 p-4 sm:flex-row sm:items-center sm:justify-between">
        <p className="text-sm text-slate-500">
          {onReportCorrection
            ? 'You haven’t sent any feedback or corrections yet. If something on your profile is wrong, let us know.'
            : 'This member hasn’t sent any feedback or corrections yet.'}
        </p>
        {onReportCorrection && (
          <button
            type="button"
            onClick={onReportCorrection}
            className="shrink-0 whitespace-nowrap rounded-md border border-slate-300 bg-white px-3 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-50"
          >
            Report a correction
          </button>
        )}
      </div>
    );
  }
  const grouped = feedbackEntries.reduce<Record<string, MemberDataEntry[]>>((acc, entry) => {
    if (!acc[entry.category]) acc[entry.category] = [];
    acc[entry.category].push(entry);
    return acc;
  }, {});
  return (
    <div className="space-y-4">
      {Object.entries(grouped).map(([category, items]) => (
        <div key={category} className="rounded-lg border-2 border-sage/30 bg-sage-tint/50 p-4">
          <h4 className="text-sm font-semibold text-sage">
            {FEEDBACK_PROMPT_LABELS[category] ?? category}
          </h4>
          <ul className="mt-3 space-y-3">
            {items
              .sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime())
              .map((entry) => (
                <li key={entry.id} className="border-l-2 border-sage/50 py-0.5 pl-3" style={{ borderRadius: 0 }}>
                  <FeedbackEntryContent entry={entry} />
                  <p className="mt-2 text-xs text-slate-400">
                    Submitted {formatTimestamp(entry.created_at)}
                    {entry.logged_by ? ` · ${entry.logged_by}` : ''}
                  </p>
                </li>
              ))}
          </ul>
        </div>
      ))}
    </div>
  );
}

function FeedbackEntryContent({ entry }: { entry: MemberDataEntry }) {
  const { data, category } = entry;
  if (category === 'event_feedback') {
    const question = typeof data.question === 'string' ? data.question : null;
    const answer = typeof data.answer === 'string' ? data.answer : null;
    return (
      <div>
        {question && <p className="text-xs font-medium text-slate-500">{question}</p>}
        {answer && <p className="mt-1 text-sm text-slate-900">{answer}</p>}
      </div>
    );
  }
  const text = typeof data.text === 'string' ? data.text : JSON.stringify(data);
  return <p className="text-sm text-slate-900">{text}</p>;
}

function AdminDataEntry({ entry }: { entry: MemberDataEntry }) {
  const { category } = entry;
  const categoryLabels: Record<string, string> = {
    note: 'Note',
    transcript: 'Transcript',
    flag: 'Flag',
  };
  return (
    <div className="border-l-2 border-orange/40 py-0.5 pl-3" style={{ borderRadius: 0 }}>
      <p className="text-xs font-semibold text-orange-dark">
        {categoryLabels[category] ?? category}
      </p>
      <AdminEntryContent entry={entry} />
      <p className="mt-2 text-xs text-slate-400">
        {formatTimestamp(entry.created_at)}
        {entry.logged_by ? ` · ${entry.logged_by}` : ''}
      </p>
    </div>
  );
}

function AdminEntryContent({ entry }: { entry: MemberDataEntry }) {
  const { data, category } = entry;
  if (category === 'transcript') {
    const source = typeof data.source === 'string' ? data.source : null;
    const text = typeof data.text === 'string' ? data.text : null;
    return (
      <div className="mt-1">
        {source && <p className="text-xs text-slate-500">Source: {source}</p>}
        {text && <p className="mt-1 text-sm text-slate-900">{text}</p>}
      </div>
    );
  }
  if (category === 'flag') {
    const reason = typeof data.reason === 'string' ? data.reason : null;
    return <p className="mt-1 text-sm text-slate-900">{reason}</p>;
  }
  const text = typeof data.text === 'string' ? data.text : JSON.stringify(data);
  return <p className="mt-1 text-sm text-slate-900">{text}</p>;
}

function AvatarCircle({
  avatarUrl,
  firstName,
}: {
  avatarUrl: string | null | undefined;
  firstName: string;
}) {
  return (
    <div className="h-16 w-16 shrink-0 overflow-hidden rounded-full bg-slate-100 ring-1 ring-slate-200">
      {avatarUrl ? (
        <img src={avatarUrl} alt="" className="h-full w-full object-cover" />
      ) : (
        <div className="flex h-full w-full items-center justify-center text-xl font-medium text-slate-400">
          {firstName?.[0]?.toUpperCase() ?? '?'}
        </div>
      )}
    </div>
  );
}

// --- ICP Scoring Assistant ---------------------------------------------------
// FIX: calculateFitScore (which writes to DB as a side effect) is now only
// called inside approve(), never during runScoring(). Dismissing the
// suggestion no longer mutates fit_score.

function IcpScoringAssistant({
  memberId,
  currentBucket,
  currentFitScore,
  linkedinUrl,
  onApplied,
}: {
  memberId: string;
  currentBucket: string | null | undefined;
  currentFitScore: number | null | undefined;
  linkedinUrl: string | null | undefined;
  onApplied: () => Promise<void>;
}) {
  const { user } = useAuth();
  const [isRunning, setIsRunning] = useState(false);
  const [isApplying, setIsApplying] = useState(false);
  const [isFlagging, setIsFlagging] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [suggestion, setSuggestion] = useState<Omit<IcpBucketSuggestion, 'score'> | null>(null);
  const [manualBucket, setManualBucket] = useState('');
  const [showManualSelector, setShowManualSelector] = useState(false);

  const isManualReview = suggestion?.bucket === 'manual_review';
  const alreadyFlagged = currentBucket === 'manual_review';

  const runScoring = async () => {
    setIsRunning(true);
    setError(null);
    setManualBucket('');
    setShowManualSelector(false);
    try {
      const bucketSuggestion = await suggestIcpBucket(memberId);
      setSuggestion(bucketSuggestion);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to run ICP scoring.');
    } finally {
      setIsRunning(false);
    }
  };

  const dismiss = () => {
    if (isManualReview) {
      // Already showing the selector in the suggestion card — just clear
      setSuggestion(null);
      setManualBucket('');
      setError(null);
    } else {
      // Show manual selector so admin can override the suggestion
      setShowManualSelector(true);
      setManualBucket('');
      setError(null);
    }
  };

  const cancelManual = () => {
    setShowManualSelector(false);
    setSuggestion(null);
    setManualBucket('');
    setError(null);
  };

  const flagForReview = async () => {
    if (!user?.id) return;
    setIsFlagging(true);
    setError(null);
    try {
      const input: AdminUpdateMemberInput = { bucket: 'manual_review' };
      await updateMemberAsAdmin(memberId, input, user.id);
      await onApplied();
      setSuggestion(null);
      setShowManualSelector(false);
      setManualBucket('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to flag for review.');
    } finally {
      setIsFlagging(false);
    }
  };

  const approve = async (bucketOverride?: string) => {
    if (!user?.id) return;
    const bucketToApply = bucketOverride ?? (isManualReview ? manualBucket : suggestion?.bucket);
    if (!bucketToApply) {
      setError('Please select a bucket before applying.');
      return;
    }
    setIsApplying(true);
    setError(null);
    try {
      // Set bucket first so calculate_fit_score sees the correct bucket
      await updateMemberAsAdmin(memberId, { bucket: bucketToApply }, user.id);
  
      const fitScore = SCORED_BUCKETS.includes(bucketToApply)
        ? await calculateFitScore(memberId)
        : null;
  
      if (fitScore !== null) {
        await updateMemberAsAdmin(memberId, { fit_score: fitScore }, user.id);
      }
  
      await onApplied();
      setSuggestion(null);
      setManualBucket('');
      setShowManualSelector(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to apply suggestion.');
    } finally {
      setIsApplying(false);
    }
  };

  return (
    <div className="rounded-lg border border-amber-200 bg-amber-50/40 p-4">
      <div className="flex items-center justify-between gap-3">
        <div>
          <h4 className="text-xs font-semibold uppercase tracking-wide text-slate-600">
            ICP Scoring Assistant
          </h4>
          <p className="mt-0.5 text-xs text-slate-500">
            Current: {currentBucket ? (BUCKET_LABELS[currentBucket] ?? currentBucket) : 'Not classified'}
            {currentFitScore !== null && currentFitScore !== undefined ? ` · Score ${currentFitScore}` : ''}
          </p>
        </div>
        <div className="flex items-center gap-2">
          {!alreadyFlagged && (
            <button
              type="button"
              onClick={flagForReview}
              disabled={isFlagging || isRunning || isApplying}
              className="shrink-0 rounded-md border border-slate-300 bg-white px-3 py-1.5 text-sm font-medium text-slate-600 hover:bg-slate-50 disabled:opacity-50"
            >
              {isFlagging ? 'Flagging…' : 'Flag for review'}
            </button>
          )}
          <button
            type="button"
            onClick={runScoring}
            disabled={isRunning || isFlagging || isApplying}
            className="shrink-0 rounded-md border border-amber-300 bg-white px-3 py-1.5 text-sm font-medium text-amber-900 hover:bg-amber-100 disabled:opacity-50"
          >
            {isRunning ? 'Running…' : 'Run scoring'}
          </button>
        </div>
      </div>

      {error && (
        <p className="mt-3 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">
          {error}
        </p>
      )}

      {/* Scoring suggestion */}
      {suggestion && !showManualSelector && (
        <div className="mt-3 rounded-md border border-amber-200 bg-white p-3 space-y-3">
          <div>
            <p className="text-sm text-slate-900">
              Suggested bucket:{' '}
              <span className="font-semibold">
                {BUCKET_LABELS[suggestion.bucket] ?? suggestion.bucket}
              </span>
              {!isManualReview && SCORED_BUCKETS.includes(suggestion.bucket) && (
                <span className="ml-2 text-xs text-slate-400">· Fit score calculated on apply</span>
              )}
            </p>
            {suggestion.reason && (
              <p className="mt-1 text-xs text-slate-500">{suggestion.reason}</p>
            )}
          </div>

          {/* Manual review: LinkedIn + bucket selector */}
          {isManualReview && (
            <div className="rounded-md border border-orange/20 bg-orange/5 p-3 space-y-3">
              <p className="text-xs font-semibold text-orange-dark uppercase tracking-wide">
                Manual review required
              </p>
              {linkedinUrl ? (
                <a
                  href={linkedinUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 text-sm font-medium text-orange-dark hover:text-orange hover:underline"
                >
                  <svg className="h-4 w-4" viewBox="0 0 24 24" fill="currentColor">
                    <path d="M20.447 20.452h-3.554v-5.569c0-1.328-.027-3.037-1.852-3.037-1.853 0-2.136 1.445-2.136 2.939v5.667H9.351V9h3.414v1.561h.046c.477-.9 1.637-1.85 3.37-1.85 3.601 0 4.267 2.37 4.267 5.455v6.286zM5.337 7.433a2.062 2.062 0 0 1-2.063-2.065 2.064 2.064 0 1 1 2.063 2.065zm1.782 13.019H3.555V9h3.564v11.452zM22.225 0H1.771C.792 0 0 .774 0 1.729v20.542C0 23.227.792 24 1.771 24h20.451C23.2 24 24 23.227 24 22.271V1.729C24 .774 23.2 0 22.222 0h.003z" />
                  </svg>
                  View LinkedIn profile
                </a>
              ) : (
                <p className="text-xs text-slate-400">No LinkedIn URL on file.</p>
              )}
              <div className="flex flex-col gap-1.5">
                <label className="text-xs font-medium text-slate-600">
                  Select correct bucket <span className="text-red-500">*</span>
                </label>
                <select
                  value={manualBucket}
                  onChange={(e) => setManualBucket(e.target.value)}
                  className="rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-orange focus:outline-none"
                >
                  <option value="">Select a bucket…</option>
                  {BUCKET_OPTIONS.filter((o) => o.value && o.value !== 'manual_review').map((opt) => (
                    <option key={opt.value} value={opt.value}>{opt.label}</option>
                  ))}
                </select>
              </div>
            </div>
          )}

          <div className="flex gap-2">
            <button
              type="button"
              onClick={() => approve()}
              disabled={isApplying || (isManualReview && !manualBucket)}
              className="rounded-md bg-orange px-3 py-1.5 text-sm font-medium text-white hover:bg-orange-dark disabled:opacity-50"
            >
              {isApplying ? 'Applying…' : 'Apply'}
            </button>
            <button
              type="button"
              onClick={dismiss}
              disabled={isApplying}
              className="rounded-md border border-slate-300 bg-white px-3 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
            >
              Dismiss
            </button>
          </div>
        </div>
      )}

      {/* Manual selector — shown after dismissing */}
      {showManualSelector && (
        <div className="mt-3 rounded-md border border-slate-200 bg-white p-3 space-y-3">
          <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">
            Manually classify
          </p>
          {linkedinUrl && (
            <a
              href={linkedinUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 text-sm font-medium text-orange-dark hover:text-orange hover:underline"
            >
              <svg className="h-4 w-4" viewBox="0 0 24 24" fill="currentColor">
                <path d="M20.447 20.452h-3.554v-5.569c0-1.328-.027-3.037-1.852-3.037-1.853 0-2.136 1.445-2.136 2.939v5.667H9.351V9h3.414v1.561h.046c.477-.9 1.637-1.85 3.37-1.85 3.601 0 4.267 2.37 4.267 5.455v6.286zM5.337 7.433a2.062 2.062 0 0 1-2.063-2.065 2.064 2.064 0 1 1 2.063 2.065zm1.782 13.019H3.555V9h3.564v11.452zM22.225 0H1.771C.792 0 0 .774 0 1.729v20.542C0 23.227.792 24 1.771 24h20.451C23.2 24 24 23.227 24 22.271V1.729C24 .774 23.2 0 22.222 0h.003z" />
              </svg>
              View LinkedIn profile
            </a>
          )}
          <div className="flex flex-col gap-1.5">
            <label className="text-xs font-medium text-slate-600">
              Select bucket <span className="text-red-500">*</span>
            </label>
            <select
              value={manualBucket}
              onChange={(e) => setManualBucket(e.target.value)}
              className="rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-orange focus:outline-none"
            >
              <option value="">Select a bucket…</option>
              {BUCKET_OPTIONS.filter((o) => o.value && o.value !== 'manual_review').map((opt) => (
                <option key={opt.value} value={opt.value}>{opt.label}</option>
              ))}
            </select>
          </div>
          <div className="flex gap-2">
            <button
              type="button"
              onClick={() => approve(manualBucket)}
              disabled={isApplying || !manualBucket}
              className="rounded-md bg-orange px-3 py-1.5 text-sm font-medium text-white hover:bg-orange-dark disabled:opacity-50"
            >
              {isApplying ? 'Applying…' : 'Apply manually'}
            </button>
            <button
              type="button"
              onClick={cancelManual}
              disabled={isApplying}
              className="rounded-md border border-slate-300 bg-white px-3 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
            >
              Cancel
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

// ----------------------------------------------------------------------------

export function MemberProfileCard({ memberId }: MemberProfileCardProps) {
  const { role, isAdmin, user } = useAuth();
  const navigate = useNavigate();
  const [member, setMember] = useState<MemberDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [enriching, setEnriching] = useState(false);
  const [enrichError, setEnrichError] = useState<string | null>(null);
  const [enrichmentResult, setEnrichmentResult] = useState<EnrichmentResult | null>(null);
  const [isEditing, setIsEditing] = useState(false);
  const [editForm, setEditForm] = useState<EditFormState | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saveMessage, setSaveMessage] = useState<string | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);

  const loadMember = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await getMember(memberId, role);
      if (!data) {
        setError('Member not found.');
        setMember(null);
      } else {
        setMember(data);
      }
    } catch {
      setError('Failed to load member profile.');
      setMember(null);
    } finally {
      setLoading(false);
    }
  }, [memberId, role]);

  useEffect(() => {
    let cancelled = false;
    async function run() {
      await Promise.resolve();
      if (cancelled) return;
      setEnrichError(null);
      setEnriching(false);
      setEnrichmentResult(null);
      await loadMember();
    }
    void run();
    return () => {
      cancelled = true;
    };
  }, [loadMember]);

  const reloadMember = async () => {
    await loadMember();
  };

  const handleEnrich = async () => {
    setEnriching(true);
    setEnrichError(null);
    const memberName = member
      ? fullName(member.first_name, member.last_name)
      : 'Unknown member';
    try {
      const apiBase = import.meta.env.VITE_API_URL;
      if (!apiBase) {
        throw new Error('VITE_API_URL is not configured');
      }
      const startResponse = await authenticatedFetch(
        `${apiBase}/members/${memberId}/enrich`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ run_type: 'manual' }),
        },
      );
      if (!startResponse.ok) {
        let details = 'Failed to start enrichment';
        try {
          const errBody = await startResponse.json();
          details = errBody.details || errBody.error || details;
        } catch {
          // ignore non-JSON error bodies
        }
        throw new Error(details);
      }
      const startData = await startResponse.json();
      const enrichmentId = startData.enrichment_id as string | undefined;
      if (!enrichmentId) {
        throw new Error('No enrichment_id returned');
      }
      const pollIntervalMs = 5_000;
      const maxAttempts = 36;
      let finishedResult: EnrichmentResult | null = null;
      for (let attempt = 0; attempt < maxAttempts; attempt++) {
        await new Promise((resolve) => setTimeout(resolve, pollIntervalMs));
        const statusResponse = await authenticatedFetch(
          `${apiBase}/enrich/status/${enrichmentId}`,
        );
        if (!statusResponse.ok) {
          throw new Error('Failed to fetch enrichment status');
        }
        const pollingResponse = await statusResponse.json();
        if (pollingResponse.status === 'FINISHED') {
          const row = pollingResponse.datas?.[0] ?? pollingResponse.data?.[0] ?? null;
          finishedResult = {
            enrichment_id: enrichmentId,
            status: pollingResponse.status,
            contact: normalizeFullEnrichRecord(row),
          };
          break;
        }
      }
      if (!finishedResult) {
        const timeoutMessage = 'Enrichment is taking longer than expected — check back later';
        setEnrichError(timeoutMessage);
        await createNotification({
          type: 'enrichment_failed',
          title: 'Enrichment timed out',
          body: `${memberName}: enrichment did not finish within the expected window.`,
          member_id: memberId,
          member_name: memberName,
        });
        return;
      }
      const summary = summarizeEnrichmentResult(finishedResult);
      await createNotification({
        type: 'enrichment_complete',
        title: 'Enrichment complete',
        body: `${memberName}: enrichment finished. ${summary}. Open the profile to review and apply updates.`,
        member_id: memberId,
        member_name: memberName,
      });
      setEnrichmentResult(finishedResult);
    } catch (error) {
      const failMessage =
        error instanceof Error && error.message
          ? error.message
          : 'Enrichment failed — please try again later';
      setEnrichError(failMessage);
      await createNotification({
        type: 'enrichment_failed',
        title: 'Enrichment failed',
        body: `${memberName}: enrichment could not be completed. ${failMessage}`,
        member_id: memberId,
        member_name: memberName,
      });
    } finally {
      setEnriching(false);
    }
  };

  useEffect(() => {
    scrollRef.current?.scrollTo({ top: 0 });
  }, [memberId]);

  if (loading && !member) {
    return (
      <div className="flex h-full items-center justify-center">
        <p className="text-sm text-slate-500">Loading profile…</p>
      </div>
    );
  }

  if (error || !member) {
    return (
      <div className="flex h-full items-center justify-center">
        <p className="text-sm text-red-600">{error ?? 'Member not found.'}</p>
      </div>
    );
  }

  const { profile } = member;
  const userEditableEntries = member.member_data.filter((e) => e.tier === 'user_editable');
  const adminOnlyEntries = member.member_data.filter((e) => e.tier === 'admin_only');
  const currentRole =
    member.employment_history.find((entry) => entry.is_current)?.role ?? null;
  // Enrichment uses privileged backend/vendor access, so only trusted admins can trigger it.
  const canEnrich = isAdmin;

  const startEditing = () => {
    setSaveError(null);
    setSaveMessage(null);
    setEditForm({
      first_name: member.first_name,
      last_name: member.last_name,
      linkedin_url: member.linkedin_url ?? '',
      phone: member.phone ?? '',
      job_title: currentRole ?? '',
      current_job_start_date: profile.current_job_start_date ?? '',
      seniority_level: profile.seniority_level ?? '',
      company_name: profile.company_name ?? '',
      country: profile.country ?? '',
      state_region: profile.state_region ?? '',
      city: profile.city ?? '',
      bucket: profile.bucket ?? '',
      fit_score:
        profile.fit_score !== null && profile.fit_score !== undefined
          ? String(profile.fit_score)
          : '',
      tag_note: profile.tag_note ?? '',
    });
    setIsEditing(true);
  };

  const cancelEditing = () => {
    setIsEditing(false);
    setEditForm(null);
    setSaveError(null);
  };

  const handleEditChange = (
    e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>,
  ) => {
    const { name, value } = e.target;
    setEditForm((prev) => (prev ? { ...prev, [name]: value } : prev));
  };

  const handleSaveEdit = async () => {
    if (!editForm || !user?.id) return;
    setIsSaving(true);
    setSaveError(null);
    try {
      const input: AdminUpdateMemberInput = {
        first_name: editForm.first_name.trim(),
        last_name: editForm.last_name.trim(),
        linkedin_url: normalizeLinkedInUrl(editForm.linkedin_url),
        phone: editForm.phone.trim() || null,
        job_title: editForm.job_title.trim() || null,
        current_job_start_date: editForm.current_job_start_date || null,
        seniority_level: editForm.seniority_level || null,
        company_name: editForm.company_name.trim() || null,
        country: editForm.country.trim() || null,
        state_region: editForm.state_region.trim() || null,
        city: editForm.city.trim() || null,
        bucket: editForm.bucket || null,
        fit_score: editForm.fit_score ? parseInt(editForm.fit_score, 10) : null,
        tag_note: editForm.tag_note.trim() || null,
      };
      await updateMemberAsAdmin(memberId, input, user.id);
      await loadMember();
      setIsEditing(false);
      setEditForm(null);
      setSaveMessage('Profile updated.');
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : 'Failed to save changes');
    } finally {
      setIsSaving(false);
    }
  };

  const identityFields: ProfileField[] = [
    { label: 'Email', value: member.email },
    { label: 'LinkedIn', value: member.linkedin_url },
    { label: 'Phone', value: formatPhone(member.phone) },
    { label: 'Work email (enriched)', value: profile.work_email_enriched },
  ];

  const roleFields: ProfileField[] = [
    { label: 'Job title', value: currentRole },
    {
      label: 'Job start date',
      value: profile.current_job_start_date ? formatEmploymentDate(profile.current_job_start_date) : null,
    },
    { label: 'Seniority level', value: profile.seniority_level },
  ];

  const locationFields: ProfileField[] = [
    { label: 'Country', value: profile.country },
    { label: 'State/region', value: profile.state_region },
    { label: 'City', value: profile.city },
  ];

  const historyFields: ProfileField[] = [
    { label: 'Signup source', value: profile.signup_source },
  ];

  const adminProfileFields: ProfileField[] = isAdmin
    ? [
        { label: 'ICP', value: profile.icp },
        {
          label: 'Bucket',
          value: profile.bucket ? (BUCKET_LABELS[profile.bucket] ?? profile.bucket) : null,
        },
        {
          label: 'Fit score',
          value:
            profile.fit_score !== null && profile.fit_score !== undefined
              ? String(profile.fit_score)
              : null,
        },
        { label: 'Tag note', value: profile.tag_note },
      ]
    : [];

  return (
    <div ref={scrollRef} className={`h-full overflow-y-auto ${loading ? 'opacity-60 transition-opacity' : ''}`}>
      <div className="bg-surface px-4 py-5 sm:px-6">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="flex min-w-0 items-start gap-4">
            <AvatarCircle avatarUrl={profile.avatar_url} firstName={member.first_name} />
            <div className="min-w-0 flex-1">
              <h2 className="text-xl font-semibold text-slate-900">
                {fullName(member.first_name, member.last_name)}
              </h2>
              <p className="mt-1 text-sm text-slate-600">
                {currentRole ?? '—'}
                {profile.seniority_level ? ` · ${profile.seniority_level}` : ''}
                {profile.company_name ? (
                  <>
                    {' · '}
                    {profile.company_id ? (
                      <Link
                        to={`/companies/${profile.company_id}`}
                        state={{ fromMemberId: memberId }}
                        className="font-medium text-orange-dark hover:text-orange hover:underline"
                      >
                        {profile.company_name}
                      </Link>
                    ) : (
                      profile.company_name
                    )}
                  </>
                ) : null}
              </p>
              {(member.phone || profile.current_job_start_date) && (
                <p className="mt-1 text-xs text-slate-500">
                  {[
                    formatPhone(member.phone),
                    profile.current_job_start_date
                      ? `Started ${formatEmploymentDate(profile.current_job_start_date)}`
                      : null,
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </p>
              )}
              <p className="mt-2 text-xs text-slate-400">
                Profile updated {formatTimestamp(latestTimestamp(member.last_updated, profile.updated_at))}
              </p>
              {enrichError && (
                <p className="mt-2 text-xs text-red-600">{enrichError}</p>
              )}
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            {canEnrich && (
              <button
                type="button"
                onClick={handleEnrich}
                disabled={enriching}
                className="rounded-md border border-slate-300 bg-white px-3 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50"
              >
                {enriching ? 'Enriching…' : 'Enrich profile'}
              </button>
            )}
            {isAdmin &&
              (isEditing ? (
                <>
                  <button
                    type="button"
                    onClick={cancelEditing}
                    disabled={isSaving}
                    className="rounded-md border border-slate-300 bg-white px-3 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    onClick={handleSaveEdit}
                    disabled={isSaving}
                    className="rounded-md bg-orange px-3 py-1.5 text-sm font-medium text-white hover:bg-orange-dark disabled:opacity-50"
                  >
                    {isSaving ? 'Saving…' : 'Save changes'}
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  onClick={startEditing}
                  className="rounded-md border border-slate-300 bg-white px-3 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-50"
                >
                  Edit profile
                </button>
              ))}
          </div>
        </div>

        {saveError && (
          <p role="alert" className="mt-3 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">
            {saveError}
          </p>
        )}
        {saveMessage && !isEditing && (
          <p role="status" className="mt-3 rounded-md border border-sage/30 bg-sage-tint px-3 py-2 text-sm text-ink">
            {saveMessage}
          </p>
        )}
      </div>

      <div className="space-y-5 px-4 py-6 sm:p-6">
        <TierSection title="Profile Information" description="Visible to members" tierColor="neutral">
          <div className="space-y-5">
            <div>
              <h4 className="mb-2 text-sm font-semibold text-slate-700">Identity</h4>
              {isEditing && editForm ? (
                <div className="grid grid-cols-2 gap-4">
                  <div className="flex flex-col gap-1.5">
                    <label className="text-xs font-medium text-slate-600">First name</label>
                    <input
                      type="text"
                      name="first_name"
                      value={editForm.first_name}
                      onChange={handleEditChange}
                      className="rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-orange focus:outline-none"
                    />
                  </div>
                  <div className="flex flex-col gap-1.5">
                    <label className="text-xs font-medium text-slate-600">Last name</label>
                    <input
                      type="text"
                      name="last_name"
                      value={editForm.last_name}
                      onChange={handleEditChange}
                      className="rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-orange focus:outline-none"
                    />
                  </div>
                  <div className="flex flex-col gap-1.5">
                    <label className="text-xs font-medium text-slate-600">Phone</label>
                    <input
                      type="tel"
                      name="phone"
                      value={editForm.phone}
                      onChange={handleEditChange}
                      className="rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-orange focus:outline-none"
                    />
                  </div>
                  <div className="flex flex-col gap-1.5">
                    <label className="text-xs font-medium text-slate-600">LinkedIn URL</label>
                    <input
                      type="text"
                      name="linkedin_url"
                      value={editForm.linkedin_url}
                      onChange={handleEditChange}
                      placeholder="linkedin.com/in/name"
                      className="rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-orange focus:outline-none"
                    />
                  </div>
                  <p className="col-span-2 text-xs text-slate-400">
                    Email ({member.email}) can't be changed here.
                  </p>
                </div>
              ) : (
                <FieldGrid fields={identityFields} emptyMessage="No contact details have been added yet." />
              )}
            </div>

            <div>
              <h4 className="mb-2 text-sm font-semibold text-slate-700">Current role</h4>
              {isEditing && editForm ? (
                <div className="grid grid-cols-2 gap-4">
                  <div className="flex flex-col gap-1.5">
                    <label className="text-xs font-medium text-slate-600">Job title</label>
                    <input
                      type="text"
                      name="job_title"
                      value={editForm.job_title}
                      onChange={handleEditChange}
                      className="rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-orange focus:outline-none"
                    />
                  </div>
                  <div className="flex flex-col gap-1.5">
                    <label className="text-xs font-medium text-slate-600">Seniority</label>
                    <select
                      name="seniority_level"
                      value={editForm.seniority_level}
                      onChange={handleEditChange}
                      className="rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-orange focus:outline-none"
                    >
                      {SENIORITY_OPTIONS.map((opt) => (
                        <option key={opt.value} value={opt.value}>
                          {opt.label}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="flex flex-col gap-1.5">
                    <label className="text-xs font-medium text-slate-600">Job start date</label>
                    <input
                      type="date"
                      name="current_job_start_date"
                      value={editForm.current_job_start_date}
                      onChange={handleEditChange}
                      className="rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-orange focus:outline-none"
                    />
                  </div>
                </div>
              ) : (
                <FieldGrid fields={roleFields} emptyMessage="No current role has been added yet." />
              )}
            </div>

            {(profile.company_name || isEditing) && (
              <div>
                <h4 className="mb-2 text-sm font-semibold text-slate-700">Company</h4>
                {isEditing && editForm ? (
                  <input
                    type="text"
                    name="company_name"
                    value={editForm.company_name}
                    onChange={handleEditChange}
                    className="w-full max-w-sm rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-orange focus:outline-none"
                  />
                ) : profile.company_id ? (
                  <Link
                    to={`/companies/${profile.company_id}`}
                    state={{ fromMemberId: memberId }}
                    className="text-sm font-medium text-orange-dark hover:text-orange hover:underline"
                  >
                    {profile.company_name}
                  </Link>
                ) : (
                  <p className="text-sm text-slate-900">{profile.company_name}</p>
                )}
              </div>
            )}

            <div>
              <h4 className="mb-2 text-sm font-semibold text-slate-700">Location</h4>
              {isEditing && editForm ? (
                <div className="grid grid-cols-3 gap-4">
                  <div className="flex flex-col gap-1.5">
                    <label className="text-xs font-medium text-slate-600">City</label>
                    <input
                      type="text"
                      name="city"
                      value={editForm.city}
                      onChange={handleEditChange}
                      className="rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-orange focus:outline-none"
                    />
                  </div>
                  <div className="flex flex-col gap-1.5">
                    <label className="text-xs font-medium text-slate-600">State / Region</label>
                    <input
                      type="text"
                      name="state_region"
                      value={editForm.state_region}
                      onChange={handleEditChange}
                      className="rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-orange focus:outline-none"
                    />
                  </div>
                  <div className="flex flex-col gap-1.5">
                    <label className="text-xs font-medium text-slate-600">Country</label>
                    <input
                      type="text"
                      name="country"
                      value={editForm.country}
                      onChange={handleEditChange}
                      className="rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-orange focus:outline-none"
                    />
                  </div>
                </div>
              ) : (
                <FieldGrid fields={locationFields} emptyMessage="No location has been added yet." />
              )}
            </div>

            <div>
              <h4 className="mb-2 text-sm font-semibold text-slate-700">Career history</h4>
              {member.employment_history.length > 0 ? (
                <ol className="space-y-3 border-l border-slate-200 pl-4">
                  {member.employment_history.map((job) => (
                    <li key={job.id} className="relative">
                      <span className="absolute -left-[1.33rem] top-1.5 h-2 w-2 rounded-full bg-orange" />
                      <p className="text-sm font-medium text-slate-800">
                        {job.role || 'Role not listed'} · {job.company}
                        {job.is_current && <span className="ml-2 text-xs font-medium text-sage">Current</span>}
                      </p>
                      <p className="text-xs text-slate-500">
                        {formatEmploymentDate(job.start_date, 'Start date not listed')} –{' '}
                        {job.is_current ? 'Present' : formatEmploymentDate(job.end_date, 'End date not listed')}
                      </p>
                    </li>
                  ))}
                </ol>
              ) : (
                <p className="text-sm text-slate-500">No career history has been added yet.</p>
              )}
              <h4 className="mb-2 mt-4 text-sm font-semibold text-slate-700">Profile source</h4>
              <FieldGrid fields={historyFields} emptyMessage="No profile source has been recorded." />
            </div>
          </div>
        </TierSection>

        <TierSection
          title="Feedback & Corrections"
          description={isAdmin ? 'Private · Only the member and administrators can view this' : 'Private · Only you and administrators can view this'}
          tierColor="sage"
        >
          <FeedbackPrompts
            entries={userEditableEntries}
            onReportCorrection={isAdmin ? undefined : () => navigate('/my-profile')}
          />
        </TierSection>

        {isAdmin && (
          <TierSection title="Admin Intelligence" description="Admin only" tierColor="orange">
            <div className="space-y-4">
              {!isEditing && (
                <IcpScoringAssistant
                key={memberId}
                memberId={memberId}
                currentBucket={profile.bucket}
                currentFitScore={profile.fit_score}
                linkedinUrl={member.linkedin_url}
                onApplied={loadMember}
                />
              )}

              {isEditing && editForm ? (
                <div className="grid grid-cols-2 gap-4 rounded-lg border border-orange/20 bg-orange/5 p-4">
                  <div className="flex flex-col gap-1.5">
                    <label className="text-xs font-medium text-slate-600">Bucket</label>
                    <select
                      name="bucket"
                      value={editForm.bucket}
                      onChange={handleEditChange}
                      className="rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-orange focus:outline-none"
                    >
                      {BUCKET_OPTIONS.map((opt) => (
                        <option key={opt.value} value={opt.value}>
                          {opt.label}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="flex flex-col gap-1.5">
                    <label className="text-xs font-medium text-slate-600">Fit score (0–100)</label>
                    <input
                      type="number"
                      name="fit_score"
                      min={0}
                      max={100}
                      value={editForm.fit_score}
                      onChange={handleEditChange}
                      className="rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-orange focus:outline-none"
                    />
                  </div>
                  <div className="col-span-2 flex flex-col gap-1.5">
                    <label className="text-xs font-medium text-slate-600">Tag note</label>
                    <textarea
                      name="tag_note"
                      rows={2}
                      value={editForm.tag_note}
                      onChange={handleEditChange}
                      className="rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-orange focus:outline-none"
                    />
                  </div>
                  <p className="col-span-2 text-xs text-slate-400">
                    Note: ICP status ({profile.icp ?? 'not classified'}) is set separately.
                  </p>
                </div>
              ) : (
                adminProfileFields.length > 0 && <FieldGrid fields={adminProfileFields} emptyMessage="No ICP details have been added yet." />
              )}

              {adminOnlyEntries.length > 0 ? (
                <div className="space-y-3">
                  {adminOnlyEntries
                    .sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime())
                    .map((entry) => (
                      <AdminDataEntry key={entry.id} entry={entry} />
                    ))}
                </div>
              ) : (
                <p className="text-sm text-slate-500">No admin notes or transcripts have been added yet.</p>
              )}
            </div>
          </TierSection>
        )}

        {isAdmin && !isEditing && (
          <ScoreBreakdownCard memberId={memberId} />
        )}

        {isAdmin && (
          <section className="rounded-xl border border-slate-200 bg-white p-5">
            <h3 className="text-base font-semibold text-slate-900">Interaction Timeline</h3>
            <div className="mt-4">
              {memberId && (
                <InteractionTimeline
                  memberId={memberId}
                  memberCreatedAt={member.created_at}
                  interactions={member.interactions}
                  onInteractionAdded={loadMember}
                />
              )}
            </div>
          </section>
        )}
      </div>

      {enrichmentResult && (
        <EnrichmentReviewPanel
          memberId={memberId}
          existingMember={member}
          enrichedData={enrichmentResult}
          onClose={() => {
            setEnrichmentResult(null);
            setEnriching(false);
          }}
          onApplied={async () => {
            setEnrichmentResult(null);
            setEnriching(false);
            await reloadMember();
          }}
        />
      )}
    </div>
  );
}
