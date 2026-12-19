import type {
  ExtensionAPI,
  ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import { dependencyPath } from "./dependencies.ts";
import { getPermissionsService } from "./shared.ts";

// Reuse the upstream gate producers, normalizers, extractors and authorizer.
// Only gate resolution is delegated: the serving parent owns policy and YOLO.
const load = (path: string) =>
  import(dependencyPath("@gotgenes/pi-permission-system", `src/${path}.ts`));
const { ToolCallGatePipeline } = await load(
  "handlers/gates/tool-call-gate-pipeline",
);
const { SkillInputGatePipeline } = await load(
  "handlers/gates/skill-input-gate-pipeline",
);
const { PermissionGateHandler } = await load(
  "handlers/permission-gate-handler",
);
const { GateRunner } = await load("handlers/gates/runner");
const { isGateBypass, preResolvedCheckOf } = await load(
  "handlers/gates/descriptor",
);
const { createFailClosedToolCall } = await load("handlers/tool-call-boundary");
const { GateDecisionReporter } = await load("logging/decision-reporter");
const { DecisionAudit } = await load("logging/decision-audit");
const { getSubagentSessionRegistry } = await load(
  "authority/subagent-registry",
);
const {
  AncestorNodes,
  InheritingToolInputFormatterLookup,
  InheritingToolAccessExtractorLookup,
} = await load("authority/inherited-registrations");

interface Check {
  state: "allow" | "deny" | "ask";
  source: string;
  origin: string;
  [key: string]: unknown;
}
interface Resolver {
  resolve(intent: unknown): Check;
  checkPermission(...args: unknown[]): Check;
  denyPatternsCoveredBy(...args: unknown[]): readonly string[];
}
interface ServingPolicy {
  resolve(intent: unknown): Check;
}
interface RelayAuthorizer {
  adjudicatesLocally(): boolean;
  escalate(details: unknown): Promise<unknown>;
}
function forwardedCheck(check: Check): Check {
  return check.state === "allow" && check.source !== "session"
    ? { ...check, state: "ask" }
    : check;
}
interface PermissionNode {
  resolver: Resolver;
  session: {
    sessionRules: unknown;
    authorizerSelection: RelayAuthorizer;
    configStore: { deps: { logger: unknown } };
    forwarding: { deps: { forwarder: { policy: ServingPolicy } } };
  };
  formatterRegistry: unknown;
  accessExtractorRegistry: unknown;
}

export function createBridgeGates(
  pi: ExtensionAPI,
  sessionId: string,
  assertBound: () => void,
) {
  // Keep private integration seams here. A changed upstream layout must fail
  // child activation, not quietly permit execution without the bridge.
  const node = getPermissionsService(sessionId) as unknown as PermissionNode;
  const resolver = node?.resolver;
  const authorizer = node?.session?.authorizerSelection;
  const serving = node?.session?.forwarding?.deps?.forwarder?.policy;
  if (
    typeof resolver?.resolve !== "function" ||
    typeof resolver.checkPermission !== "function" ||
    typeof resolver.denyPatternsCoveredBy !== "function" ||
    typeof authorizer?.escalate !== "function" ||
    typeof authorizer.adjudicatesLocally !== "function" ||
    typeof serving?.resolve !== "function" ||
    !node.session?.sessionRules ||
    !node.session.configStore?.deps?.logger ||
    !node.formatterRegistry ||
    !node.accessExtractorRegistry
  )
    throw new Error("Guard: permission gate composition is unavailable");
  const assertRelay = () => {
    assertBound();
    if (authorizer.adjudicatesLocally())
      throw new Error("Guard: child permission authority is not a relay");
  };
  assertRelay();
  const escalate = authorizer.escalate.bind(authorizer);
  authorizer.escalate = async (details) => {
    assertRelay();
    const decision = await escalate(details);
    assertRelay();
    return decision;
  };
  // An intermediate inbox must forward ordinary allows instead of deciding
  // for its descendants. Leave the service's public resolver untouched, and
  // retain upstream deny ordering and explicit human session grants.
  const resolveIncoming = serving.resolve.bind(serving);
  serving.resolve = (intent) => {
    assertRelay();
    return forwardedCheck(resolveIncoming(intent));
  };
  const logger = node.session.configStore.deps.logger;
  const reporter = new GateDecisionReporter(logger, pi.events);
  const runner = new GateRunner(
    resolver,
    node.session.sessionRules,
    node.session.authorizerSelection,
    reporter,
  );
  const delegatedRunner = {
    run(gate: Record<string, unknown> | null, agentName: string | null) {
      if (!gate || isGateBypass(gate)) return runner.run(gate, agentName);
      const check: Check =
        preResolvedCheckOf(gate) ??
        resolver.resolve({
          kind: "tool",
          surface: gate.surface,
          input: gate.input,
          agentName: agentName ?? undefined,
        });
      // Gate production and deny-first ordering are upstream-owned. The parent
      // decides the resulting fixed facts, except genuine human session grants.
      return runner.run(
        { ...gate, preCheck: forwardedCheck(check) },
        agentName,
      );
    },
  };
  const ancestors = new AncestorNodes(
    { currentSessionId: () => sessionId },
    getSubagentSessionRegistry(),
    getPermissionsService,
  );
  const registry = {
    getAll: () => pi.getAllTools(),
    getActive: () => pi.getActiveTools(),
    setActive: (names: string[]) => pi.setActiveTools(names),
  };
  const gates = new PermissionGateHandler(
    node.session,
    registry,
    new ToolCallGatePipeline(
      { resolve: (intent: unknown) => forwardedCheck(resolver.resolve(intent)) },
      node.session,
      {
        formatters: new InheritingToolInputFormatterLookup(node.formatterRegistry, ancestors),
        extractors: new InheritingToolAccessExtractorLookup(node.accessExtractorRegistry, ancestors),
        denyCoverage: resolver,
      },
    ),
    new SkillInputGatePipeline(resolver),
    delegatedRunner,
  );
  return {
    toolCall: createFailClosedToolCall(
      (event: unknown, ctx: ExtensionContext) =>
        gates.handleToolCall(event, ctx),
      reporter,
      new DecisionAudit(),
      logger,
    ) as (event: unknown, ctx: ExtensionContext) => Promise<unknown>,
    input: (event: unknown, ctx: ExtensionContext) =>
      gates.handleInput(event, ctx),
  };
}
