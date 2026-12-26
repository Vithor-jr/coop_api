import { BadRequestException, Body, Controller, Delete, Get, Injectable, Module, NotFoundException, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiTags, PartialType } from '@nestjs/swagger';
import { BillStatus, FundMovementType, Prisma, TransactionCategory, TransactionKind } from '@prisma/client';
import { Type } from 'class-transformer';
import { IsBoolean, IsDateString, IsEnum, IsInt, IsNumber, IsOptional, IsString, Matches, Max, MaxLength, Min } from 'class-validator';
import { AuthUser, CurrentUser } from '../common/auth.types';
import { addDays, localToday, plain, toDate } from '../common/helpers';
import { PrismaService } from '../prisma/prisma.service';

const money = { maxDecimalPlaces: 2, allowNaN: false, allowInfinity: false } as const;

class CreateTransactionDto {
  @IsEnum(TransactionKind) kind: TransactionKind;
  @IsEnum(TransactionCategory) category: TransactionCategory;
  @IsString() @MaxLength(255) description: string;
  /** De onde veio (entradas). */
  @IsOptional() @IsString() @MaxLength(100) source?: string;
  @Type(() => Number) @IsNumber(money) @Min(0.01) amount: number;
  @IsOptional() @IsDateString() occurredOn?: string;
  @IsOptional() @IsBoolean() isRecurring?: boolean;
}
class UpdateTransactionDto extends PartialType(CreateTransactionDto) {}
class TransactionQuery {
  @IsOptional() @IsEnum(TransactionKind) kind?: TransactionKind;
  @IsOptional() @IsEnum(TransactionCategory) category?: TransactionCategory;
  @IsOptional() @Matches(/^\d{4}-(0[1-9]|1[0-2])$/) month?: string;
}
class CreateBillDto {
  @IsString() @MaxLength(120) name: string;
  @IsOptional() @IsString() description?: string;
  @Type(() => Number) @IsNumber(money) @Min(0.01) amount: number;
  @IsDateString() dueDate: string;
  @IsOptional() @IsBoolean() isUrgent?: boolean;
  @IsOptional() @IsBoolean() isRecurring?: boolean;
  @IsOptional() @IsInt() @Min(0) @Max(60) remindDaysBefore?: number;
}
class UpdateBillDto extends PartialType(CreateBillDto) {}
class BillQuery {
  @IsOptional() @IsEnum(BillStatus) status?: BillStatus;
  /** due (prazo, padrão) | amount (valor) | urgent (emergência) */
  @IsOptional() @IsEnum(['due', 'amount', 'urgent']) sort?: 'due' | 'amount' | 'urgent';
}
class FundMovementDto {
  @IsEnum(FundMovementType) type: FundMovementType;
  @Type(() => Number) @IsNumber(money) @Min(0.01) amount: number;
  @IsOptional() @IsString() @MaxLength(255) note?: string;
  @IsOptional() @IsDateString() occurredOn?: string;
}
class StatsQuery {
  /** Quantos meses de fluxo de caixa retornar (padrão 6). */
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(36) months?: number;
  /** Mês dos gastos por categoria, YYYY-MM (padrão: mês atual). */
  @IsOptional() @Matches(/^\d{4}-(0[1-9]|1[0-2])$/) month?: string;
}

const INCOME: TransactionCategory[] = ['salary', 'extra_income'];

@Injectable()
export class FinanceService {
  constructor(private prisma: PrismaService) {}

  // ---------- entradas e saídas ----------
  private checkKind(kind: TransactionKind, category: TransactionCategory) {
    const isIncomeCat = INCOME.includes(category);
    if ((kind === 'income') !== isIncomeCat) throw new BadRequestException(kind === 'income' ? 'Entradas usam category salary ou extra_income' : 'Saídas usam category shopping, food ou other');
  }

  createTransaction(user: AuthUser, dto: CreateTransactionDto) {
    this.checkKind(dto.kind, dto.category);
    return this.prisma.transaction.create({ data: { ...dto, occurredOn: toDate(dto.occurredOn), coupleId: user.coupleId, userId: user.id } });
  }

  listTransactions(coupleId: string, q: TransactionQuery) {
    const range = q.month ? (() => { const [y, m] = q.month!.split('-').map(Number); return { gte: new Date(Date.UTC(y, m - 1, 1)), lt: new Date(Date.UTC(y, m, 1)) }; })() : undefined;
    return this.prisma.transaction.findMany({ where: { coupleId, kind: q.kind, category: q.category, ...(range ? { occurredOn: range } : {}) }, orderBy: [{ occurredOn: 'desc' }, { createdAt: 'desc' }] });
  }

  private async tx(coupleId: string, id: string) {
    const t = await this.prisma.transaction.findFirst({ where: { id, coupleId } });
    if (!t) throw new NotFoundException('Lançamento não encontrado');
    return t;
  }

