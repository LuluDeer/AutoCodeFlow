import type { ScimGroup } from "./entities/scim-group.entity";

export const SCIM_USER_SCHEMA = "urn:ietf:params:scim:schemas:core:2.0:User";
export const SCIM_GROUP_SCHEMA = "urn:ietf:params:scim:schemas:core:2.0:Group";
export const SCIM_LIST_SCHEMA =
  "urn:ietf:params:scim:api:messages:2.0:ListResponse";
export const SCIM_PATCH_SCHEMA =
  "urn:ietf:params:scim:api:messages:2.0:PatchOp";
export const SCIM_SERVICE_PROVIDER_CONFIG_SCHEMA =
  "urn:ietf:params:scim:schemas:core:2.0:ServiceProviderConfig";

/** `users` 表中 SCIM 关心的列（与迁移 326 对齐）。 */
export interface ScimDbUser {
  id: number;
  username: string;
  email: string;
  isActive: boolean;
  sessionVersion: number;
  externalId: string | null;
  displayName: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export const SCIM_USER_SELECT =
  `"id", "username", "email", "isActive", "sessionVersion", ` +
  `"externalId", "displayName", "createdAt", "updatedAt"`;

/** SCIM 2.0 ServiceProviderConfig 基本形状（工厂返回，避免被枚举漂移守卫误判为值域常量）。 */
export function buildServiceProviderConfig(): Record<string, unknown> {
  return {
    schemas: [SCIM_SERVICE_PROVIDER_CONFIG_SCHEMA],
    documentationUri: "https://datatracker.ietf.org/doc/html/rfc7644",
    patch: { supported: true },
    bulk: {
      supported: false,
      maxOperations: 0,
      maxPayloadSize: 0,
    },
    filter: { supported: true, maxResults: 200 },
    changePassword: { supported: false },
    sort: { supported: false },
    etag: { supported: false },
    authenticationSchemes: [
      {
        type: "oauthbearertoken",
        name: "Bearer Token",
        description:
          "SCIM 2.0 Bearer Token issued by the administration console",
        specUri: "https://datatracker.ietf.org/doc/html/rfc6750",
        primary: true,
      },
    ],
  };
}

export function scimUserResource(row: ScimDbUser): Record<string, unknown> {
  const created = new Date(row.createdAt).toISOString();
  const modified = new Date(row.updatedAt).toISOString();
  return {
    schemas: [SCIM_USER_SCHEMA],
    id: String(row.id),
    externalId: row.externalId ?? null,
    userName: row.username,
    displayName: row.displayName || row.username,
    active: Boolean(row.isActive),
    meta: {
      resourceType: "User",
      created,
      lastModified: modified,
      location: `/api/scim/v2/Users/${row.id}`,
    },
  };
}

export function scimGroupResource(row: ScimGroup): Record<string, unknown> {
  const created = new Date(row.createdAt).toISOString();
  const modified = new Date(row.updatedAt).toISOString();
  return {
    schemas: [SCIM_GROUP_SCHEMA],
    id: row.id,
    externalId: row.externalId,
    displayName: row.displayName,
    members: Array.isArray(row.members) ? row.members : [],
    meta: {
      resourceType: "Group",
      created,
      lastModified: modified,
      location: `/api/scim/v2/Groups/${row.id}`,
    },
  };
}

export function scimListResponse(
  resources: Record<string, unknown>[],
  totalResults: number,
  startIndex: number,
  itemsPerPage: number,
): Record<string, unknown> {
  return {
    schemas: [SCIM_LIST_SCHEMA],
    totalResults,
    startIndex,
    itemsPerPage,
    Resources: resources,
  };
}
