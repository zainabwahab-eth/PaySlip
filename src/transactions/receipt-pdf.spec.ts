import { describe, expect, it } from 'vitest';
import { pdfMoney, renderReceiptPdf } from './receipt-pdf.js';

describe('receipt PDF', () => {
  it('spells the currency out (the built-in fonts have no naira sign)', () => {
    expect(pdfMoney(15002500n)).toBe('NGN 150,025.00');
  });

  it('renders a PDF', async () => {
    const pdf = await renderReceiptPdf({
      reference: 'PS20261211K3F9Q2ZD',
      title: 'Transfer receipt',
      type: 'BENEFICIARY_TRANSFER',
      status: 'SUCCESSFUL',
      amount: 15000000n,
      fee: 2500n,
      total: 15002500n,
      totalFormatted: '₦150,025.00',
      currency: 'NGN',
      from: { name: 'Ada Obi', detail: 'Sterling Bank ******1234' },
      to: { name: 'Landlord', detail: 'Sterling Bank ******7503' },
      description: 'Transfer to Landlord',
      providerReference: 'x_trf_SE1_abc',
      completedAt: new Date('2026-12-11T09:04:12Z'),
      completedAtLocal: '11 Dec 2026, 10:04 WAT',
    });
    expect(pdf.subarray(0, 5).toString()).toBe('%PDF-');
    expect(pdf.length).toBeGreaterThan(1000);
  });
});
