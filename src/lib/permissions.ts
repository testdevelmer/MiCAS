import type { UserRole } from '../types/smdr.ts';

export function isDepartmentScopedRole(role?: UserRole) {
  return role === 'Supervisor' || role === 'Department Manager' || role === 'Employee';
}
