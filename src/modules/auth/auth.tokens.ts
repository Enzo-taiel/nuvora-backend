import { createSigner } from 'fast-jwt';
import { env } from '../../config/env.js';
import type { UserRole } from '../users/user.types.js';

export interface AccessTokenPayload {
  sub: string;
  aud: 'platform' | 'tenant';
  type: 'access';
  role: UserRole;
  tenantId: string | null;
  email: string;
}

type SyncSigner = (payload: unknown) => string;

const signers = new Map<number, SyncSigner>();

function signerFor(ttlSeconds: number): SyncSigner {
  let signer = signers.get(ttlSeconds);
  if (!signer) {
    signer = createSigner({
      key: env.JWT_SECRET,
      algorithm: 'HS256',
      expiresIn: ttlSeconds * 1000
    }) as unknown as SyncSigner;
    signers.set(ttlSeconds, signer);
  }
  return signer;
}

export function signAccessToken(
  payload: AccessTokenPayload,
  ttlSeconds: number
): Promise<string> {
  return Promise.resolve(signerFor(ttlSeconds)(payload));
}
