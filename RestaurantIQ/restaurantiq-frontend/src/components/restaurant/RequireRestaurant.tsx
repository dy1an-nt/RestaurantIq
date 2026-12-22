import { Navigate } from 'react-router-dom';
import { useRestaurant } from './RestaurantContext';

/**
 * Gate that redirects to /onboarding if the signed-in user has no restaurant
 * row yet. Wrap inside ProtectedRoute (it assumes the user is authenticated).
 *
 * Only a confirmed "no restaurant" (a 404 from /me) redirects. When the lookup
 * itself fails (the Render backend cold-starting or redeploying, a network
 * error) we show a retry instead, so an existing user is never dropped into
 * onboarding just because the API was briefly unreachable.
 */
const RequireRestaurant: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { restaurant, loading, loadFailed, refresh } = useRestaurant();

  if (loading) return <div className="p-8 text-sm text-gray-500">Loading…</div>;
  if (loadFailed) {
    return (
      <div className="p-8 text-sm text-gray-600" role="alert">
        <p>We couldn't reach the server to load your restaurant. It may be starting up.</p>
        <button
          type="button"
          onClick={() => void refresh()}
          className="mt-3 px-4 py-2 rounded-lg bg-navy-700 text-white font-bold"
        >
          Try again
        </button>
      </div>
    );
  }
  if (!restaurant) return <Navigate to="/onboarding" replace />;

  return <>{children}</>;
};

export default RequireRestaurant;
