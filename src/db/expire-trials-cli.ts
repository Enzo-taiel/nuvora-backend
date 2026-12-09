import { pool } from './pool.js';
import { expireTrials } from '../modules/contracts/contracts.service.js';

try {
  const result = await expireTrials();
  console.log(`[trials] ${result.expired} contrato(s) pasaron a activo`);
} catch (error) {
  console.error('[trials] error al cerrar períodos de prueba', error);
  process.exitCode = 1;
} finally {
  await pool.end();
}
