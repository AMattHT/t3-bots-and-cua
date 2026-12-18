import { EnvironmentId } from "@t3tools/contracts";
import {
  EndpointId,
  type Endpoint,
  type EndpointArch,
  type EndpointCreateInput,
  type EndpointOs,
  type T3Bot,
} from "@t3tools/t3bot-contracts/index";
import type { EnvironmentPresentation } from "../state/environments";

export const VIRTUAL_ENV_PREFIX = "__t3env__:";

export function isVirtualEnvChoice(value: string): boolean {
  return value.startsWith(VIRTUAL_ENV_PREFIX);
}

export function virtualEnvId(value: string): EnvironmentId {
  return EnvironmentId.make(value.slice(VIRTUAL_ENV_PREFIX.length));
}

export function mapEnvironmentOs(os: string | undefined): EndpointOs {
  if (os === "windows" || os === "win32") return "windows";
  if (os === "darwin" || os === "macos") return "macos";
  return "linux";
}

export function mapEnvironmentArch(arch: string | undefined): EndpointArch {
  if (arch === "x64") return "x64";
  if (arch === "arm64") return "arm64";
  return "unknown";
}

export function environmentToEndpointInput(
  environment: EnvironmentPresentation,
): EndpointCreateInput {
  const platform = environment.serverConfig?.environment.platform;
  return {
    name: environment.label,
    os: mapEnvironmentOs(platform?.os),
    arch: mapEnvironmentArch(platform?.arch),
    connection: {
      transport: "linked-environment",
      environmentId: environment.environmentId,
    },
    policy: {
      approvalMode: "ask-risky",
      maxConcurrency: 4,
      commandTimeoutMs: 60_000,
      allowedCommandPrefixes: [],
      blockedCommandPatterns: [],
    },
  };
}

export function findEndpointForEnvironment(
  endpoints: readonly Endpoint[],
  catalogEnvironmentId: EnvironmentId,
  targetEnvironmentId: EnvironmentId,
): Endpoint | undefined {
  if (targetEnvironmentId === catalogEnvironmentId) {
    return endpoints.find((endpoint) => endpoint.connection.transport === "local");
  }
  return endpoints.find(
    (endpoint) =>
      endpoint.connection.transport === "linked-environment" &&
      endpoint.connection.environmentId === targetEnvironmentId,
  );
}

export interface CuaExecutionTarget {
  readonly environmentId: EnvironmentId;
  readonly endpointId: EndpointId;
  readonly botId: T3Bot["id"] | undefined;
  readonly label: string;
  readonly directEnvironment: EnvironmentPresentation | undefined;
  readonly isRemoteDirect: boolean;
  readonly isOnline: boolean;
}

export function resolveCuaExecutionTarget(input: {
  readonly catalogEnvironmentId: EnvironmentId;
  readonly bot: T3Bot;
  readonly endpoint: Endpoint | undefined;
  readonly environments: readonly EnvironmentPresentation[];
  readonly connectedIds: readonly EnvironmentId[];
  readonly overrideEnvironmentId?: EnvironmentId | undefined;
}): CuaExecutionTarget | undefined {
  const connectedSet = new Set(input.connectedIds);
  if (input.overrideEnvironmentId) {
    const chosen = input.environments.find(
      (environment) => environment.environmentId === input.overrideEnvironmentId,
    );
    if (chosen) {
      const isCatalog = chosen.environmentId === input.catalogEnvironmentId;
      return {
        environmentId: chosen.environmentId,
        endpointId: EndpointId.make("local"),
        botId: isCatalog ? input.bot.id : undefined,
        label: chosen.label,
        directEnvironment: chosen,
        isRemoteDirect: !isCatalog,
        isOnline: connectedSet.has(chosen.environmentId),
      };
    }
  }
  if (!input.endpoint) return undefined;
  if (input.endpoint.connection.transport === "local") {
    const current = input.environments.find(
      (environment) => environment.environmentId === input.catalogEnvironmentId,
    );
    return {
      environmentId: input.catalogEnvironmentId,
      endpointId: input.endpoint.id,
      botId: input.bot.id,
      label: current?.label ?? input.endpoint.name,
      directEnvironment: current,
      isRemoteDirect: false,
      isOnline: connectedSet.has(input.catalogEnvironmentId),
    };
  }
  if (input.endpoint.connection.transport === "linked-environment") {
    const linkedEnvId = EnvironmentId.make(input.endpoint.connection.environmentId);
    const direct = input.environments.find(
      (environment) => environment.environmentId === linkedEnvId,
    );
    if (direct && connectedSet.has(linkedEnvId)) {
      const isCatalog = linkedEnvId === input.catalogEnvironmentId;
      return {
        environmentId: linkedEnvId,
        endpointId: EndpointId.make("local"),
        botId: isCatalog ? input.bot.id : undefined,
        label: direct.label,
        directEnvironment: direct,
        isRemoteDirect: !isCatalog,
        isOnline: true,
      };
    }
    return {
      environmentId: input.catalogEnvironmentId,
      endpointId: input.endpoint.id,
      botId: input.bot.id,
      label: direct?.label ?? input.endpoint.name,
      directEnvironment: direct,
      isRemoteDirect: false,
      isOnline: input.endpoint.health.status === "online",
    };
  }
  return {
    environmentId: input.catalogEnvironmentId,
    endpointId: input.endpoint.id,
    botId: input.bot.id,
    label: input.endpoint.name,
    directEnvironment: undefined,
    isRemoteDirect: false,
    isOnline: input.endpoint.health.status === "online",
  };
}

export function buildComputerChoices(input: {
  readonly catalogEnvironmentId: EnvironmentId;
  readonly endpoints: readonly Endpoint[];
  readonly environments: readonly EnvironmentPresentation[];
  readonly connectedIds: readonly EnvironmentId[];
  readonly allowed?: readonly EndpointId[] | undefined;
  readonly offlineSuffix: string;
}): ReadonlyArray<readonly [string, string]> {
  const connectedSet = new Set(input.connectedIds);
  const items: Array<readonly [string, string]> = [];
  const coveredEndpointIds = new Set<string>();

  for (const environment of input.environments) {
    const existing = findEndpointForEnvironment(
      input.endpoints,
      input.catalogEnvironmentId,
      environment.environmentId,
    );
    if (input.allowed && (!existing || !input.allowed.includes(existing.id))) continue;
    const online = connectedSet.has(environment.environmentId);
    const label = online ? environment.label : `${environment.label} (${input.offlineSuffix})`;
    if (existing) {
      coveredEndpointIds.add(existing.id);
      items.push([existing.id, label]);
    } else if (!input.allowed) {
      items.push([`${VIRTUAL_ENV_PREFIX}${environment.environmentId}`, label]);
    }
  }

  for (const endpoint of input.endpoints) {
    if (coveredEndpointIds.has(endpoint.id)) continue;
    if (input.allowed && !input.allowed.includes(endpoint.id)) continue;
    items.push([endpoint.id, endpoint.name]);
  }
  return items;
}
