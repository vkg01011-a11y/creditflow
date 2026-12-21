import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const route = readFileSync(new URL("../app/routes/app.automations.tsx", import.meta.url), "utf8");
const api = readFileSync(new URL("../app/routes/api.automations.ts", import.meta.url), "utf8");

test("reward name validation is modal-local and uses merchant wording", () => {
  assert.match(route, /Please enter a reward program name\./);
  assert.doesNotMatch(route, /Enter an automation name\./);
  assert.match(route, /\{notice && !builderOpen && \(/);
  assert.match(route, /\{builderError && \(/);
  assert.match(route, /fieldErrors\.name && <span className="cfa-field-error"/);
});

test("Continue only navigates after current and prior steps validate", () => {
  assert.match(route, /function navigateToStep\(targetStep: number\)/);
  assert.match(route, /if \(!validateStepOne\(\)\) return;/);
  assert.match(route, /if \(targetStep >= 3 && !validateStepTwo\(\)\) return;/);
  assert.match(route, /onClick=\{\(\) => navigateToStep\(step \+ 1\)\}/);
  assert.match(route, /type="button"[\s\S]{0,180}onClick=\{\(\) => navigateToStep\(step \+ 1\)\}/);
});

test("Trigger, Conditions and Reward are real step navigation controls", () => {
  assert.match(route, /<nav className="cfa-progress" aria-label="Reward setup steps">/);
  assert.match(route, /onClick=\{\(\) => navigateToStep\(index \+ 1\)\}/);
  assert.match(route, /aria-current=\{step === index \+ 1 \? "step" : undefined\}/);
});

test("Save Reward is separate, guarded and retains the existing create/update request", () => {
  assert.match(route, /function saveRule\(\) \{\s*if \(busy \|\| !validateStepThree\(\)\) return;/);
  assert.match(route, /operation: editingRuleId \? "update" : "create"/);
  assert.match(route, /onClick=\{saveRule\}/);
  assert.match(route, /if \(fetcher\.state !== "idle"\) return;/);
});

test("advanced settings are collapsed by default and retain existing supported configuration fields", () => {
  assert.match(route, /Advanced eligibility settings/);
  assert.match(route, /Reward limits/);
  assert.match(route, /Reward validity and scheduling/);
  assert.match(route, /Priority and combinations/);
  assert.match(route, /id="cf-minimum"/);
  assert.match(route, /id="cf-product-mode"/);
  assert.match(route, /id="cf-collection-mode"/);
  assert.match(route, /id="cf-cap"/);
  assert.match(route, /id="cf-expiry"/);
  assert.match(route, /id="cf-priority"/);
});

test("credit expiry supports 1-day and 7-day presets plus custom day values", () => {
  assert.match(route, /<option value="1">1 day<\/option>/);
  assert.match(route, /<option value="7">7 days<\/option>/);
  assert.match(route, /<option value="custom">Custom days<\/option>/);
  assert.match(route, /id="cf-expiry-custom" type="number" min="1" max="3650" step="1"/);
  assert.match(route, /form\.expiryDaysCustom/);
  assert.match(route, /Number\(form\.expiryDays\) < 1/);
  assert.match(api, /expiryDays < 1/);
});

test("reward example still uses the existing reward calculator", () => {
  assert.match(route, /import \{ calculateReward \} from "\.\.\/domain\/reward-engine\.mjs";/);
  assert.match(route, /calculateReward\(\{/);
});


test("reward list shows priority and supports drag-and-drop plus accessible move controls", () => {
  assert.ok(route.includes("<th>Reward priority</th>"));
  assert.ok(route.includes('className="cfa-priority-handle"'));
  assert.ok(route.includes("draggable={dragEnabled}"));
  assert.ok(route.includes("handleRuleDrop(event, rule.id)"));
  assert.ok(route.includes('Move " + rule.name + " up'));
  assert.ok(route.includes('Move " + rule.name + " down'));
  assert.ok(route.includes("Clear search and choose All to reorder reward priorities."));
  assert.ok(route.includes('operation: "reorder", ruleIds: orderedIds'));
  assert.ok(route.includes('{ createdAt: "asc" },'), "UI tie-break must match evaluator priority order");
});

test("priority reorder is shop-scoped, complete-list validated and persisted atomically", () => {
  assert.ok(api.includes('if (operation === "reorder")'));
  assert.ok(api.includes("where: { shop, archivedAt: null }"));
  assert.ok(api.includes("ruleIds.length !== currentRules.length"));
  assert.ok(api.includes("new Set(ruleIds)"));
  assert.ok(api.includes("data: { priority: index + 1 }"));
  assert.ok(api.includes("db.$transaction(async (tx)"));
  assert.ok(api.includes('{ createdAt: "asc" },'), "API list tie-break must match evaluator priority order");
});


test("fixed store credit hides the example order value and calculation block", () => {
  assert.match(
    route,
    /\{form\.rewardType === "PERCENTAGE" && \(\s*<div className="cfa-field cfa-field--full">\s*<div className="cfa-preview-input-grid">[\s\S]*?id="cf-sample-order"[\s\S]*?Example calculation/,
  );
  assert.match(route, /<div className="cfa-preview-description">\{form\.percentage \|\| "0"\}% of \{previewBasisLabel\}<\/div>/);
});

test("reward expiry appears directly after the reward value and shows its configured lifetime", () => {
  const rewardHeader = route.indexOf("<th>Reward</th>");
  const expiryHeader = route.indexOf("<th>Expiry</th>", rewardHeader);
  const statusHeader = route.indexOf("<th>Status</th>", expiryHeader);
  assert.ok(rewardHeader >= 0 && expiryHeader > rewardHeader && statusHeader > expiryHeader);
  assert.ok(route.includes('data-label="Expiry">'));
  assert.ok(route.includes('rule.expiryDays == null ? "No expiry"'));
  assert.ok(route.includes('${rule.expiryDays} days'));
  assert.match(route, /Credit expires \$\{rule\.expiryDays\} days after it is issued\./);
});

test("Duplicate is available in the three-dot menus rather than as a main row action", () => {
  const actionCellStart = route.indexOf('<td data-label="Actions">');
  const actionCellEnd = route.indexOf("</td>", actionCellStart);
  const actions = route.slice(actionCellStart, actionCellEnd);
  assert.doesNotMatch(actions, /cfa-button cfa-button--quiet[^>]*duplicateRule\(rule\)/);
  assert.match(actions, /<div className="cfa-more-menu">[\s\S]*?duplicateRule\(rule\)[\s\S]*?>Duplicate<\/button>/);
  assert.match(route, /className="cfa-more-menu">\s*<button type="button" disabled=\{busy\} onClick=\{\(event\) => \{ event\.currentTarget\.closest\("details"\)\?\.removeAttribute\("open"\); duplicateRule\(rule\); \}\}>Duplicate<\/button>/);
});
