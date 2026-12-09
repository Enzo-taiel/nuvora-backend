import { z } from 'zod';
import { USER_ROLES, USER_STATUSES } from '../modules/users/user.types.js';

export const publicUserSchema = z.object({
  id: z.string(),
  email: z.string(),
  fullName: z.string(),
  role: z.enum(USER_ROLES),
  status: z.enum(USER_STATUSES),
  tenantId: z.string().nullable(),
  lastLoginAt: z.string().nullable(),
  createdAt: z.string().nullable()
});

export const tokenPairSchema = z.object({
  accessToken: z.string(),
  refreshToken: z.string(),
  expiresIn: z.number().int(),
  user: publicUserSchema
});
