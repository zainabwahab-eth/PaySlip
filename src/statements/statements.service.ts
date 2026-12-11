import { HttpStatus, Injectable } from '@nestjs/common';
import { AppException } from '../common/errors/app.exception.js';
import { ErrorCode } from '../common/errors/error-codes.js';
import { endOfLagosDate, startOfLagosDate } from '../common/lagos-time.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { csvCell, koboToDecimal, runningBalances } from './statement-rules.js';
import type { StatementDto, StatementQueryDto } from './statement.dto.js';

const MAX_DAYS = 366;
const MAX_LINES = 5000;

const KIND_TEXT: Record<string, string> = {
  SALARY_IN: 'Salary received',
  WALLET_ALLOCATION: 'Moved to wallet',
  TRANSFER_RESERVE: 'Held for transfer (amount and fee)',
  TRANSFER_SETTLE: 'Transfer sent',
  TRANSFER_RELEASE: 'Released from transfer',
  TRANSFER_REVERSAL: 'Transfer returned by the bank',
  FEE: 'Transfer fee',
  WALLET_TO_SALARY: 'Moved from wallet',
};

/**
 * Statements straight from the ledger (PRD FR-23): the opening balance is the
 * sum of the account's entries before the period, each line is one entry, and
 * the closing balance is opening + lines, so the totals reconcile by
 * construction with the account's balance.
 */
@Injectable()
export class StatementsService {
  constructor(private readonly prisma: PrismaService) {}

  async build(userId: string, q: StatementQueryDto): Promise<StatementDto> {
    const start = startOfLagosDate(q.from);
    const end = endOfLagosDate(q.to);
    const days = (end.getTime() - start.getTime()) / 86_400_000;
    if (days < 1 || days > MAX_DAYS) {
      throw new AppException(
        ErrorCode.INVALID_DATE_RANGE,
        `\`from\` must be on or before \`to\`, and the period at most ${MAX_DAYS} days.`,
        HttpStatus.BAD_REQUEST,
      );
    }

    const { account, label } = await this.account(userId, q.walletId);
    if (!account) return this.assemble(q, label, 0n, []);
    const [before, entries] = await Promise.all([
      this.prisma.ledgerEntry.aggregate({
        where: { ledgerAccountId: account.id, createdAt: { lt: start } },
        _sum: { amount: true },
      }),
      this.prisma.ledgerEntry.findMany({
        where: {
          ledgerAccountId: account.id,
          createdAt: { gte: start, lt: end },
        },
        include: {
          posting: {
            select: {
              kind: true,
              transaction: { select: { reference: true, description: true } },
            },
          },
        },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        take: MAX_LINES + 1,
      }),
    ]);
    if (entries.length > MAX_LINES) {
      throw new AppException(
        ErrorCode.INVALID_DATE_RANGE,
        'Too many entries for one statement; choose a shorter period.',
        HttpStatus.BAD_REQUEST,
      );
    }
    return this.assemble(
      q,
      label,
      before._sum.amount ?? 0n,
      entries.map((e) => ({
        date: e.createdAt,
        reference: e.posting.transaction?.reference ?? null,
        kind: e.posting.kind,
        description:
          e.posting.transaction?.description ??
          KIND_TEXT[e.posting.kind] ??
          e.posting.kind,
        amount: e.amount,
      })),
    );
  }

  toCsv(s: StatementDto): string {
    const t = (v: string) => csvCell(v);
    const n = (kobo: bigint) => csvCell(koboToDecimal(kobo), false);
    const rows: string[][] = [
      [t('PaySplit statement')],
      [t('Account'), t(s.account)],
      [t('Period'), t(`${s.from} to ${s.to} (Africa/Lagos)`)],
      [t('Currency'), t(s.currency)],
      [t('Opening balance'), n(s.openingBalance)],
      [],
      [
        'Date',
        'Reference',
        'Kind',
        'Description',
        'Debit',
        'Credit',
        'Balance',
      ],
      ...s.lines.map((l) => [
        l.date.toISOString(),
        t(l.reference ?? ''),
        l.kind,
        t(l.description),
        l.amount < 0n ? n(-l.amount) : '',
        l.amount >= 0n ? n(l.amount) : '',
        n(l.balance),
      ]),
      [],
      [t('Total debits'), n(s.totalDebits)],
      [t('Total credits'), n(s.totalCredits)],
      [t('Closing balance'), n(s.closingBalance)],
    ];
    return rows.map((r) => r.join(',')).join('\r\n') + '\r\n';
  }

  private assemble(
    q: StatementQueryDto,
    account: string,
    opening: bigint,
    lines: Omit<StatementDto['lines'][number], 'balance'>[],
  ): StatementDto {
    const r = runningBalances(opening, lines);
    return {
      account,
      from: q.from,
      to: q.to,
      currency: 'NGN',
      openingBalance: opening,
      totalCredits: r.totalCredits,
      totalDebits: r.totalDebits,
      closingBalance: r.closing,
      lines: r.lines,
    };
  }

  /** The ledger account to state; null until its first posting. */
  private async account(userId: string, walletId?: string) {
    if (!walletId) {
      return {
        label: 'Salary balance',
        account: await this.prisma.ledgerAccount.findUnique({
          where: { code: `user:${userId}:salary` },
        }),
      };
    }
    const wallet = await this.prisma.wallet.findFirst({
      where: { id: walletId, userId },
      select: { name: true },
    });
    if (!wallet) {
      throw new AppException(
        ErrorCode.NOT_FOUND,
        'Wallet not found.',
        HttpStatus.NOT_FOUND,
      );
    }
    return {
      label: `Wallet: ${wallet.name}`,
      account: await this.prisma.ledgerAccount.findUnique({
        where: { code: `wallet:${walletId}` },
      }),
    };
  }
}
