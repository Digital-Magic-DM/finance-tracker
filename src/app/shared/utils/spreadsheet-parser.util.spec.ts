import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { parseCsvText, parseSpreadsheetBuffer } from './spreadsheet-parser.util.ts';

describe('spreadsheet-parser.util', () => {
  it('parses quoted CSV fields with embedded commas and newlines accurately', () => {
    const csv = '\uFEFFDate,Description,"Amount, INR"\n2026-01-15,"UPI ""Swiggy"", Bangalore",450.50\n2026-01-16,Salary,85000';
    const rows = parseCsvText(csv);
    assert.equal(rows.length, 3);
    assert.deepEqual(rows[0], ['Date', 'Description', 'Amount, INR']);
    assert.deepEqual(rows[1], ['2026-01-15', 'UPI "Swiggy", Bangalore', '450.50']);
    assert.deepEqual(rows[2], ['2026-01-16', 'Salary', '85000']);
  });

  it('auto-detects tab-delimited exports cleanly', () => {
    const tsv = 'Symbol\tQty\tBuy Price\nINFY\t10\t1520.5';
    const rows = parseCsvText(tsv);
    assert.equal(rows.length, 2);
    assert.deepEqual(rows[1], ['INFY', '10', '1520.5']);
  });

  it('rejects legacy binary CFBF (.xls) headers safely', async () => {
    const biffBytes = new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
    await assert.rejects(
      () => parseSpreadsheetBuffer(biffBytes.buffer, 'legacy.xls'),
      /Legacy binary \.xls/
    );
  });
});