  async updateTransaction(coupleId: string, id: string, dto: UpdateTransactionDto) {
    const cur = await this.tx(coupleId, id);
    this.checkKind(dto.kind ?? cur.kind, dto.category ?? cur.category);
    return this.prisma.transaction.update({ where: { id }, data: { ...dto, occurredOn: toDate(dto.occurredOn) } });
  }

  async removeTransaction(coupleId: string, id: string) {
    await this.tx(coupleId, id);
    await this.prisma.transaction.delete({ where: { id } });
    return { ok: true };
  }

  // ---------- contas ----------
  async createBill(user: AuthUser, dto: CreateBillDto) {
    return this.prisma.bill.create({ data: { ...dto, dueDate: new Date(dto.dueDate), coupleId: user.coupleId, createdById: user.id } });
  }

  async listBills(coupleId: string, q: BillQuery) {
    await this.prisma.bill.updateMany({ where: { coupleId, status: 'pending', dueDate: { lt: localToday() } }, data: { status: 'overdue' } });
    const orderBy: Prisma.BillOrderByWithRelationInput[] = q.sort === 'amount' ? [{ amount: 'desc' }] : q.sort === 'urgent' ? [{ isUrgent: 'desc' }, { dueDate: 'asc' }] : [{ dueDate: 'asc' }];
    return this.prisma.bill.findMany({ where: { coupleId, status: q.status }, orderBy });
  }

  private async bill(coupleId: string, id: string) {
    const b = await this.prisma.bill.findFirst({ where: { id, coupleId } });
    if (!b) throw new NotFoundException('Conta não encontrada');
    return b;
  }

  async updateBill(coupleId: string, id: string, dto: UpdateBillDto) {
    const b = await this.bill(coupleId, id);
    if (b.status === 'paid') throw new BadRequestException('Conta já paga não pode ser editada');
    return this.prisma.bill.update({ where: { id }, data: { ...dto, dueDate: dto.dueDate ? new Date(dto.dueDate) : undefined } });
  }

  async setUrgent(coupleId: string, id: string, isUrgent: boolean) {
    await this.bill(coupleId, id);
    return this.prisma.bill.update({ where: { id }, data: { isUrgent } });
  }

  /** Paga a conta: gera a saída correspondente e, se recorrente, cria a conta do mês seguinte. */
  async payBill(user: AuthUser, id: string) {
    const b = await this.bill(user.coupleId, id);
    if (b.status === 'paid') throw new BadRequestException('Conta já paga');
    return this.prisma.$transaction(async (tx) => {
      const t = await tx.transaction.create({ data: { coupleId: user.coupleId, userId: user.id, kind: 'expense', category: 'other', description: `Conta: ${b.name}`, amount: b.amount } });
      const paid = await tx.bill.update({ where: { id }, data: { status: 'paid', paidAt: new Date(), paidById: user.id, transactionId: t.id } });
      let next = null;
      if (b.isRecurring) {
        const d = b.dueDate;
        const target = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1));
        const lastDay = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
        target.setUTCDate(Math.min(d.getUTCDate(), lastDay));
        next = await tx.bill.create({ data: { coupleId: b.coupleId, createdById: b.createdById, name: b.name, description: b.description, amount: b.amount, dueDate: target, isUrgent: b.isUrgent, isRecurring: true, remindDaysBefore: b.remindDaysBefore } });
      }
      return { bill: paid, transaction: t, nextBill: next };
    });
  }

  async removeBill(coupleId: string, id: string) {
    await this.bill(coupleId, id);
    await this.prisma.bill.delete({ where: { id } });
    return { ok: true };
  }

  // ---------- reserva de emergência ----------
  async fundBalance(coupleId: string) {
    const rows = await this.prisma.emergencyFundMovement.groupBy({ by: ['type'], where: { coupleId }, _sum: { amount: true } });
    const sum = (t: FundMovementType) => Number(rows.find((r) => r.type === t)?._sum.amount ?? 0);
    return Math.round((sum('deposit') - sum('withdrawal')) * 100) / 100;
  }

  async addFundMovement(user: AuthUser, dto: FundMovementDto) {
    if (dto.type === 'withdrawal' && dto.amount > (await this.fundBalance(user.coupleId))) throw new BadRequestException('Saldo insuficiente na reserva de emergência');
    return this.prisma.emergencyFundMovement.create({ data: { ...dto, occurredOn: toDate(dto.occurredOn), coupleId: user.coupleId, userId: user.id } });
  }

  async fund(coupleId: string) {
    const [balance, movements, last3] = await Promise.all([
      this.fundBalance(coupleId),
      this.prisma.emergencyFundMovement.findMany({ where: { coupleId }, orderBy: [{ occurredOn: 'desc' }, { createdAt: 'desc' }], take: 50 }),
      this.prisma.$queryRaw`SELECT coalesce(avg(expense_total), 0) AS avg FROM (SELECT expense_total FROM v_monthly_cashflow WHERE couple_id = ${coupleId}::uuid ORDER BY month DESC LIMIT 3) x`,
    ]);
    const avgExpense = Number((plain(last3) as any[])[0].avg);
    // Referência comum de planejamento: 6 meses de despesas.
    return { balance, suggestedTarget: Math.round(avgExpense * 6 * 100) / 100, progress: avgExpense ? Math.min(1, balance / (avgExpense * 6)) : null, movements };
  }

  async removeFundMovement(coupleId: string, id: string) {
    const r = await this.prisma.emergencyFundMovement.deleteMany({ where: { id, coupleId } });
    if (!r.count) throw new NotFoundException();
    return { ok: true };
  }

  // ---------- infográficos e análise estatística ----------
  async stats(coupleId: string, q: StatsQuery) {
    const months = q.months ?? 6;
    const today = localToday();
    const month = q.month ? new Date(`${q.month}-01T00:00:00Z`) : new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), 1));
    const from = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth() - months + 1, 1));
    const [cashflow, byCategory, billSummary, upcoming, fundBalance] = await Promise.all([
      this.prisma.$queryRaw`SELECT month, income_total AS "income", expense_total AS "expense", balance FROM v_monthly_cashflow WHERE couple_id = ${coupleId}::uuid AND month >= ${from}::date ORDER BY month`,
      this.prisma.$queryRaw`SELECT category, total FROM v_expenses_by_category WHERE couple_id = ${coupleId}::uuid AND month = ${month}::date ORDER BY total DESC`,
      this.prisma.bill.groupBy({ by: ['status'], where: { coupleId, status: { in: ['pending', 'overdue'] } }, _sum: { amount: true }, _count: true }),
      this.prisma.bill.findMany({ where: { coupleId, status: { in: ['pending', 'overdue'] }, dueDate: { lte: addDays(today, 15) } }, orderBy: { dueDate: 'asc' }, take: 10 }),
      this.fundBalance(coupleId),
    ]);
    const expenses = plain<{ category: string; total: number }[]>(byCategory);
    const expenseTotal = expenses.reduce((s, e) => s + e.total, 0);
    const cf = plain<{ month: string; income: number; expense: number; balance: number }[]>(cashflow);
    return {
      cashflow: cf,
      averageMonthlyBalance: cf.length ? Math.round((cf.reduce((s, c) => s + c.balance, 0) / cf.length) * 100) / 100 : 0,
      expensesByCategory: expenses.map((e) => ({ ...e, share: expenseTotal ? e.total / expenseTotal : 0 })),
      bills: Object.fromEntries(billSummary.map((b) => [b.status, { count: b._count, total: Number(b._sum.amount ?? 0) }])),
      upcomingBills: upcoming,
      emergencyFundBalance: fundBalance,
    };
  }
}

