import type { ContractPackageV1 } from "@sc/nest-common";

type EvaluationPolicy = {
  autoReleaseAllowed: boolean;
  ruleScope: string;
  requiredCondition: string;
  conditionLogic: string;
  invoiceRequired: boolean;
  approvalRequired: boolean;
  approvalQuorum: number;
  holdOnOpenDispute: boolean;
};

export function signedEvaluationPolicy(
  snapshot: ContractPackageV1 | undefined,
  sequence: number,
): EvaluationPolicy | undefined {
  const contract = snapshot?.contract;
  const milestone = snapshot?.milestones.find(
    (terms) => terms.sequence === sequence,
  );
  if (!contract || !milestone) return undefined;

  const { autoReleaseAllowed } = contract;
  const {
    ruleScope,
    requiredCondition,
    conditionLogic,
    invoiceRequired,
    approvalRequired,
    approvalQuorum,
    holdOnOpenDispute,
  } = milestone;
  if (
    typeof autoReleaseAllowed !== "boolean" ||
    typeof ruleScope !== "string" ||
    !ruleScope.trim() ||
    typeof requiredCondition !== "string" ||
    typeof conditionLogic !== "string" ||
    !conditionLogic.trim() ||
    typeof invoiceRequired !== "boolean" ||
    typeof approvalRequired !== "boolean" ||
    typeof approvalQuorum !== "number" ||
    !Number.isSafeInteger(approvalQuorum) ||
    approvalQuorum < 0 ||
    typeof holdOnOpenDispute !== "boolean"
  )
    return undefined;

  return {
    autoReleaseAllowed,
    ruleScope,
    requiredCondition,
    conditionLogic,
    invoiceRequired,
    approvalRequired,
    approvalQuorum,
    holdOnOpenDispute,
  };
}
