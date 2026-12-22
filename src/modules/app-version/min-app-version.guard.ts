import { CanActivate, ExecutionContext, HttpException, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Request } from 'express';
import { isUpdateRequired, type MinAppVersions } from './app-version.util';

/** Shown as is by app versions that have no update screen of their own. */
export const UPDATE_REQUIRED_MESSAGE =
  'Қосымшаны дүкеннен жаңартыңыз. / Обновите приложение в магазине, чтобы оформить заказ.';

/** Refuses new orders from outdated apps: they show an old Kaspi payment number. */
@Injectable()
export class MinAppVersionGuard implements CanActivate {
  constructor(private readonly config: ConfigService) {}

  canActivate(context: ExecutionContext): boolean {
    const req = context.switchToHttp().getRequest<Request>();
    const min = this.config.getOrThrow<MinAppVersions>('mobileMinVersion');
    if (isUpdateRequired(min, req.header('x-app-platform'), req.header('x-app-version'))) {
      throw new HttpException(UPDATE_REQUIRED_MESSAGE, 426); // Upgrade Required
    }
    return true;
  }
}
