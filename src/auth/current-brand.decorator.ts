import { createParamDecorator, ExecutionContext } from "@nestjs/common";

export const CurrentBrand = createParamDecorator((data: string | undefined, ctx: ExecutionContext) => {
  const request = ctx.switchToHttp().getRequest();
  const brand = request.brand;
  if (!brand) return null;
  return data ? brand[data] : brand;
});
