import {reconcilePrivacyReports,reconcilePreferencePrivacy} from './privacy';
export { handler } from './resolver';
import { reconcileDecisionReviews, reconcileWorkspaceWork, reconcileWorkspaceErasures } from './store';
export async function reconcile() {
  await reconcileWorkspaceErasures();
  await reconcileWorkspaceWork();
  await reconcilePrivacyReports();
  await reconcilePreferencePrivacy();
  await reconcileDecisionReviews();
  return {statusCode:200,body:'Reassessment sweep completed'};
}
// Rovo agent actions (read-only). Identity comes from the invocation context; see assistant.ts.
import { actions } from './assistant';
type ActionContext=Parameters<typeof actions.searchDecisions>[1];
type ActionPayload=Record<string,unknown>;
export const rovoSearchDecisions=(payload:ActionPayload,context:ActionContext)=>actions.searchDecisions(payload??{},context);
export const rovoDecisionDetails=(payload:ActionPayload,context:ActionContext)=>actions.decisionDetails(payload??{},context);
export const rovoDecisionImpact=(payload:ActionPayload,context:ActionContext)=>actions.decisionImpact(payload??{},context);
export const rovoMyAttention=(payload:ActionPayload,context:ActionContext)=>actions.myAttention(payload??{},context);
export const rovoIssueDecisions=(payload:ActionPayload,context:ActionContext)=>actions.issueDecisions(payload??{},context);
