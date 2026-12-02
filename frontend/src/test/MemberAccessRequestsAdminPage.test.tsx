import { act, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fetchMemberAccessRequests } from '../api/memberAccessRequestsApi';
import type { MemberAccessRequest } from '../api/memberAccessRequestsApi';
import { MemberAccessRequestsAdminPage } from '../pages/MemberAccessRequestsAdminPage';

vi.mock('../components/HeaderActions', () => ({ HeaderActions: () => null }));
vi.mock('../api/memberAccessRequestsApi', () => ({
  decideMemberAccessRequest: vi.fn(),
  fetchMemberAccessRequests: vi.fn(),
}));

const fetchRequests = vi.mocked(fetchMemberAccessRequests);

function request(
  id: string,
  name: string,
  status: MemberAccessRequest['status'],
  reviewedAt: string | null,
): MemberAccessRequest {
  return {
    id,
    email: `${id}@example.test`,
    status,
    submitted_at: new Date(Date.now() - 2 * 24 * 60 * 60 * 1000).toISOString(),
    submitted_data: { first_name: name, last_name: 'Applicant' },
    reviewed_at: reviewedAt,
    review_note: null,
  };
}

describe('MemberAccessRequestsAdminPage', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-01T12:00:00.000Z'));
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.clearAllMocks();
  });

  it('hides approved and rejected requests after 24 hours but keeps undecided requests', async () => {
    const now = Date.now();
    fetchRequests.mockResolvedValue([
      request('recent-approved', 'Recent Approved', 'approved', new Date(now - 23 * 60 * 60 * 1000).toISOString()),
      request('old-approved', 'Old Approved', 'approved', new Date(now - 25 * 60 * 60 * 1000).toISOString()),
      request('recent-rejected', 'Recent Rejected', 'rejected', new Date(now - 23 * 60 * 60 * 1000).toISOString()),
      request('old-rejected', 'Old Rejected', 'rejected', new Date(now - 25 * 60 * 60 * 1000).toISOString()),
      request('pending', 'Pending', 'pending', null),
      request('reviewed', 'Reviewed', 'reviewed', null),
    ]);

    render(<MemberAccessRequestsAdminPage />);
    await act(async () => { await Promise.resolve(); });

    expect(screen.getByRole('heading', { name: 'Recent Approved Applicant' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Old Approved Applicant' })).not.toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Recent Rejected Applicant' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Old Rejected Applicant' })).not.toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Pending Applicant' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Reviewed Applicant' })).toBeInTheDocument();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(60 * 60 * 1000);
    });

    expect(screen.queryByRole('heading', { name: 'Recent Approved Applicant' })).not.toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Recent Rejected Applicant' })).not.toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Pending Applicant' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Reviewed Applicant' })).toBeInTheDocument();
  });
});
