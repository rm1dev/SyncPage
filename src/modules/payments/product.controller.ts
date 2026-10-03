import { Controller, Get, Header, Param } from '@nestjs/common';
import { ProductService } from './product.service';

/**
 * API عمومی لیست و جزئیات محصولات (بدون احراز هویت).
 * روی هر دو نقش (Master/Edge) سرو می‌شود؛ PaymentsModule بدون شرط نقش
 * در app.module.ts مانت می‌شود و ProductService داده سینک‌شده محلی را می‌خواند.
 *
 * خروجی هر محصول دقیقاً شامل این شش فیلد است:
 *   id, title, description, price, special_price, final_price
 * که final_price برابر specialPrice ?? price است.
 */
@Controller('api/products')
export class ProductController {
  constructor(private readonly products: ProductService) {}

  @Get()
  @Header('Cache-Control', 'public, max-age=300')
  async list() {
    const products = await this.products.list();
    return products.map((p) => this.products.serialize(p));
  }

  @Get(':id')
  @Header('Cache-Control', 'public, max-age=300')
  async get(@Param('id') id: string) {
    return this.products.serialize(await this.products.getById(id));
  }
}
