import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../common/prisma/prisma.service';
import { isMaster } from '../../config/role';

@Injectable()
export class ProductService {
  constructor(private readonly prisma: PrismaService) {}

  list() {
    return this.prisma.product.findMany({
      orderBy: { createdAt: 'desc' },
      include: {
        _count: { select: { formProducts: true, payments: true } },
      },
    });
  }

  listWithFilter(q?: string) {
    const query = q?.trim();
    const where: Prisma.ProductWhereInput | undefined = query
      ? {
          OR: [
            { title: { contains: query, mode: 'insensitive' } },
            { sku: { contains: query, mode: 'insensitive' } },
            { description: { contains: query, mode: 'insensitive' } },
          ],
        }
      : undefined;

    return this.prisma.product.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      include: {
        _count: { select: { formProducts: true, payments: true } },
      },
    });
  }

  async getById(id: string) {
    const product = await this.prisma.product.findUnique({
      where: { id },
      include: {
        _count: { select: { formProducts: true, payments: true } },
      },
    });
    if (!product) throw new NotFoundException('محصول یافت نشد');
    return product;
  }

  /**
   * قیمت نهایی: اگر قیمت ویژه تعریف شده باشد همان، در غیر این صورت قیمت اصلی.
   * این قاعده تنها یک‌بار اینجا تعریف می‌شود تا API عمومی، سینک و درگاه پرداخت
   * هرگز با هم اختلاف پیدا نکنند.
   */
  finalPrice(product: { price: number; specialPrice?: number | null }): number {
    return product.specialPrice ?? product.price;
  }

  /**
   * قاعده «قیمت ویژه نباید از قیمت اصلی بیشتر باشد».
   * specialPrice خالی (null) مجاز است و برابری با قیمت اصلی هم مجاز است.
   */
  private assertSpecialPrice(
    price: number,
    specialPrice: number | null | undefined,
  ): void {
    if (specialPrice != null && specialPrice > price) {
      throw new BadRequestException('قیمت ویژه نباید از قیمت اصلی بیشتر باشد');
    }
  }

  /** خروجی امن (snake_case) برای API عمومی محصولات. */
  serialize(product: {
    id: string;
    title: string;
    sku?: string | null;
    description: string | null;
    price: number;
    specialPrice?: number | null;
  }) {
    return {
      id: product.id,
      title: product.title,
      sku: product.sku ?? null,
      description: product.description,
      price: product.price,
      special_price: product.specialPrice ?? null,
      final_price: this.finalPrice(product),
    };
  }

  async create(data: {
    title: string;
    sku?: string | null;
    price: number;
    specialPrice?: number | null;
    description?: string | null;
  }) {
    const price = Math.max(100, Math.floor(data.price));
    const specialPrice =
      data.specialPrice == null
        ? null
        : Math.max(100, Math.floor(data.specialPrice));
    this.assertSpecialPrice(price, specialPrice);
    const sku = data.sku?.trim() || null;

    const product = await this.prisma.product.create({
      data: {
        title: data.title.trim(),
        sku,
        price,
        specialPrice,
        description: data.description?.trim() || null,
      },
    });

    if (isMaster()) {
      await this.enqueueProductUpsert(product);
    }

    return product;
  }

  async update(
    id: string,
    data: {
      title?: string;
      sku?: string | null;
      price?: number;
      specialPrice?: number | null;
      description?: string | null;
    },
  ) {
    const existing = await this.getById(id);

    // قاعده روی مقادیر نهایی (پس از اعمال تغییرات) بررسی می‌شود تا وقتی فقط یکی
    // از دو قیمت ارسال می‌شود هم نقض نشود.
    const nextPrice =
      data.price !== undefined
        ? Math.max(100, Math.floor(data.price))
        : existing.price;
    const nextSpecialPrice =
      data.specialPrice !== undefined
        ? data.specialPrice == null
          ? null
          : Math.max(100, Math.floor(data.specialPrice))
        : existing.specialPrice;
    this.assertSpecialPrice(nextPrice, nextSpecialPrice);

    const product = await this.prisma.product.update({
      where: { id },
      data: {
        ...(data.title !== undefined ? { title: data.title.trim() } : {}),
        ...(data.sku !== undefined ? { sku: data.sku?.trim() || null } : {}),
        ...(data.price !== undefined ? { price: nextPrice } : {}),
        ...(data.specialPrice !== undefined
          ? { specialPrice: nextSpecialPrice }
          : {}),
        ...(data.description !== undefined
          ? { description: data.description?.trim() || null }
          : {}),
      },
    });

    if (isMaster()) {
      await this.enqueueProductUpsert(product);
    }

    return product;
  }

  async remove(id: string) {
    await this.getById(id);

    await this.prisma.$transaction(async (tx) => {
      await tx.product.delete({ where: { id } });
      await tx.syncTombstone.create({
        data: { entityType: 'PRODUCT', entityKey: id },
      });
      if (isMaster()) {
        const idempotencyKey = `product:delete:${id}:${Date.now()}`;
        await tx.outboxEvent.create({
          data: {
            eventType: 'product.sync',
            idempotencyKey,
            payload: { idempotencyKey, action: 'delete', id },
          },
        });
      }
    });

    return { deleted: true };
  }

  private async enqueueProductUpsert(product: {
    id: string;
    title: string;
    sku: string | null;
    price: number;
    specialPrice: number | null;
    description: string | null;
  }) {
    const idempotencyKey = `product:upsert:${product.id}:${Date.now()}`;
    await this.prisma.outboxEvent.create({
      data: {
        eventType: 'product.sync',
        idempotencyKey,
        payload: {
          idempotencyKey,
          action: 'upsert',
          id: product.id,
          product: {
            id: product.id,
            title: product.title,
            sku: product.sku,
            price: product.price,
            specialPrice: product.specialPrice,
            description: product.description,
          },
        },
      },
    });
  }
}
