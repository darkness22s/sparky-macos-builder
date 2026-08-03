import { assert, it } from "@effect/vitest";

import {
  applyPreferredCodexDefaultModel,
  mapCodexModelCapabilities,
  mergeCodexModelSources,
} from "./CodexProvider.ts";

it("maps current Codex model capability fields", () => {
  const capabilities = mapCodexModelCapabilities({
    additionalSpeedTiers: [],
    defaultReasoningEffort: "super-high",
    description: "Test model",
    displayName: "GPT Test",
    hidden: false,
    id: "gpt-test",
    isDefault: true,
    model: "gpt-test",
    defaultServiceTier: "flex",
    serviceTiers: [
      {
        id: "priority",
        name: "Fast",
        description: "Lower latency responses.",
      },
      {
        id: "flex",
        name: "Flex",
        description: "Lower-cost asynchronous routing.",
      },
    ],
    supportedReasoningEfforts: [
      {
        description: "Maximum reasoning",
        reasoningEffort: "super-high",
      },
    ],
  });

  assert.deepStrictEqual(capabilities.optionDescriptors, [
    {
      id: "reasoningEffort",
      label: "Reasoning",
      type: "select",
      options: [{ id: "super-high", label: "Super High", isDefault: true }],
      currentValue: "super-high",
    },
    {
      id: "serviceTier",
      label: "Service Tier",
      type: "select",
      options: [
        { id: "default", label: "Standard" },
        {
          id: "priority",
          label: "Fast",
          description: "Lower latency responses.",
        },
        {
          id: "flex",
          label: "Flex",
          description: "Lower-cost asynchronous routing.",
          isDefault: true,
        },
      ],
      currentValue: "flex",
    },
  ]);
});

it("uses standard routing when the catalog has no default service tier", () => {
  const capabilities = mapCodexModelCapabilities({
    additionalSpeedTiers: ["fast"],
    defaultReasoningEffort: "medium",
    defaultServiceTier: null,
    description: "Test model",
    displayName: "GPT Test",
    hidden: false,
    id: "gpt-test",
    isDefault: true,
    model: "gpt-test",
    serviceTiers: [
      {
        id: "priority",
        name: "Fast",
        description: "1.5x speed, increased usage",
      },
    ],
    supportedReasoningEfforts: [],
  });

  assert.deepStrictEqual(capabilities.optionDescriptors, [
    {
      id: "serviceTier",
      label: "Service Tier",
      type: "select",
      options: [
        { id: "default", label: "Standard", isDefault: true },
        {
          id: "priority",
          label: "Fast",
          description: "1.5x speed, increased usage",
        },
      ],
      currentValue: "default",
    },
  ]);
});

it("keeps the OAuth GPT-5.6 effort list exact and compact", () => {
  const capabilities = mapCodexModelCapabilities({
    additionalSpeedTiers: [],
    defaultReasoningEffort: "medium",
    description: "GPT-5.6 model metadata",
    displayName: "GPT-5.6 Luna",
    hidden: false,
    id: "gpt-5.6-luna",
    isDefault: true,
    model: "gpt-5.6-luna",
    defaultServiceTier: null,
    supportedReasoningEfforts: [
      { description: "Off", reasoningEffort: "none" },
      { description: "Fast", reasoningEffort: "low" },
      { description: "Balanced", reasoningEffort: "medium" },
      { description: "Deep", reasoningEffort: "high" },
      { description: "Extra high", reasoningEffort: "xhigh" },
      { description: "Maximum", reasoningEffort: "max" },
    ],
  });

  const reasoning = capabilities.optionDescriptors?.find(
    (descriptor) => descriptor.id === "reasoningEffort" && descriptor.type === "select",
  );
  assert.deepStrictEqual(reasoning, {
    id: "reasoningEffort",
    label: "Reasoning",
    type: "select",
    options: [
      { id: "none", label: "None" },
      { id: "low", label: "Low" },
      { id: "medium", label: "Medium", isDefault: true },
      { id: "high", label: "High" },
      { id: "xhigh", label: "Extra High" },
      { id: "max", label: "Max" },
    ],
    currentValue: "medium",
  });
});

