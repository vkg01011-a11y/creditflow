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

test("reward example still uses the existing reward calculator", () => {
  assert.match(route, /import \{ calculateReward \} from "\.\.\/domain\/reward-engine\.mjs";/);
  assert.match(route, /calculateReward\(\{/);
});


test("reward list shows priority and supports drag-and-drop plus accessible move controls", () => {
  assert.match(route, /<th>Reward priority<\\/th>/);
  assert.match(route, /className="cfa-priority-handle"/);
  assert.match(route, /draggable=\\{dragEnabled\\}/);
  assert.match(route, /onDrop=\\{canReorderRules && !archived \? \\(event\\) => handleRuleDrop/);
  assert.match(route, /Move " \\+ rule\\.name \\+ " up/);
  assert.match(route, /Move " \\+ rule\\.name \\+ " down/);
  assert.match(route, /clear search and choose All to reorder reward priorities/i);
  assert.match(route, /operation: "reorder", ruleIds: orderedIds/);
});

test("priority reorder is shop-scoped, complete-list validated and persisted atomically", () => {
  assert.match(api, /if \\(operation === "reorder"\\)/);
  assert.match(api, /where: \\{ shop, archivedAt: null \\}/);
  assert.match(api, /ruleIds\\.length !== currentRules\\.length/);
  assert.match(api, /new Set\\(ruleIds\\)/);
  assert.match(api, /data: \\{ priority: index \\+ 1 \\}/);
  assert.match(api, /db\\.\\$transaction\\(async \\(tx\\)/);
});
