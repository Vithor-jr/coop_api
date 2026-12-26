import { BadRequestException, Body, Controller, Delete, Get, Injectable, Module, NotFoundException, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiTags, PartialType } from '@nestjs/swagger';
import { Prisma, ShoppingItemStatus, UrgencyLevel } from '@prisma/client';
import { Type } from 'class-transformer';
import { IsDateString, IsEnum, IsNumber, IsOptional, IsString, IsUUID, Matches, MaxLength, Min } from 'class-validator';
import { AuthUser, CurrentUser } from '../common/auth.types';
import { localToday, partnerOf, toDate } from '../common/helpers';
import { PrismaService } from '../prisma/prisma.service';
import { NotificationsService } from '../notifications/notifications.service';

const money = { maxDecimalPlaces: 2 } as const;

class CreateListDto {
  @IsString() @MaxLength(100) name: string;
}
class ItemDto {
  @IsString() @MaxLength(150) name: string;
  @IsOptional() @Type(() => Number) @IsNumber(money) @Min(0) price?: number;
  @IsOptional() @IsEnum(UrgencyLevel) urgency?: UrgencyLevel;
  @IsOptional() @Type(() => Number) @IsNumber({ maxDecimalPlaces: 2 }) @Min(0.01) quantity?: number;
  @IsOptional() @IsString() description?: string;
  @IsOptional() @IsDateString() dueDate?: string;
}
class UpdateItemDto extends PartialType(ItemDto) {}
class MissingDto {
  @IsString() @MaxLength(150) name: string;
  @IsOptional() @IsString() description?: string;
  @IsOptional() @IsEnum(UrgencyLevel) urgency?: UrgencyLevel;
  @IsOptional() @IsUUID() listId?: string;
}
class ItemQuery {
  @IsOptional() @IsEnum(ShoppingItemStatus) status?: ShoppingItemStatus;
  /** urgency (padrão) | due | name | price */
  @IsOptional() @IsEnum(['urgency', 'due', 'name', 'price']) sort?: 'urgency' | 'due' | 'name' | 'price';
}
class MonthEndDto {
  /** Mês da lista, YYYY-MM (padrão: mês atual). */
  @IsOptional() @Matches(/^\d{4}-(0[1-9]|1[0-2])$/) month?: string;
  /** Inclui todos os itens pendentes, e não só urgentes/faltando/vencendo no mês. */
  @IsOptional() includeAll?: boolean;
}

const URGENCY_RANK: Record<UrgencyLevel, number> = { high: 0, medium: 1, low: 2 };

@Injectable()
export class ShoppingService {
  constructor(private prisma: PrismaService, private notifications: NotificationsService) {}

  // ---------- listas ----------
  createList(user: AuthUser, dto: CreateListDto) {
    return this.prisma.shoppingList.create({ data: { name: dto.name, coupleId: user.coupleId, createdById: user.id } });
  }

  async lists(coupleId: string) {
    const lists = await this.prisma.shoppingList.findMany({ where: { coupleId }, orderBy: [{ closedAt: { sort: 'asc', nulls: 'first' } }, { createdAt: 'desc' }], include: { _count: { select: { items: true } } } });
    const pending = await this.prisma.shoppingItem.groupBy({ by: ['listId'], where: { list: { coupleId }, status: 'pending' }, _count: true });
    return lists.map((l) => ({ ...l, itemCount: l._count.items, pendingCount: pending.find((p) => p.listId === l.id)?._count ?? 0 }));
  }

  private async findList(coupleId: string, id: string) {
    const l = await this.prisma.shoppingList.findFirst({ where: { id, coupleId } });
    if (!l) throw new NotFoundException('Lista não encontrada');
    return l;
  }

  async getList(coupleId: string, id: string, q: ItemQuery) {
    const list = await this.findList(coupleId, id);
    const orderBy: Prisma.ShoppingItemOrderByWithRelationInput[] = q.sort === 'due' ? [{ dueDate: { sort: 'asc', nulls: 'last' } }] : q.sort === 'name' ? [{ name: 'asc' }] : q.sort === 'price' ? [{ price: { sort: 'desc', nulls: 'last' } }] : [];
    let items = await this.prisma.shoppingItem.findMany({ where: { listId: id, status: q.status }, orderBy: orderBy.length ? orderBy : [{ createdAt: 'asc' }] });
    if (!q.sort || q.sort === 'urgency') items = items.sort((a, b) => URGENCY_RANK[a.urgency] - URGENCY_RANK[b.urgency]);
    const estimated = items.filter((i) => i.status === 'pending').reduce((s, i) => s + Number(i.price ?? 0) * Number(i.quantity), 0);
    return { ...list, estimatedTotal: Math.round(estimated * 100) / 100, items };
  }

  async removeList(coupleId: string, id: string) {
    await this.findList(coupleId, id);
    await this.prisma.shoppingList.delete({ where: { id } });
    return { ok: true };
  }

  async closeList(coupleId: string, id: string) {
    await this.findList(coupleId, id);
    return this.prisma.shoppingList.update({ where: { id }, data: { closedAt: new Date() } });
  }

