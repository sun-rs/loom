import { lstatSync } from 'node:fs';
import { join } from 'node:path';
import { object, type JsonObject } from './protocol.ts';
import {
  collaborationFields, collaborationModes, collaborationSettings, configurableFeatures,
  fields, nullOnly, optionalValues, pinnedRoute, pins,
} from './rpc-policy-data.ts';

export function rerouteLatch(directory: string): string {
  return join(directory, 'model-reroute');
}

export function isRerouted(latch: string): boolean {
  return lstatSync(latch, { throwIfNoEntry: false }) !== undefined;
}

function usesSafeConfig(value: unknown, resumeEffort?: string): boolean {
  if (value == null) return true;
  const config = object(value);
  if (value !== config || Object.keys(config).some(key => key !== 'features' &&
    !(key === 'model_reasoning_effort' && resumeEffort !== undefined && config[key] === resumeEffort))) return false;
  const features = object(config.features);
  return config.features === undefined || config.features === features &&
    Object.entries(features).every(([key, enabled]) => configurableFeatures.includes(key) && enabled === false);
}

export function approvedRoute(configured: JsonObject): boolean {
  return Object.entries(pinnedRoute).every(([key, value]) => configured[key] === value);
}

function usesAllowedCollaboration(value: unknown): boolean {
  if (value == null) return true;
  const { mode, settings: rawSettings } = object(value);
  const settings = object(rawSettings);
  return typeof mode === 'string' && collaborationModes.includes(mode) &&
    Object.keys(object(value)).every(key => collaborationFields.includes(key)) &&
    Object.keys(settings).every(key => collaborationSettings.includes(key)) &&
    settings.model === pinnedRoute.model && settings.reasoning_effort !== 'ultra' && settings.developer_instructions == null;
}

export function permitted(method: string, params: JsonObject, role: string, resumeEffort?: string): boolean {
  const allowed = fields.get(method);
  if (!allowed || Object.entries(params).some(([key, value]) =>
    !allowed.includes(key) && !(value === null && nullOnly.get(method)?.includes(key)))) return false;
  if (!Object.entries(optionalValues).every(([key, value]) => params[key] == null || params[key] === value)) return false;
  if (!usesAllowedCollaboration(params.collaborationMode) || !usesSafeConfig(params.config, resumeEffort) ||
      params.effort === 'ultra' || params.history != null) return false;
  if (method === 'thread/start') return role === 'host' && params.model === pinnedRoute.model && params.ephemeral !== true;
  if (method === 'thread/name/set') return typeof params.name === 'string' && !!params.name.trim();
  return method !== 'account/read' || params.refreshToken !== true;
}

export function pinModel(method: string, params: JsonObject): void {
  Object.assign(params, pins.get(method));
}
