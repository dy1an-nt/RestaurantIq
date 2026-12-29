import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useAuth } from '../components/auth/AuthContext';
import AuthShell from '../components/auth/AuthShell';
import Icon from '../components/Icons';

const inputWrap =
  'flex items-center gap-2 h-11 px-3 border border-line rounded-md bg-surface text-ink-3 transition-shadow focus-within:border-navy-500 focus-within:ring-2 focus-within:ring-navy-100';
const inputField =
  'border-0 outline-none bg-transparent w-full text-sm text-ink placeholder:text-ink-3';

const Signup = () => {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const { signUp } = useAuth();
  const navigate = useNavigate();

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    setError('');

    if (password !== confirmPassword) {
      setError('Passwords do not match');
      setLoading(false);
      return;
    }

    const { error } = await signUp(email, password);

    if (error) {
      setError(error.message);
    } else {
      navigate('/onboarding');
    }

    setLoading(false);
  };

  return (
    <AuthShell mode="signup">
      <h1 className="text-2xl font-semibold tracking-[-0.02em] text-ink">Create your account</h1>
      <p className="mt-2 mb-6 text-sm text-ink-3">
        Start tracking your menu performance in minutes.
      </p>

      <form onSubmit={handleSubmit}>
        {error && (
          <div className="mb-4 rounded-md bg-neg-bg border border-neg/30 px-4 py-3 text-sm text-neg">
            {error}
          </div>
        )}

        <div className="mb-4">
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

        <div className="mb-4">
          <label htmlFor="password" className="block mb-2 text-[13px] font-medium text-ink-2">
            Password
          </label>
          <div className={inputWrap}>
            <Icon name="lock" size={16} />
            <input
              id="password"
              type="password"
              autoComplete="new-password"
              required
              placeholder="••••••••"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              className={inputField}
            />
          </div>
        </div>

        <div className="mb-6">
          <label htmlFor="confirmPassword" className="block mb-2 text-[13px] font-medium text-ink-2">
            Confirm password
          </label>
          <div className={inputWrap}>
            <Icon name="lock" size={16} />
            <input
              id="confirmPassword"
              type="password"
              autoComplete="new-password"
              required
              placeholder="••••••••"
              value={confirmPassword}
              onChange={(e) => setConfirmPassword(e.target.value)}
              className={inputField}
            />
          </div>
        </div>

        <button
          type="submit"
          disabled={loading}
          className="w-full h-11 rounded-md bg-navy-700 text-white text-sm font-medium hover:bg-navy-800 transition-colors disabled:opacity-50"
        >
          {loading ? 'Creating account…' : 'Create account'}
        </button>

        <p className="mt-6 text-center text-[13px] text-ink-3">
          Already have an account?{' '}
          <Link to="/login" className="font-semibold text-navy-700">
            Sign in
          </Link>
        </p>
      </form>
    </AuthShell>
  );
};

export default Signup;
