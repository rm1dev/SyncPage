import { Controller, Get, Header, Res } from '@nestjs/common';
import { Response } from 'express';
import { isMaster } from '../../config/role';
import { GeoService } from './geo.service';

/**
 * خروجی استان/شهر برای لندینگ‌ها.
 * روی هر دو نقش (Master/Edge) سرو می‌شود:
 *  - Master: از داده سینک‌شده محلی (اگر نبود، سینک فوری)
 *  - Edge: از داده‌ای که از طریق سینک تنظیمات آمده است
 */
@Controller()
export class GeoController {
  constructor(private readonly geo: GeoService) {}

  /**
   * اگر داده نداریم، فقط روی Master یک‌بار سینک فوری می‌کنیم.
   * Edge از منبع بیرونی واکشی نمی‌کند؛ داده از سینک تنظیمات می‌آید.
   */
  private async resolveRaw(): Promise<string | null> {
    let raw = await this.geo.getDataRaw();
    if (!raw && isMaster()) {
      const result = await this.geo.syncNow('on-demand');
      if (result.ok) raw = await this.geo.getDataRaw();
    }
    return raw;
  }

  /** همان خروجی منبع اصلی */
  @Get('provinces/fetch/full.json')
  @Header('Content-Type', 'application/json; charset=UTF-8')
  @Header('Cache-Control', 'public, max-age=300')
  async fullJson(@Res() res: Response) {
    const raw = await this.resolveRaw();

    if (!raw) {
      return res
        .status(503)
        .json({ list: [], error: 'داده استان/شهر هنوز سینک نشده است.' });
    }

    // خروجی خام بدون تغییر ساختار
    return res.send(raw);
  }

  /** متغیر window.CITIES_DATA برای استفاده در HTML لندینگ‌ها */
  @Get('cities.data.js')
  @Header('Content-Type', 'application/javascript; charset=UTF-8')
  @Header('Cache-Control', 'public, max-age=300')
  async citiesDataJs(@Res() res: Response) {
    const raw = await this.resolveRaw();

    const json = raw || '{"list":[]}';
    // داخل اسکریپت، JSON خام امن است؛ اما برای جلوگیری از بسته شدن زودهنگام
    // تگ script، دنباله‌های خطرناک را خنثی می‌کنیم.
    const safe = json
      .replace(/<\/(script)/gi, '<\\/$1')
      .replace(/<!--/g, '<\\!--');

    return res.send(`window.CITIES_DATA = ${safe};\n`);
  }
}
