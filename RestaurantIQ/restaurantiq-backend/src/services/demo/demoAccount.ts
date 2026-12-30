import { randomUUID } from 'crypto';

/**
 * Identity of the public demo restaurant.
 *
 * The ids are fixed so a refresh always writes to the same rows, and so code can
 * recognise the demo without a lookup. The token is not a secret. It names one
 * read-only sample restaurant and is only accepted while DEMO_ENABLED is true.
 */
export const DEMO_TOKEN = 'demo';
export const DEMO_USER_ID = 'de300000-0000-4000-8000-000000000001';
export const DEMO_RESTAURANT_ID = 'de300000-0000-4000-8000-000000000002';
export const DEMO_EMAIL = 'demo@example.test';

/** Read lazily, because dotenv runs after module load (docs/sharp-edges.md). */
export const isDemoEnabled = (): boolean => process.env.DEMO_ENABLED === 'true';

/** Nobody signs in as the demo user, so its password is random and discarded. */
export const discardedPassword = (): string => randomUUID() + randomUUID();
