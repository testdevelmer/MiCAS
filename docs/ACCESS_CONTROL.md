# MiCAS API access by role

The table lists the 151 explicit method and path pairs registered under `/api/v1` in [routes.ts](../src/server/routes.ts). It records application policy at the route gate. A permitted role still needs a valid session, a valid request and any required object access, recent verification, unlocked period or enabled feature. It does not represent a live request for every cell.

* **SA** Super Administrator · **SY** System Administrator · **BA** Billing Administrator · **DM** Department Manager · **SV** Supervisor · **AU** Auditor · **RV** Report Viewer · **EM** Employee.
* **Y** permitted by role. **D** permitted with department filtering on business records. **O** own account or saved settings. **P** no session required. **–** denied. A missing department never grants access to all departments.
* The [role middleware](../src/server/auth.ts) grants SA all role gates. The [department rule](../src/lib/permissions.ts) covers DM, SV and EM. AU and RV have enterprise-wide scope where allowed. Global configuration and site choices can be shared even when calls are filtered.
* Public setup requires an unclaimed installation and a setup token. Login verifies credentials and enrolled factors. Logout clears session state. The production SPA and static resources are public. Unknown API routes return 404. Express also handles implicit HEAD and OPTIONS requests. No extra business operations are defined for those methods.

## Object and action checks

* Calls, summaries and exception lists use the operator department. Raw diagnostics and extension assignment history exclude department-scoped roles. The PBX page filters call volumes while controller metadata is shared.
* Report compare, preview, drill-down and generation use server-scoped filters. Saved filters are owner-specific. Scoped catalog entries and downloads must match the department in recorded job filters. Schedules and schedule runs are limited to SA, SY and BA.
* Alert counts and feed use the same department scope. Acknowledgment also requires the specific role gate. Retention archives are separate from full database snapshots.
* Creating operators, resetting passwords, running retention and restoring a database require verification within the last ten minutes. Uploaded files are checked again after transfer. Backups contain account records. Only restore a trusted source.
* System services such as scheduled backups and report delivery run outside this HTTP role matrix.

## Routes

