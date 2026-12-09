import { z } from 'zod';

export const USER_ROLES = ['superadmin', 'owner', 'admin', 'staff'] as const;
export type UserRole = (typeof USER_ROLES)[number];

export const TENANT_USER_ROLES = ['owner', 'admin', 'staff'] as const;
export type TenantUserRole = (typeof TENANT_USER_ROLES)[number];

export const USER_STATUSES = ['invited', 'active', 'disabled'] as const;
export type UserStatus = (typeof USER_STATUSES)[number];

export const userRoleSchema = z.enum(USER_ROLES);
export const tenantUserRoleSchema = z.enum(TENANT_USER_ROLES);
export const userStatusSchema = z.enum(USER_STATUSES);
