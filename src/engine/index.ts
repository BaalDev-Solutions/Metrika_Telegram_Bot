import { config } from '../config.js';
import { MetrikaEngine } from './metrikaEngine.js';
import { MockEngine } from './mockEngine.js';
import type { PredictionEngine } from './types.js';

export * from './types.js';
export { MockEngine, MetrikaEngine };

export function createEngine(): PredictionEngine {
  if (config.engine === 'metrika') return new MetrikaEngine(config.metrikaApiUrl, config.metrikaApiToken, config.metrikaLang);
  return new MockEngine();
}
