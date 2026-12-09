import { z } from 'zod';

export const uuidSchema = z.string().uuid('Debe ser un UUID válido');

export const errorResponseSchema = z.object({
  error: z.object({
    code: z.string(),
    message: z.string(),
    details: z.unknown().optional()
  })
});

export const paginationResponseMetaSchema = z.object({
  page: z.number().int(),
  limit: z.number().int(),
  total: z.number().int(),
  totalPages: z.number().int()
});

export const paginationQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20)
});

export const hostnameSchema = z
  .string()
  .trim()
  .min(4)
  .max(253)
  .regex(
    /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/,
    'Dominio inválido. Usá solo minúsculas, números, guiones y al menos un punto.'
  );

export const strongPasswordSchema = z
  .string()
  .min(8, 'La contraseña debe tener al menos 8 caracteres')
  .max(128, 'La contraseña es demasiado larga');

export const emailSchema = z.string().trim().toLowerCase().email('Email inválido');

export const successSchema = z.object({ success: z.literal(true) });