| Method and path | SA | SY | BA | DM | SV | AU | RV | EM |
|---|---|---|---|---|---|---|---|---|
| `GET /health` | P | P | P | P | P | P | P | P |
| `GET /docs/smdr-options` | Y | Y | Y | Y | Y | Y | Y | Y |
| `GET /auth/status` | P | P | P | P | P | P | P | P |
| `GET /system/theme` | P | P | P | P | P | P | P | P |
| `PUT /system/theme` | Y | Y | – | – | – | – | – | – |
| `POST /auth/bootstrap` | P | P | P | P | P | P | P | P |
| `POST /auth/login` | P | P | P | P | P | P | P | P |
| `POST /auth/logout` | P | P | P | P | P | P | P | P |
| `GET /auth/me` | O | O | O | O | O | O | O | O |
| `POST /auth/reauth` | O | O | O | O | O | O | O | O |
| `GET /auth/mfa/status` | O | O | O | O | O | O | O | O |
| `POST /auth/mfa/enroll` | O | O | O | O | O | O | O | O |
| `POST /auth/mfa/confirm` | O | O | O | O | O | O | O | O |
| `POST /auth/mfa/disable` | O | O | O | O | O | O | O | O |
| `POST /auth/mfa/recovery-codes` | O | O | O | O | O | O | O | O |
| `PATCH /me/appearance` | O | O | O | O | O | O | O | O |
| `PUT /me/appearance` | O | O | O | O | O | O | O | O |
| `PUT /auth/password` | O | O | O | O | O | O | O | O |
| `GET /dashboard/summary` | Y | Y | Y | D | D | Y | Y | D |
| `GET /calls` | Y | Y | Y | D | D | Y | Y | D |
| `GET /calls/exceptions` | Y | Y | Y | D | D | Y | Y | D |
| `GET /calls/:id` | Y | Y | Y | D | D | Y | Y | D |
| `POST /classification/test` | Y | Y | Y | Y | Y | Y | Y | Y |
| `POST /classification/batch-test` | Y | Y | Y | Y | Y | Y | Y | Y |
| `POST /rating/preview` | Y | Y | Y | Y | Y | Y | Y | Y |
| `POST /rating/rerate` | Y | Y | Y | – | – | – | – | – |
| `GET /pbx` | Y | Y | Y | D | D | Y | Y | D |
| `PUT /pbx/:id/tariff-plan` | Y | Y | Y | – | – | – | – | – |
| `POST /pbx` | Y | Y | – | – | – | – | – | – |
| `POST /pbx/sites` | Y | Y | – | – | – | – | – | – |
| `PUT /pbx/:id` | Y | Y | – | – | – | – | – | – |
| `DELETE /pbx/:id` | Y | Y | – | – | – | – | – | – |
| `POST /pbx/:id/test` | Y | Y | – | – | – | – | – | – |
| `POST /pbx/:id/toggle` | Y | Y | – | – | – | – | – | – |
| `POST /simulator/burst` | Y | Y | – | – | – | – | – | – |
| `GET /smdr/profiles` | Y | Y | Y | Y | Y | Y | Y | Y |
| `GET /smdr/errors` | Y | Y | Y | – | – | Y | Y | – |
| `GET /smdr/stream` | Y | Y | Y | – | – | Y | Y | – |
| `POST /smdr/import` | Y | Y | – | – | – | – | – | – |
| `POST /smdr/reprocess` | Y | Y | – | – | – | – | – | – |
| `POST /smdr/quarantine/dismiss` | Y | Y | – | – | – | – | – | – |
| `POST /smdr/quarantine/delete` | Y | Y | – | – | – | – | – | – |
| `GET /smdr/discrepancies` | Y | Y | Y | – | – | Y | – | – |
| `GET /tariffs` | Y | Y | Y | D | D | Y | Y | D |
| `POST /tariffs/plans` | Y | – | Y | – | – | – | – | – |
| `PUT /tariffs/plans/:id` | Y | – | Y | – | – | – | – | – |
| `DELETE /tariffs/plans/:id` | Y | – | Y | – | – | – | – | – |
| `POST /tariffs/patterns` | Y | – | Y | – | – | – | – | – |
| `PUT /tariffs/patterns/:id` | Y | – | Y | – | – | – | – | – |
| `DELETE /tariffs/patterns/:id` | Y | – | Y | – | – | – | – | – |
| `POST /tariffs/impact-preview` | Y | Y | Y | D | D | Y | Y | D |
| `POST /tariffs/versions` | Y | – | Y | – | – | – | – | – |
| `POST /tariffs/versions/:id/publish` | Y | – | Y | – | – | – | – | – |
| `POST /accounting/periods` | Y | – | Y | – | – | – | – | – |
| `POST /accounting/periods/:id/lock` | Y | – | Y | – | – | – | – | – |
| `GET /accounting/reconciliation/summary` | Y | Y | Y | – | – | Y | – | – |
| `POST /accounting/reconciliation/preview-csv` | Y | – | Y | – | – | – | – | – |
| `POST /accounting/reconciliation/invoices` | Y | – | Y | – | – | – | – | – |
| `GET /accounting/reconciliation/invoices/:id/items` | Y | Y | Y | – | – | Y | – | – |
| `POST /accounting/reconciliation/invoices/:id/rerun` | Y | – | Y | – | – | – | – | – |
| `PATCH /accounting/reconciliation/items/:itemId` | Y | – | Y | – | – | – | – | – |
| `POST /accounting/reconciliation/invoices/:id/bulk-resolve` | Y | – | Y | – | – | – | – | – |
| `DELETE /accounting/reconciliation/invoices/:id` | Y | – | Y | – | – | – | – | – |
| `GET /accounting/reconciliation/invoices/:id/export.csv` | Y | Y | Y | – | – | Y | – | – |
| `POST /accounting/adjustments` | Y | – | Y | – | – | – | – | – |
| `GET /accounting/chargeback` | Y | Y | Y | D | D | Y | Y | D |
| `GET /accounting/volume-trends` | Y | Y | Y | D | D | Y | Y | D |
| `POST /accounting/markup-preview` | Y | Y | Y | D | D | Y | Y | D |
| `POST /accounting/apply-markup` | Y | – | Y | – | – | – | – | – |
| `GET /organization/sites` | Y | Y | Y | Y | Y | Y | Y | Y |
| `GET /organization` | Y | Y | Y | D | D | Y | Y | D |
| `PUT /organization/enterprise` | Y | Y | – | – | – | – | – | – |
| `POST /organization/sites` | Y | Y | – | – | – | – | – | – |
| `PUT /organization/sites/:id` | Y | Y | – | – | – | – | – | – |
| `DELETE /organization/sites/:id` | Y | Y | – | – | – | – | – | – |
| `PUT /organization/trunk-groups/:id/tariff-plan` | Y | Y | Y | – | – | – | – | – |
| `POST /organization/trunk-groups` | Y | Y | – | – | – | – | – | – |
| `PUT /organization/trunk-groups/:id` | Y | Y | – | – | – | – | – | – |
| `DELETE /organization/trunk-groups/:id` | Y | Y | – | – | – | – | – | – |
| `POST /organization/trunks` | Y | Y | – | – | – | – | – | – |
| `PUT /organization/trunks/:id` | Y | Y | – | – | – | – | – | – |
| `DELETE /organization/trunks/:id` | Y | Y | – | – | – | – | – | – |
| `POST /organization/account-codes` | Y | Y | Y | – | – | – | – | – |
| `PUT /organization/account-codes/:id` | Y | Y | Y | – | – | – | – | – |
| `DELETE /organization/account-codes/:id` | Y | Y | Y | – | – | – | – | – |
| `POST /organization/area-codes` | Y | Y | Y | – | – | – | – | – |
| `POST /organization/extensions/resolve` | Y | Y | – | – | – | – | – | – |
| `POST /organization/employees` | Y | Y | – | – | – | – | – | – |
| `PUT /organization/employees/:id` | Y | Y | – | – | – | – | – | – |
| `DELETE /organization/employees/:id` | Y | Y | – | – | – | – | – | – |
| `POST /organization/departments` | Y | Y | – | – | – | – | – | – |
| `PUT /organization/departments/:id` | Y | Y | – | – | – | – | – | – |
| `DELETE /organization/departments/:id` | Y | Y | – | – | – | – | – | – |
| `POST /organization/cost-centers` | Y | Y | Y | – | – | – | – | – |
| `PUT /organization/cost-centers/:id` | Y | Y | Y | – | – | – | – | – |
| `DELETE /organization/cost-centers/:id` | Y | Y | Y | – | – | – | – | – |
| `GET /organization/extensions/:id/history` | Y | Y | Y | – | – | Y | Y | – |
| `POST /organization/extensions` | Y | Y | – | – | – | – | – | – |
| `PUT /organization/extensions/:id` | Y | Y | – | – | – | – | – | – |
| `DELETE /organization/extensions/:id` | Y | Y | – | – | – | – | – | – |
| `POST /organization/extensions/:id/assign` | Y | Y | – | – | – | – | – | – |
| `POST /organization/extensions/:id/unassign` | Y | Y | – | – | – | – | – | – |
| `POST /organization/employees/import` | Y | Y | – | – | – | – | – | – |
| `POST /reports/compare` | Y | Y | Y | D | D | Y | Y | D |
| `GET /reports/saved` | O | O | O | O | O | O | O | O |
| `POST /reports/saved` | O | O | O | O | O | O | O | O |
| `DELETE /reports/saved/:id` | O | O | O | O | O | O | O | O |
| `GET /reports/catalog` | Y | Y | Y | D | D | Y | Y | D |
| `POST /reports/preview` | Y | Y | Y | D | D | Y | Y | D |
| `POST /reports/drilldown` | Y | Y | Y | D | D | Y | Y | D |
| `POST /reports/generate` | Y | Y | Y | D | D | Y | Y | D |
| `POST /reports/schedules` | Y | Y | Y | – | – | – | – | – |
| `PUT /reports/schedules/:id` | Y | Y | Y | – | – | – | – | – |
| `GET /reports/schedules/:id/runs` | Y | Y | Y | – | – | – | – | – |
| `POST /reports/schedules/:id/run` | Y | Y | Y | – | – | – | – | – |
| `GET /reports/:id/download` | Y | Y | Y | D | D | Y | Y | D |
| `GET /alerts/count` | Y | Y | Y | D | D | Y | Y | D |
| `GET /alerts` | Y | Y | Y | D | D | Y | Y | D |
| `PUT /alerts/rules/:id` | Y | Y | Y | – | – | – | – | – |
| `POST /alerts/acknowledge-all` | Y | Y | Y | D | D | – | – | – |
| `POST /alerts/:id/acknowledge` | Y | Y | Y | D | D | – | – | – |
| `GET /admin/overview` | Y | Y | – | – | – | Y | – | – |
| `POST /admin/users` | Y | – | – | – | – | – | – | – |
| `PATCH /admin/users/:id/department` | Y | – | – | – | – | – | – | – |
| `PATCH /admin/users/:id/toggle` | Y | – | – | – | – | – | – | – |
| `POST /admin/users/:id/reset-password` | Y | – | – | – | – | – | – | – |
| `POST /admin/backup` | Y | – | – | – | – | – | – | – |
| `GET /admin/backup/download` | Y | – | – | – | – | – | – | – |
| `GET /admin/backups/:fileName` | Y | – | – | – | – | – | – | – |
| `POST /admin/backups/restore` | Y | – | – | – | – | – | – | – |
| `GET /admin/doctor` | Y | Y | – | – | – | Y | – | – |
| `GET /admin/security-summary` | Y | Y | – | – | – | Y | – | – |
| `GET /admin/commissioning` | Y | Y | – | – | – | Y | – | – |
| `PUT /admin/commissioning` | Y | Y | – | – | – | – | – | – |
| `PATCH /admin/commissioning` | Y | Y | – | – | – | – | – | – |
| `GET /admin/retention` | Y | Y | – | – | – | Y | – | – |
| `PUT /admin/retention` | Y | Y | – | – | – | – | – | – |
| `POST /admin/retention/preview` | Y | Y | – | – | – | Y | – | – |
| `POST /admin/retention/run` | Y | Y | – | – | – | – | – | – |
| `GET /admin/archives/:fileName` | Y | Y | – | – | – | – | – | – |
| `GET /audit-logs` | Y | Y | – | – | – | Y | – | – |
| `GET /audit-logs/export` | Y | Y | – | – | – | Y | – | – |
| `GET /notifications/settings` | Y | Y | Y | – | – | Y | – | – |
| `PUT /notifications/smtp` | Y | Y | – | – | – | – | – | – |
| `POST /notifications/smtp/test` | Y | Y | – | – | – | – | – | – |
| `POST /notifications/webhooks` | Y | Y | – | – | – | – | – | – |
| `PUT /notifications/webhooks/:id` | Y | Y | – | – | – | – | – | – |
| `DELETE /notifications/webhooks/:id` | Y | Y | – | – | – | – | – | – |
| `POST /notifications/webhooks/:id/test` | Y | Y | – | – | – | – | – | – |
| `GET /notifications/deliveries` | Y | Y | Y | – | – | Y | – | – |
| `POST /notifications/deliveries/:id/retry` | Y | Y | Y | – | – | – | – | – |
