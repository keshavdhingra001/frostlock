/**
 * Amazon Verified Permissions (AVP) cross-check for the local Cedar engine.
 *
 * The CDK stack deploys the exact same policies/*.cedar + schema into an AVP policy store
 * (one AVP static policy per Cedar statement, @id annotations stripped and kept as the description).
 * This module maps a Frostlock Cedar request (cedar-wasm JSON shapes) onto AVP IsAuthorized,
 * so every decision can be confirmed by AWS's managed Cedar service next to the in-process engine.
 *
 * Env:
 *   FROSTLOCK_AVP_POLICY_STORE_ID  policy store id (CDK output AvpPolicyStoreId)
 *   FROSTLOCK_AVP_POLICY_MAP       JSON { frostlockId: avpPolicyId } (set by CDK) to translate determining policies
 *   AWS_REGION                     region of the policy store
 */
import {
  IsAuthorizedCommand,
  VerifiedPermissionsClient,
  type AttributeValue,
  type EntityItem,
  type IsAuthorizedCommandOutput,
} from '@aws-sdk/client-verifiedpermissions';

export interface CedarUidJson {
  type: string;
  id: string;
}

export interface CedarEntityJson {
  uid: CedarUidJson;
  attrs?: Record<string, unknown>;
  parents?: CedarUidJson[];
}

export interface FrostlockAvpRequest {
  /** `Frostlock::Agent::"strands-sre-01"` or `{ type, id }` */
  principal: string | CedarUidJson;
  /** `Frostlock::Action::"DeployRelease"`, bare `DeployRelease`, or `{ type, id }` */
  action: string | CedarUidJson;
  resource: string | CedarUidJson;
  context?: Record<string, unknown>;
  entities?: CedarEntityJson[];
}

export interface AvpDecision {
  engine: 'amazon-verified-permissions';
  decision: 'ALLOW' | 'DENY';
  /** Frostlock @ids when FROSTLOCK_AVP_POLICY_MAP is known, else raw AVP policy ids */
  determiningPolicies: string[];
  avpPolicyIds: string[];
  errors: string[];
  policyStoreId: string;
  latencyMs: number;
}

export interface AvpClientLike {
  send(command: IsAuthorizedCommand): Promise<IsAuthorizedCommandOutput>;
}

export interface AvpOptions {
  client?: AvpClientLike;
  policyStoreId?: string;
  /** { frostlockId: avpPolicyId } */
  policyMap?: Record<string, string>;
  region?: string;
}

const UID_RE = /^(.+)::"((?:[^"\\]|\\.)*)"$/;