  /** Lista de fim de mês: reúne o que está faltando, é urgente ou vence até o fim do mês. */
  async createMonthEnd(user: AuthUser, dto: MonthEndDto) {
    const t = localToday();
    const [y, m] = dto.month ? dto.month.split('-').map(Number) : [t.getUTCFullYear(), t.getUTCMonth() + 1];
    const period = new Date(Date.UTC(y, m - 1, 1));
    const endOfMonth = new Date(Date.UTC(y, m, 0));
    const sources = await this.prisma.shoppingItem.findMany({
      where: {
        list: { coupleId: user.coupleId, kind: 'general', closedAt: null },
        status: 'pending',
        ...(dto.includeAll ? {} : { OR: [{ reportedMissingAt: { not: null } }, { urgency: 'high' }, { dueDate: { lte: endOfMonth } }] }),
      },
    });
    return this.prisma.$transaction(async (tx) => {
      const list = await tx.shoppingList.create({ data: { coupleId: user.coupleId, createdById: user.id, kind: 'month_end', name: `Compras de fim de mês ${String(m).padStart(2, '0')}/${y}`, periodMonth: period } });
      if (sources.length) {
        await tx.shoppingItem.createMany({ data: sources.map((s) => ({ listId: list.id, addedById: user.id, name: s.name, price: s.price, urgency: s.urgency, quantity: s.quantity, description: s.description, dueDate: s.dueDate })) });
      }
      return { list, itemsCopied: sources.length };
    });
  }

  // ---------- itens ----------
  async addItem(user: AuthUser, listId: string, dto: ItemDto) {
    await this.findList(user.coupleId, listId);
    return this.prisma.shoppingItem.create({ data: { ...dto, dueDate: toDate(dto.dueDate), listId, addedById: user.id } });
  }

  private async findItem(coupleId: string, id: string) {
    const i = await this.prisma.shoppingItem.findFirst({ where: { id, list: { coupleId } } });
    if (!i) throw new NotFoundException('Item não encontrado');
    return i;
  }

  async updateItem(coupleId: string, id: string, dto: UpdateItemDto) {
    await this.findItem(coupleId, id);
    return this.prisma.shoppingItem.update({ where: { id }, data: { ...dto, dueDate: toDate(dto.dueDate) } });
  }

  async setBought(coupleId: string, id: string, bought: boolean) {
    await this.findItem(coupleId, id);
    return this.prisma.shoppingItem.update({ where: { id }, data: bought ? { status: 'bought', boughtAt: new Date() } : { status: 'pending', boughtAt: null } });
  }

  async removeItem(coupleId: string, id: string) {
    await this.findItem(coupleId, id);
    await this.prisma.shoppingItem.delete({ where: { id } });
    return { ok: true };
  }

  /** "Informar falta de algo": cria o item (urgência alta por padrão) na lista indicada ou na lista geral aberta, e avisa o parceiro. */
  async reportMissing(user: AuthUser, dto: MissingDto) {
    let listId = dto.listId;
    if (listId) await this.findList(user.coupleId, listId);
    else {
      const general = await this.prisma.shoppingList.findFirst({ where: { coupleId: user.coupleId, kind: 'general', closedAt: null }, orderBy: { createdAt: 'asc' } });
      listId = general?.id ?? (await this.prisma.shoppingList.create({ data: { coupleId: user.coupleId, createdById: user.id, name: 'Compras da casa' } })).id;
    }
    const item = await this.prisma.shoppingItem.create({ data: { listId, addedById: user.id, name: dto.name, description: dto.description, urgency: dto.urgency ?? 'high', reportedMissingById: user.id, reportedMissingAt: new Date() } });
    const partner = await partnerOf(this.prisma, user.coupleId, user.id);
    if (partner) await this.notifications.notify([partner.id], { type: 'shopping_missing', title: `Faltando em casa: ${dto.name}`, body: dto.description, refTable: 'shopping_items', refId: item.id });
    return item;
  }
}

@ApiTags('shopping')
@ApiBearerAuth()
@Controller('shopping')
export class ShoppingController {
  constructor(private service: ShoppingService) {}

  @Post('missing') missing(@CurrentUser() u: AuthUser, @Body() dto: MissingDto) { return this.service.reportMissing(u, dto); }

  @Post('lists/month-end') monthEnd(@CurrentUser() u: AuthUser, @Body() dto: MonthEndDto) { return this.service.createMonthEnd(u, dto); }
  @Post('lists') createList(@CurrentUser() u: AuthUser, @Body() dto: CreateListDto) { return this.service.createList(u, dto); }
  @Get('lists') lists(@CurrentUser() u: AuthUser) { return this.service.lists(u.coupleId); }
  @Get('lists/:id') getList(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Query() q: ItemQuery) { return this.service.getList(u.coupleId, id, q); }
  @Post('lists/:id/close') close(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string) { return this.service.closeList(u.coupleId, id); }
  @Delete('lists/:id') removeList(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string) { return this.service.removeList(u.coupleId, id); }

  @Post('lists/:id/items') addItem(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: ItemDto) { return this.service.addItem(u, id, dto); }
  @Patch('items/:id') updateItem(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateItemDto) { return this.service.updateItem(u.coupleId, id, dto); }
  @Post('items/:id/bought') bought(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string) { return this.service.setBought(u.coupleId, id, true); }
  @Post('items/:id/unbought') unbought(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string) { return this.service.setBought(u.coupleId, id, false); }
  @Delete('items/:id') removeItem(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string) { return this.service.removeItem(u.coupleId, id); }
}

@Module({ controllers: [ShoppingController], providers: [ShoppingService] })
export class ShoppingModule {}
