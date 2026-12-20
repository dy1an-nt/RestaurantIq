import { makeIntegrationRouter } from './makeIntegrationRouter';
import { isMockMode, revokeAccessToken } from '../../services/square/squareClient';
import { SQUARE_TOKENS } from '../../services/square/ingestSquare';

/** /api/integrations/square. /disconnect also revokes the token at Square. */
export default makeIntegrationRouter({
  provider: 'square',
  tokens: SQUARE_TOKENS,
  idField: 'location_id',
  idColumn: 'square_location_id',
  isMockMode,
  environmentEnv: 'SQUARE_ENVIRONMENT',
  supportsDisconnect: true,
  revoke: revokeAccessToken,
});
