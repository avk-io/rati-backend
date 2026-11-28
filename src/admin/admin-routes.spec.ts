import { describe, expect, it } from "vitest";
import { RequestMethod } from "@nestjs/common";
import {
  GUARDS_METADATA,
  METHOD_METADATA,
  MODULE_METADATA,
  PATH_METADATA,
} from "@nestjs/common/constants";
import {
  ADMIN_AUDIT_ACTION_METADATA,
  ADMIN_PUBLIC_METADATA,
  ADMIN_ROLES_METADATA,
} from "./admin.constants";
import { AdminModule } from "./admin.module";
import { AdminSessionGuard } from "./admin-session.guard";
import { AdminRolesGuard } from "./admin-roles.guard";

interface RouteInfo {
  controller: string;
  method: string;
  path: string;
  isPublic: boolean;
  roles: string[] | undefined;
  guards: unknown[] | undefined;
  auditAction: string | undefined;
}

const MUTATING_METHODS = new Set([
  RequestMethod.POST,
  RequestMethod.PUT,
  RequestMethod.PATCH,
  RequestMethod.DELETE,
]);

function normalizePath(value: string | string[] | undefined): string {
  if (Array.isArray(value)) return value.join("/");
  return value ?? "";
}

/**
 * Enumerates every controller registered in AdminModule and every routed
 * handler. A new /admin route without the session guard, role guard and role
 * policy fails this test, which is the point.
 */
function adminRoutes(): RouteInfo[] {
  const controllers = (Reflect.getMetadata(MODULE_METADATA.CONTROLLERS, AdminModule) ??
    []) as Array<new (...args: never[]) => unknown>;

  const routes: RouteInfo[] = [];
  for (const controller of controllers) {
    const controllerPath = normalizePath(Reflect.getMetadata(PATH_METADATA, controller));
    const prototype = controller.prototype as Record<string, unknown>;

    for (const name of Object.getOwnPropertyNames(prototype)) {
      if (name === "constructor") continue;
      const descriptor = Object.getOwnPropertyDescriptor(prototype, name);
      const handler = descriptor?.value as ((...args: never[]) => unknown) | undefined;
      if (typeof handler !== "function") continue;

      const method = Reflect.getMetadata(METHOD_METADATA, handler) as RequestMethod | undefined;
      if (method === undefined) continue;

      const handlerPath = normalizePath(Reflect.getMetadata(PATH_METADATA, handler));
      routes.push({
        controller: controller.name,
        method: RequestMethod[method],
        path: `/${controllerPath}/${handlerPath}`.replace(/\/+/g, "/").replace(/\/$/, ""),
        isPublic:
          Reflect.getMetadata(ADMIN_PUBLIC_METADATA, handler) === true ||
          Reflect.getMetadata(ADMIN_PUBLIC_METADATA, controller) === true,
        roles:
          (Reflect.getMetadata(ADMIN_ROLES_METADATA, handler) as string[] | undefined) ??
          (Reflect.getMetadata(ADMIN_ROLES_METADATA, controller) as string[] | undefined),
        guards:
          (Reflect.getMetadata(GUARDS_METADATA, handler) as unknown[] | undefined) ??
          (Reflect.getMetadata(GUARDS_METADATA, controller) as unknown[] | undefined),
        auditAction:
          (Reflect.getMetadata(ADMIN_AUDIT_ACTION_METADATA, handler) as string | undefined) ??
          (Reflect.getMetadata(ADMIN_AUDIT_ACTION_METADATA, controller) as string | undefined),
      });
    }
  }
  return routes;
}

describe("admin route protection", () => {
  const routes = adminRoutes();

  it("finds the expected admin surface", () => {
    expect(routes.length).toBeGreaterThanOrEqual(20);
    expect(routes.some((route) => route.path === "/admin/auth/login")).toBe(true);
    expect(routes.every((route) => route.path === "/admin" || route.path.startsWith("/admin/"))).toBe(
      true,
    );
  });

  it("applies AdminSessionGuard then AdminRolesGuard to every route", () => {
    for (const route of routes) {
      expect(route.guards, `${route.method} ${route.path} has no guards`).toBeDefined();
      expect(
        route.guards,
        `${route.method} ${route.path} must run AdminSessionGuard first`,
      ).toContain(AdminSessionGuard);
      expect(
        route.guards,
        `${route.method} ${route.path} must run AdminRolesGuard`,
      ).toContain(AdminRolesGuard);

      const sessionIndex = (route.guards ?? []).indexOf(AdminSessionGuard);
      const rolesIndex = (route.guards ?? []).indexOf(AdminRolesGuard);
      expect(sessionIndex, `${route.method} ${route.path} guard order`).toBeLessThan(rolesIndex);
    }
  });

  it("gives every non-public route an explicit admin/finance role", () => {
    for (const route of routes) {
      if (route.isPublic) continue;
      expect(route.roles, `${route.method} ${route.path} has no role policy`).toBeDefined();
      expect(route.roles?.length, `${route.method} ${route.path} has no role policy`).toBeGreaterThan(
        0,
      );
      for (const role of route.roles ?? []) {
        expect(["admin", "finance"], `${route.method} ${route.path} role ${role}`).toContain(role);
      }
    }
  });

  it("only allows login to be public", () => {
    const publicRoutes = routes.filter((route) => route.isPublic);
    expect(publicRoutes.map((route) => `${route.method} ${route.path}`)).toEqual([
      "POST /admin/auth/login",
    ]);
  });

  it("audits every mutating route", () => {
    for (const route of routes) {
      if (route.isPublic) continue;
      const isMutating = MUTATING_METHODS.has(RequestMethod[route.method as keyof typeof RequestMethod]);
      if (!isMutating) continue;
      expect(
        route.auditAction,
        `${route.method} ${route.path} has no @AuditAction`,
      ).toBeTruthy();
    }
  });
});
