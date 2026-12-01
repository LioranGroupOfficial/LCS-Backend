import { BadRequestException } from '@nestjs/common';

export const DEFAULT_PAGE_SIZE = 10;
export const MAX_PAGE_SIZE = 100;

export interface PageParams {
  page: number;
  limit: number;
  skip: number;
}

export interface PageMetadata {
  page: number;
  limit: number;
  hasMore: boolean;
  nextPage: number | null;
  previousPage: number | null;
}

function positiveInteger(value: unknown): number | null {
  if (value === undefined || value === null || value === '') return null;
  const text = String(value);
  if (!/^[0-9]+$/.test(text)) return null;
  const parsed = Number(text);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
}

export function parsePageParams(
  query: Record<string, unknown>,
  maxLimit = MAX_PAGE_SIZE,
): PageParams {
  if (query.page !== undefined && query.page !== '' && positiveInteger(query.page) === null) {
    throw new BadRequestException({ error: 'page must be a positive integer', code: 'INVALID_PAGINATION' });
  }
  if (query.limit !== undefined && query.limit !== '' && positiveInteger(query.limit) === null) {
    throw new BadRequestException({ error: 'limit must be a positive integer', code: 'INVALID_PAGINATION' });
  }
  const requestedPage = positiveInteger(query.page) ?? 1;
  const requestedLimit = positiveInteger(query.limit) ?? DEFAULT_PAGE_SIZE;
  const limit = Math.min(requestedLimit, maxLimit);
  const page = Math.min(requestedPage, 10_000);
  return { page, limit, skip: (page - 1) * limit };
}

export function pageResult<T>(items: T[], params: PageParams): { items: T[]; pagination: PageMetadata } {
  const hasMore = items.length > params.limit;
  const pageItems = hasMore ? items.slice(0, params.limit) : items;
  return {
    items: pageItems,
    pagination: {
      page: params.page,
      limit: params.limit,
      hasMore,
      nextPage: hasMore ? params.page + 1 : null,
      previousPage: params.page > 1 ? params.page - 1 : null,
    },
  };
}

