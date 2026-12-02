import { useState } from 'react';
import { Navigate } from 'react-router-dom';
import { useAuth } from '../context/authShared';
import { supabase } from '../lib/supabaseClient';

export function LoginPage() {
  const { session, loading, role, needsOnboarding } = useAuth();
  const [isRedirecting, setIsRedirecting] = useState(false);
  const [signInError, setSignInError] = useState<string | null>(null);

  const handleGoogleSignIn = async () => {
    setIsRedirecting(true);
    setSignInError(null);
    try {
      const { error } = await supabase.auth.signInWithOAuth({
        provider: 'google',
        options: {
          redirectTo: `${window.location.origin}/redirect`,
          queryParams: {
            prompt: 'select_account',
          },
        },
      });
      if (error) throw error;
      // On success the browser leaves for Google, so the button stays in its loading state.
    } catch {
      setSignInError('We couldn’t start Google sign-in. Check your connection and try again.');
      setIsRedirecting(false);
    }
  };

  if (loading) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-charcoal px-4">
        <div
          className="h-8 w-8 animate-spin rounded-full border-2 border-white/20 border-t-white"
          role="status"
          aria-label="Loading"
        />
      </div>
    );
  }

  // Already signed in (e.g. OAuth finished while this page was showing) — route
  // them instead of leaving them on the sign-in button.
  if (session) {
    if (role === 'admin') return <Navigate to="/" replace />;
    if (role === 'applicant') return <Navigate to="/complete-profile" replace />;
    return (
      <Navigate to={needsOnboarding ? '/complete-profile' : '/portal'} replace />
    );
  }

  return (
    <div className="flex min-h-screen items-center justify-center bg-charcoal px-4">
      <main className="w-full max-w-sm rounded-xl border border-white/10 bg-white/5 px-6 py-8 sm:p-8">
        <div className="flex justify-center">
          <img src="/solutionexec-logo.avif" alt="SolutionExec" className="h-16 w-16" />
        </div>
        <h1 className="mt-6 text-balance text-center text-xl font-semibold leading-snug text-white">
          SolutionExec Member Intelligence Platform
        </h1>
        <p className="mt-2 text-center text-sm text-white/70">
          Sign in to access your dashboard
        </p>
        {signInError && (
          <p
            role="alert"
            className="mt-6 rounded-lg border border-red-300/40 bg-red-500/10 px-3 py-2 text-center text-sm text-red-100"
          >
            {signInError}
          </p>
        )}
        <button
          type="button"
          onClick={handleGoogleSignIn}
          disabled={isRedirecting}
          aria-busy={isRedirecting}
          className="mt-8 flex w-full items-center justify-center gap-3 rounded-lg border border-white/15 bg-white px-4 py-3 text-sm font-medium text-slate-700 shadow-sm hover:bg-white/90 focus:outline-none focus-visible:ring-2 focus-visible:ring-orange focus-visible:ring-offset-2 focus-visible:ring-offset-charcoal disabled:cursor-wait disabled:opacity-80"
        >
          {isRedirecting ? (
            <span
              className="h-5 w-5 animate-spin rounded-full border-2 border-slate-300 border-t-slate-700"
              aria-hidden="true"
            />
          ) : (
          <svg className="h-5 w-5" viewBox="0 0 24 24" aria-hidden="true">
            <path
              d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92a5.06 5.06 0 0 1-2.2 3.32v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.1Z"
              fill="#4285F4"
            />
            <path
              d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23Z"
              fill="#34A853"
            />
            <path
              d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62Z"
              fill="#FBBC05"
            />
            <path
              d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53Z"
              fill="#EA4335"
            />
          </svg>
          )}
          {isRedirecting ? 'Redirecting to Google…' : 'Sign in with Google'}
        </button>
        <p className="mt-4 text-center text-xs leading-relaxed text-white/50">
          Use the Google account linked to your membership. New here? Signing in starts your
          member request.
        </p>
      </main>
    </div>
  );
}
