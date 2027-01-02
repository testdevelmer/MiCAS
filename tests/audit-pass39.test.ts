import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const read = (rel: string) => fs.readFileSync(path.resolve(rel), 'utf8');

function extractFunctionBody(source: string, signature: string): string {
  const start = source.indexOf(signature);
  expect(start, `Missing handler signature: ${signature}`).toBeGreaterThanOrEqual(0);
  const paramOpen = source.indexOf('(', start);
  expect(paramOpen).toBeGreaterThan(start);
  let pDepth = 0;
  let paramClose = -1;
  for (let i = paramOpen; i < source.length; i++) {
    if (source[i] === '(') pDepth++;
    else if (source[i] === ')') {
      pDepth--;
      if (pDepth === 0) {
        paramClose = i;
        break;
      }
    }
  }
  expect(paramClose).toBeGreaterThan(paramOpen);
  const openBrace = source.indexOf('{', paramClose);
  expect(openBrace).toBeGreaterThan(paramClose);
  let depth = 0;
  for (let i = openBrace; i < source.length; i++) {
    const ch = source[i];
    if (ch === '{') depth++;
    else if (ch === '}') {
      depth--;
      if (depth === 0) return source.slice(openBrace, i + 1);
    }
  }
  throw new Error(`Unclosed function body for: ${signature}`);
}

describe('Audit Pass 39 lifecycle and double-submit regressions', () => {
  it('uses StrictMode-safe mountedRef guards in AdminLinuxView, PbxOrganizationView, AccountingTariffsView, and ChangePasswordModal', () => {
    const targets: Array<{ file: string; handlers: string[]; doubleSubmitGuards?: Record<string, string> }> = [
      {
        file: 'src/views/AdminLinuxView.tsx',
        handlers: [
          'async function runDoctor()',
          'async function handleFileAction(',
          'async function handleRestoreBackupUpload()',
          'async function handleCreateUser(',
          'async function assignDepartment(',
          'async function setOperatorActive(',
          'async function handleResetUserPassword(',
          'async function retentionFailure(',
          'async function handlePreviewRetention(',
          'async function handleSaveRetentionPolicy(',
          'async function handleRunRetentionNow()',
          'async function toggleCommissioning(',
        ],
        doubleSubmitGuards: {
          'async function runDoctor()': 'if (doctorLoading) return;',
          'async function handleFileAction(': 'if (fileRequest.current || restoring || restoreTarget || isAuditor) return;',
        },
      },
      {
        file: 'src/views/PbxOrganizationView.tsx',
        handlers: [
          'async function handleSavePbxInline(',
          'async function handleCreateSiteWithPbx(',
          'async function handleDeletePbx(',
          'async function handleCreateSite(',
          'async function handleSaveSiteEdit(',
          'async function handleDeleteSite(',
          'async function handleSaveEnterprise(',
          'async function handleSaveDepartment(',
          'async function handleDeleteDepartment(',
          'async function handleSaveCostCenter(',
          'async function handleDeleteCostCenter(',
          'async function handleSaveEmployee(',
          'async function handleDeleteEmployee(',
          'async function handleBulkImport(',
          'async function handleSaveExtension(',
          'async function handleDeleteExtension(',
          'async function handleAssignControllerTariffPlan(',
          'async function handleAssignTrunkPlan(',
          'async function handleSaveTrunkGroup(',
          'async function handleDeleteTrunkGroup(',
          'async function handleSaveTrunk(',
          'async function handleDeleteTrunk(',
          'async function handleRerateOpenCallsForTrunks()',
          'async function handleQuickAssignTrunkGroup(',
          'async function handleQuickAssignAccountCodeCostCenter(',
          'async function handleSaveAccountCode(',
          'async function handleDeleteAccountCode(',
          'async function handleAddAreaCode(',
        ],
        doubleSubmitGuards: {
          'async function handleSavePbxInline(': 'if (savingPbx) return;',
          'async function handleCreateSiteWithPbx(': 'if (creatingSitePbx) return;',
          'async function handleCreateSite(': 'if (savingSiteRef.current) return;',
          'async function handleSaveSiteEdit(': 'savingSiteRef.current',
          'async function handleSaveCostCenter(': 'if (savingCostCenter) return;',
          'async function handleAssignControllerTariffPlan(': 'if (savingPbx) return;',
          'async function handleSaveTrunkGroup(': 'if (directoryBusy || groupDraft.changed) return;',
          'async function handleSaveTrunk(': 'if (directoryBusy || trunkDraft.changed) return;',
          'async function handleRerateOpenCallsForTrunks()': 'if (directoryBusy) return;',
          'async function handleAssignTrunkPlan(': 'if (directoryBusy) return;',
          'async function handleQuickAssignTrunkGroup(': 'if (directoryBusy) return;',
          'async function handleQuickAssignAccountCodeCostCenter(': 'if (directoryBusy) return;',
          'async function handleSaveAccountCode(': 'if (directoryBusy || accountDraft.changed) return;',
        },
      },
      {
        file: 'src/views/AccountingTariffsView.tsx',
        handlers: [
          'async function handleRerate(',
          'async function handleCreatePeriod(',
          'async function handleLockPeriod(',
          'async function handleCreateAdjustment(',
          'async function handleApplyMarkup()',
          'async function runPlanAction(',
          'async function handleSaveNewVersion(',
          'async function handlePublishDraftVersion(',
        ],
        doubleSubmitGuards: {
          'async function handleApplyMarkup()': 'applyingMarkup',
        },
      },
      {
        file: 'src/components/ChangePasswordModal.tsx',
        handlers: ['async function handleSubmit('],
        doubleSubmitGuards: {
          'async function handleSubmit(': 'if (saving) return;',
        },
      },
    ];

    for (const target of targets) {
      const source = read(target.file);
      expect(source, `${target.file} should declare mountedRef`).toContain('const mountedRef = useRef(true);');
      expect(source, `${target.file} should reset mountedRef on mount`).toContain('mountedRef.current = true;');
      expect(source, `${target.file} should clear mountedRef on cleanup`).toContain('mountedRef.current = false;');

      for (const sig of target.handlers) {
        const body = extractFunctionBody(source, sig);
        expect(body, `${target.file} -> ${sig} should guard with mountedRef.current`).toContain('mountedRef.current');
        const guard = target.doubleSubmitGuards?.[sig];
        if (guard) {
          expect(body, `${target.file} -> ${sig} should contain double-submit guard`).toContain(guard);
        }
      }
    }
  });

  it('keeps HelpView Local billing toggle labels aligned with AccountingTariffsView without legacy banner copy', () => {
    const tariffsSource = read('src/views/AccountingTariffsView.tsx');
    const helpSource = read('src/views/HelpView.tsx');

    expect(tariffsSource).toContain('Local: Free');
    expect(tariffsSource).toContain('Local: Billed');
    expect(tariffsSource).not.toContain('Local: Free in Plan');
    expect(tariffsSource).not.toContain('Local: Bill by Rules');
    expect(tariffsSource).not.toContain('Charge by rules');
    expect(tariffsSource).not.toContain('Local landline calls are free in this plan');

    expect(helpSource).toContain('Local: Free');
    expect(helpSource).toContain('Local: Billed');
    expect(helpSource).not.toContain('Local: Free in Plan');
    expect(helpSource).not.toContain('Local: Bill by Rules');
  });
});