it("lets live GPT-5.6 metadata replace stale OAuth cache efforts", () => {
  const liveCapabilities = mapCodexModelCapabilities({
    additionalSpeedTiers: [],
    defaultReasoningEffort: "low",
    description: "stale live capability fixture",
    displayName: "GPT-5.6 Sol",
    hidden: false,
    id: "gpt-5.6-sol",
    isDefault: true,
    model: "gpt-5.6-sol",
    defaultServiceTier: null,
    supportedReasoningEfforts: [
      { description: "Low", reasoningEffort: "low" },
      { description: "Medium", reasoningEffort: "medium" },
      { description: "High", reasoningEffort: "high" },
      { description: "Extra high", reasoningEffort: "xhigh" },
      { description: "Maximum", reasoningEffort: "max" },
      { description: "Stale", reasoningEffort: "ultra" },
    ],
  });
  const models = mergeCodexModelSources(
    [
      {
        slug: "gpt-5.6-sol",
        name: "GPT-5.6 Sol",
        isCustom: false,
        capabilities: liveCapabilities,
      },
    ],
    [
      {
        id: "gpt-5.6-sol",
        name: "GPT-5.6 Sol",
        defaultReasoningEffort: "low",
        reasoningEfforts: [
          { id: "low" },
          { id: "medium" },
          { id: "high" },
          { id: "xhigh" },
          { id: "max" },
          { id: "ultra" },
        ],
        contextWindowTokens: 272_000,
      },
    ],
    new Map([
      [
        "gpt-5.6-sol",
        {
          id: "gpt-5.6-sol",
          name: "GPT-5.6 Sol",
          defaultReasoningEffort: "low",
          reasoningEfforts: [
            { id: "none" },
            { id: "low" },
            { id: "medium" },
            { id: "high" },
            { id: "xhigh" },
            { id: "max" },
          ],
          contextWindowTokens: 1_050_000,
        },
      ],
    ]),
  );

  const reasoning = models[0]?.capabilities?.optionDescriptors?.find(
    (descriptor) => descriptor.id === "reasoningEffort" && descriptor.type === "select",
  );
  const context = models[0]?.capabilities?.optionDescriptors?.find(
    (descriptor) => descriptor.id === "contextWindow" && descriptor.type === "select",
  );
  assert.deepStrictEqual(
    reasoning?.type === "select" ? reasoning.options.map((option) => option.id) : undefined,
    ["none", "low", "medium", "high", "xhigh", "max"],
  );
  assert.deepStrictEqual(
    context?.type === "select" ? context.options.map((option) => option.id) : undefined,
    ["1050000"],
  );
});

it("does not expose unverified cached reasoning levels", () => {
  const models = mergeCodexModelSources([], [
    {
      id: "gpt-5.6-terra",
      name: "GPT-5.6 Terra",
      reasoningEfforts: [{ id: "low" }, { id: "max" }, { id: "ultra" }],
      contextWindowTokens: 272_000,
    },
  ]);

  assert.deepStrictEqual(models[0]?.capabilities?.optionDescriptors, []);
});

it("marks the most preferred available model as default", () => {
  const models = applyPreferredCodexDefaultModel([
    { slug: "gpt-5.6-terra", name: "GPT-5.6-Terra", isCustom: false, capabilities: null },
    { slug: "gpt-5.4", name: "GPT-5.4", isCustom: false, isDefault: true, capabilities: null },
  ]);

  assert.deepStrictEqual(
    models.map((model) => ({ slug: model.slug, isDefault: model.isDefault })),
    [
      { slug: "gpt-5.6-terra", isDefault: true },
      { slug: "gpt-5.4", isDefault: undefined },
    ],
  );
});

it("prefers sol over terra when both are available", () => {
  const models = applyPreferredCodexDefaultModel([
    { slug: "gpt-5.6-terra", name: "GPT-5.6-Terra", isCustom: false, capabilities: null },
    { slug: "gpt-5.6-sol", name: "GPT-5.6-Sol", isCustom: false, capabilities: null },
  ]);

  assert.deepStrictEqual(models.find((model) => model.isDefault)?.slug, "gpt-5.6-sol");
});

it("keeps Codex's own default when no preferred model is available", () => {
  const models = applyPreferredCodexDefaultModel([
    { slug: "gpt-5.5", name: "GPT-5.5", isCustom: false, capabilities: null },
    { slug: "gpt-5.4", name: "GPT-5.4", isCustom: false, isDefault: true, capabilities: null },
  ]);

  assert.deepStrictEqual(models.find((model) => model.isDefault)?.slug, "gpt-5.4");
});

it("ignores custom models that shadow a preferred slug", () => {
  const models = applyPreferredCodexDefaultModel([
    { slug: "gpt-5.6-sol", name: "gpt-5.6-sol", isCustom: true, capabilities: null },
    { slug: "gpt-5.4", name: "GPT-5.4", isCustom: false, isDefault: true, capabilities: null },
  ]);

  assert.deepStrictEqual(models.find((model) => model.isDefault)?.slug, "gpt-5.4");
});
