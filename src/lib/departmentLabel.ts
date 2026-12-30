export interface DepartmentOption {
  id: number;
  name: string;
  site_id: number | null;
  site_name: string | null;
}

export function departmentLabel(dept: DepartmentOption) {
  const site = dept.site_name?.trim() || (dept.site_id ? `Site #${dept.site_id}` : 'No site');
  return `${dept.name} · ${site} · #${dept.id}`;
}
