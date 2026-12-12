// https://developers.openai.com/siwc/token-sharing-open-source
export type Endpoints = {
  issuer: string; authorize: string; token: string; revoke: string; jwks: string;
  resource: string; models: string; responses: string;
};

export const OPENAI: Endpoints = {
  issuer: 'https://auth.openai.com',
  authorize: 'https://auth.openai.com/api/accounts/authorize',
  token: 'https://auth.openai.com/api/accounts/oauth/token',
  revoke: 'https://auth.openai.com/api/accounts/oauth/revoke',
  jwks: 'https://auth.openai.com/.well-known/jwks.json',
  resource: 'https://api.openai.com/v1',
  models: 'https://api.openai.com/v1/models',
  responses: 'https://api.openai.com/v1/responses',
};
