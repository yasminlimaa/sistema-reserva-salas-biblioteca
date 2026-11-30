import { ServiceError } from './domain.js';

export function createDeployAdapter(env = process.env) {
  if (
    env.DEPLOY_MODE !== 'true' ||
    env.NODE_ENV !== 'production' ||
    env.DEMO_MODE === 'true' ||
    Object.keys(env).some(
      key => key.startsWith('DEMO_TOKEN_') && env[key]
    )
  ) {
    throw new Error('Configuracao de deploy invalida.');
  }

  return {
    matchDemoToken() {
      return null;
    },
    lookupEnrollment() {
      throw new ServiceError(
        403,
        'CADASTRO_RESTRITO',
        'Cadastro restrito nesta demonstracao.'
      );
    },
  };
}