export function parseUid(uid: string | CedarUidJson, defaultType?: string): CedarUidJson {
  if (typeof uid !== 'string') return { type: uid.type, id: uid.id };
  const m = uid.match(UID_RE);
  if (m) return { type: m[1], id: m[2].replace(/\\"/g, '"') };
  if (defaultType) return { type: defaultType, id: uid };
  throw new Error(`Invalid Cedar entity uid: ${uid}`);
}

function isUidLike(v: unknown): v is CedarUidJson {
  return (
    !!v &&
    typeof v === 'object' &&
    !Array.isArray(v) &&
    Object.keys(v as object).length === 2 &&
    typeof (v as CedarUidJson).type === 'string' &&
    typeof (v as CedarUidJson).id === 'string'
  );
}

/** Convert a cedar-wasm JSON value into an AVP AttributeValue. */
export function toAttributeValue(v: unknown): AttributeValue {
  if (typeof v === 'boolean') return { boolean: v };
  if (typeof v === 'number') {
    if (!Number.isInteger(v)) throw new Error(`Cedar Long must be an integer, got ${v}`);
    return { long: v };
  }
  if (typeof v === 'string') return { string: v };
  if (Array.isArray(v)) return { set: v.map(toAttributeValue) };
  if (v && typeof v === 'object') {
    const obj = v as Record<string, unknown>;
    if ('__entity' in obj && isUidLike(obj.__entity)) {
      return { entityIdentifier: { entityType: obj.__entity.type, entityId: obj.__entity.id } };
    }
    if (isUidLike(obj)) return { entityIdentifier: { entityType: obj.type, entityId: obj.id } };
    const record: Record<string, AttributeValue> = {};
    for (const [k, val] of Object.entries(obj)) record[k] = toAttributeValue(val);
    return { record };
  }
  throw new Error(`Unsupported Cedar value: ${String(v)}`);
}

export function toEntityItem(e: CedarEntityJson): EntityItem {
  const attributes: Record<string, AttributeValue> = {};
  for (const [k, v] of Object.entries(e.attrs ?? {})) attributes[k] = toAttributeValue(v);
  return {
    identifier: { entityType: e.uid.type, entityId: e.uid.id },
    attributes,
    parents: (e.parents ?? []).map((p) => ({ entityType: p.type, entityId: p.id })),
  };
}

export function buildIsAuthorizedInput(request: FrostlockAvpRequest, policyStoreId: string) {
  const principal = parseUid(request.principal);
  const action = parseUid(request.action, 'Frostlock::Action');
  const resource = parseUid(request.resource, 'Frostlock::Service');
  const contextMap: Record<string, AttributeValue> = {};
  for (const [k, v] of Object.entries(request.context ?? {})) contextMap[k] = toAttributeValue(v);
  return {
    policyStoreId,
    principal: { entityType: principal.type, entityId: principal.id },
    action: { actionType: action.type, actionId: action.id },
    resource: { entityType: resource.type, entityId: resource.id },
    context: { contextMap },
    entities: { entityList: (request.entities ?? []).map(toEntityItem) },
  };
}

export function loadPolicyMap(raw = process.env.FROSTLOCK_AVP_POLICY_MAP): Record<string, string> {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw) as Record<string, string>;
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

export function isAvpConfigured(): boolean {
  return Boolean(process.env.FROSTLOCK_AVP_POLICY_STORE_ID);
}

let sharedClient: VerifiedPermissionsClient | undefined;

/** Evaluate a Frostlock Cedar request on Amazon Verified Permissions. Fails closed (DENY) on any error. */
export async function isAuthorizedAvp(request: FrostlockAvpRequest, options: AvpOptions = {}): Promise<AvpDecision> {
  const policyStoreId = options.policyStoreId ?? process.env.FROSTLOCK_AVP_POLICY_STORE_ID ?? '';
  const started = Date.now();
  if (!policyStoreId) {
    return {
      engine: 'amazon-verified-permissions',
      decision: 'DENY',
      determiningPolicies: [],
      avpPolicyIds: [],
      errors: ['FAIL_CLOSED_AVP_POLICY_STORE_NOT_CONFIGURED'],
      policyStoreId,
      latencyMs: 0,
    };
  }
  const client =
    options.client ??
    (sharedClient ??= new VerifiedPermissionsClient({ region: options.region ?? process.env.AWS_REGION }));
  const policyMap = options.policyMap ?? loadPolicyMap();
  const reverse = new Map(Object.entries(policyMap).map(([frostlockId, avpId]) => [avpId, frostlockId]));

  try {
    const out = await client.send(new IsAuthorizedCommand(buildIsAuthorizedInput(request, policyStoreId)));
    const avpPolicyIds = (out.determiningPolicies ?? []).map((p) => p.policyId ?? '').filter(Boolean);
    return {
      engine: 'amazon-verified-permissions',
      decision: out.decision === 'ALLOW' ? 'ALLOW' : 'DENY',
      determiningPolicies: avpPolicyIds.map((id) => reverse.get(id) ?? id),
      avpPolicyIds,
      errors: (out.errors ?? []).map((e) => e.errorDescription ?? 'unknown AVP evaluation error'),
      policyStoreId,
      latencyMs: Date.now() - started,
    };
  } catch (err) {
    return {
      engine: 'amazon-verified-permissions',
      decision: 'DENY',
      determiningPolicies: [],
      avpPolicyIds: [],
      errors: [`FAIL_CLOSED_AVP_CALL_FAILED: ${(err as Error).message}`],
      policyStoreId,
      latencyMs: Date.now() - started,
    };
  }
}

/** Compare a local cedar-wasm decision with AVP: `agree` is what the UI/audit ledger should show. */
export async function crossCheckWithAvp(
  request: FrostlockAvpRequest,
  local: { decision: string; determiningPolicies?: string[] },
  options: AvpOptions = {},
): Promise<{ agree: boolean; local: string; avp: AvpDecision }> {
  const avp = await isAuthorizedAvp(request, options);
  const localDecision = String(local.decision).toUpperCase() === 'ALLOW' ? 'ALLOW' : 'DENY';
  return { agree: localDecision === avp.decision, local: localDecision, avp };
}
