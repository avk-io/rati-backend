import { UnauthorizedException } from "@nestjs/common";

/**
 * Every authenticated request must resolve to a brand. Returning the first
 * brand from the database when no context exists is a cross-tenant data leak,
 * so missing context is always an error.
 */
export function requireBrandId(brandId?: string | null): string {
  if (!brandId) {
    throw new UnauthorizedException("Brand context is required for this operation");
  }
  return brandId;
}