@ApiTags('finance')
@ApiBearerAuth()
@Controller('finance')
export class FinanceController {
  constructor(private service: FinanceService) {}
  @Get('stats') stats(@CurrentUser() u: AuthUser, @Query() q: StatsQuery) { return this.service.stats(u.coupleId, q); }

  @Post('transactions') createTx(@CurrentUser() u: AuthUser, @Body() dto: CreateTransactionDto) { return this.service.createTransaction(u, dto); }
  @Get('transactions') listTx(@CurrentUser() u: AuthUser, @Query() q: TransactionQuery) { return this.service.listTransactions(u.coupleId, q); }
  @Patch('transactions/:id') updateTx(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateTransactionDto) { return this.service.updateTransaction(u.coupleId, id, dto); }
  @Delete('transactions/:id') removeTx(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string) { return this.service.removeTransaction(u.coupleId, id); }

  @Post('bills') createBill(@CurrentUser() u: AuthUser, @Body() dto: CreateBillDto) { return this.service.createBill(u, dto); }
  @Get('bills') listBills(@CurrentUser() u: AuthUser, @Query() q: BillQuery) { return this.service.listBills(u.coupleId, q); }
  @Patch('bills/:id') updateBill(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateBillDto) { return this.service.updateBill(u.coupleId, id, dto); }
  @Post('bills/:id/urgent') urgent(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string) { return this.service.setUrgent(u.coupleId, id, true); }
  @Delete('bills/:id/urgent') notUrgent(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string) { return this.service.setUrgent(u.coupleId, id, false); }
  @Post('bills/:id/pay') pay(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string) { return this.service.payBill(u, id); }
  @Delete('bills/:id') removeBill(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string) { return this.service.removeBill(u.coupleId, id); }

  @Get('emergency-fund') fund(@CurrentUser() u: AuthUser) { return this.service.fund(u.coupleId); }
  @Post('emergency-fund/movements') addMovement(@CurrentUser() u: AuthUser, @Body() dto: FundMovementDto) { return this.service.addFundMovement(u, dto); }
  @Delete('emergency-fund/movements/:id') removeMovement(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string) { return this.service.removeFundMovement(u.coupleId, id); }
}

@Module({ controllers: [FinanceController], providers: [FinanceService] })
export class FinanceModule {}
