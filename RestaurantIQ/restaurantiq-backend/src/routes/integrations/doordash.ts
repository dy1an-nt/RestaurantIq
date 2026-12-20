import { makeIntegrationRouter } from './makeIntegrationRouter';
import { isMockMode } from '../../services/doordash/doordashClient';
import { DOORDASH_TOKENS } from '../../services/doordash/ingestDoorDash';

/** /api/integrations/doordash. */
export default makeIntegrationRouter({
  provider: 'doordash',
  tokens: DOORDASH_TOKENS,
  idField: 'store_id',
  idColumn: 'doordash_store_id',
  isMockMode,
  environmentEnv: 'DOORDASH_ENVIRONMENT',
  supportsDisconnect: true,
});
