import type http from 'node:http';
import type { FrostlockCedarEngine } from './cedar-engine.js';
import type { Actor, FreezeWindow, ServiceNode } from './domain.js';
import type { ImmutableAuditLedger } from './ledger.js';
import { handleArenaRoutes } from './arena-routes.js';
import { handleGlobeRoutes } from './globe-routes.js';

/** Shared context handed to every extension route module (Arena, Snow Globe, ...). */
export interface ExtensionContext {
  cedar: FrostlockCedarEngine;
  ledger: ImmutableAuditLedger;
  getActors: () => Actor[];
  getServices: () => ServiceNode[];
  getFreezeWindow: () => FreezeWindow;
  broadcast: (event: string, data: unknown) => void;
  sendJson: (res: http.ServerResponse, status: number, payload: unknown) => void;
  readJsonBody: (req: http.IncomingMessage) => Promise<unknown>;
}

/** Returns true when an extension handled the request. */
export async function handleExtensionRoutes(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  url: URL,
  ctx: ExtensionContext,
): Promise<boolean> {
  if (await handleArenaRoutes(req, res, url, ctx)) return true;
  if (await handleGlobeRoutes(req, res, url, ctx)) return true;
  return false;
}
