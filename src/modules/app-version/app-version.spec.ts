import { ExecutionContext, HttpException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { isOlderVersion, isUpdateRequired, type MinAppVersions } from './app-version.util';
import { MinAppVersionGuard } from './min-app-version.guard';

const off: MinAppVersions = { android: null, ios: null };
const androidOnly: MinAppVersions = { android: '1.1.7', ios: null };
const both: MinAppVersions = { android: '1.1.7', ios: '1.1.7' };

describe('isOlderVersion', () => {
  it.each([
    ['1.1.6', '1.1.7', true],
    ['1.1.7', '1.1.7', false],
    ['1.1.7+28', '1.1.7', false],
    ['1.1.10', '1.1.7', false],
    ['1.2', '1.1.7', false],
    ['', '1.1.7', true],
    ['1.1.6', 'oops', false],
  ])('%s against %s → %s', (version, min, expected) => {
    expect(isOlderVersion(version, min)).toBe(expected);
  });
});

describe('isUpdateRequired', () => {
  it('blocks nobody while no limit is set', () => {
    expect(isUpdateRequired(off, undefined, undefined)).toBe(false);
    expect(isUpdateRequired(off, 'ios', '1.0.0')).toBe(false);
  });

  it('applies the limit of the platform only', () => {
    expect(isUpdateRequired(androidOnly, 'android', '1.1.6')).toBe(true);
    expect(isUpdateRequired(androidOnly, 'ios', '1.1.6')).toBe(false);
  });

  it('blocks apps without headers only when both stores have the update', () => {
    expect(isUpdateRequired(androidOnly, undefined, undefined)).toBe(false);
    expect(isUpdateRequired(both, undefined, undefined)).toBe(true);
  });
});

describe('MinAppVersionGuard', () => {
  const run = (headers: Record<string, string>) => {
    const config = { getOrThrow: () => both } as unknown as ConfigService;
    const context = {
      switchToHttp: () => ({ getRequest: () => ({ header: (n: string) => headers[n] }) }),
    } as unknown as ExecutionContext;
    return new MinAppVersionGuard(config).canActivate(context);
  };

  it('lets a current app through', () => {
    expect(run({ 'x-app-platform': 'ios', 'x-app-version': '1.1.7' })).toBe(true);
  });

  it('answers 426 to an old app', () => {
    try {
      run({});
      throw new Error('not refused');
    } catch (e) {
      expect((e as HttpException).getStatus()).toBe(426);
    }
  });
});
