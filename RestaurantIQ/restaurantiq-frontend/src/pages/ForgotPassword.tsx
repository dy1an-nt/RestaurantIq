import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useAuth } from '../components/auth/AuthContext';
import AuthShell from '../components/auth/AuthShell';
import Icon from '../components/Icons';

const inputWrap =
  'flex items-center gap-2 h-11 px-3 border border-line rounded-md bg-surface text-ink-3 transition-shadow focus-within:border-navy-500 focus-within:ring-2 focus-within:ring-navy-100';
const inputField =
  'border-0 outline-none bg-transparent w-full text-sm text-ink placeholder:text-ink-3';

const ForgotPassword = () => {
  const [email, setEmail] = useState('');
  const [sent, setSent] = useState(false);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const { resetPasswordForEmail } = useAuth();

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    setError('');

    const { error } = await resetPasswordForEmail(email);

    if (error) {
      setError(error.message);
    } else {
      setSent(true);
    }

    setLoading(false);
  };

  return (
    <AuthShell mode="login" hideTabs>
      {sent ? (
        <div className="text-center space-y-4">
          <Icon name="mail" size={24} className="mx-auto text-pos" />
          <h1 className="text-2xl font-semibold tracking-[-0.02em] text-ink">Check your email</h1>
          <p className="text-sm text-ink-3 leading-relaxed">
            We sent a password reset link to <b className="text-ink">{email}</b>. Click the link to set a new password.
          </p>
          <p className="text-[13px] text-ink-3">
            Back to{' '}
            <Link to="/login" className="font-semibold text-navy-700 hover:text-navy-800">
              Sign in
            </Link>
          </p>
        </div>
      ) : (
        <>
          <h1 className="text-2xl font-semibold tracking-[-0.02em] text-ink">Reset your password</h1>
          <p className="mt-2 mb-6 text-sm text-ink-3">
            Enter your email and we'll send you a reset link.
          </p>

          <form onSubmit={handleSubmit}>
            {error && (
              <div className="mb-4 rounded-md bg-neg-bg border border-neg/30 px-4 py-3 text-sm text-neg">
                {error}
              </div>
            )}

            <div className="mb-6">
              <label htmlFor="email" className="block mb-2 text-[13px] font-medium text-ink-2">
                Email address
              </label>
              <div className={inputWrap}>
                <Icon name="mail" size={16} />
                <input
                  id="email"
                  type="email"
                  autoComplete="email"
                  required
                  placeholder="you@restaurant.com"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  className={inputField}
                />
              </div>
            </div>

            <button
              type="submit"
              disabled={loading}
              className="w-full h-11 rounded-md bg-navy-700 text-white text-sm font-medium hover:bg-navy-800 transition-colors disabled:opacity-50"
            >
              {loading ? 'Sending…' : 'Send reset link'}
            </button>

            <p className="mt-6 text-center text-[13px] text-ink-3">
              Remember it?{' '}
              <Link to="/login" className="font-semibold text-navy-700 hover:text-navy-800">
                Sign in
              </Link>
            </p>
          </form>
        </>
      )}
    </AuthShell>
  );
};

export default ForgotPassword;
