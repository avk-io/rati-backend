import { BadRequestException } from "@nestjs/common";

export interface CursorValue {
  createdAt: Date;
  id: string;
}

export function decodeCursor(cursor?: string): CursorValue | null {
  if (!cursor) return null;
  try {
    const raw = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8"));
    const createdAt = new Date(raw?.createdAt);
    const id = String(raw?.id || "");
    if (Number.isNaN(createdAt.getTime()) || !id) throw new Error("invalid");
    return { createdAt, id };
  } catch {
    throw new BadRequestException("cursor is invalid");
  }
}

export function encodeCursor(item: { id: string; createdAt: Date }): string {
  return Buffer.from(
    JSON.stringify({ createdAt: item.createdAt.toISOString(), id: item.id }),
    "utf8",
  ).toString("base64url");
}

export function cursorWhere(cursor?: string): Record<string, unknown> {
  const value = decodeCursor(cursor);
  if (!value) return {};
  return {
    OR: [
      { createdAt: { lt: value.createdAt } },
      { createdAt: value.createdAt, id: { lt: value.id } },
    ],
  };
}

export function pageResult<T extends { id: string; createdAt: Date }>(
  rows: T[],
  limit: number,
): { data: T[]; nextCursor: string | null } {
  const hasMore = rows.length > limit;
  const data = hasMore ? rows.slice(0, limit) : rows;
  return {
    data,
    nextCursor: hasMore && data.length > 0 ? encodeCursor(data[data.length - 1]) : null,
  };
}

export const CURSOR_ORDER = [{ createdAt: "desc" as const }, { id: "desc" as const }];
