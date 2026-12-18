import type { CuaModelRecommendation } from "@t3tools/t3bot-contracts/cua";

interface Provider {
  readonly providerInstanceId: string;
  readonly driverKind: string;
  readonly displayName: string;
  readonly enabled: boolean;
  readonly authenticated?: boolean;
  readonly models: ReadonlyArray<{ id: string; label?: string }>;
}
type Ranking = Pick<CuaModelRecommendation, "score" | "tier" | "estimatedSpeed" | "reasons">;
type PickInfo = Ranking & {
  model: string;
  label: string;
  driverKind: string;
  providerDisplayName: string;
};
function cloud(
  model: string,
  label: string,
  score: number,
  tier: Ranking["tier"],
  estimatedSpeed: Ranking["estimatedSpeed"],
  reason: string,
): PickInfo {
  const [driverKind, providerDisplayName] = model.startsWith("gemini")
    ? ["antigravity", "Antigravity"]
    : model.startsWith("claude")
      ? ["claudeAgent", "Claude"]
      : ["codex", "Codex"];
  return {
    model,
    label,
    score,
    tier,
    estimatedSpeed,
    reasons: [reason],
    driverKind,
    providerDisplayName,
  };
}
const picks = [
  cloud(
    "gemini-live",
    "Gemini Live",
    100,
    "fast-vision",
    "ultra-fast",
    "Prioritizes rapid visual feedback during interactive tasks.",
  ),
  cloud(
    "gemini-4-hydrogen",
    "Gemini 4 Hydrogen",
    99,
    "best-overall",
    "ultra-fast",
    "Prioritizes fast multimodal screen and action loops.",
  ),
  cloud(
    "gpt-6.1-terra",
    "OpenAI GPT-6.1 Terra",
    98,
    "best-overall",
    "fast",
    "Prioritizes precise desktop targeting and visual grounding.",
  ),
  cloud(
    "gemini-4-neon",
    "Gemini 4 Neon",
    94,
    "high-reasoning",
    "balanced",
    "For multi-step visual planning.",
  ),
  cloud(
    "gpt-6.3-astra",
    "GPT-6.3 Astra",
    93,
    "high-reasoning",
    "deep",
    "For complex workflows and recovery.",
  ),
  cloud(
    "claude-sonnet-5-5",
    "Claude Sonnet 5.5",
    92,
    "best-overall",
    "balanced",
    "Balances screen interpretation and tool use.",
  ),
  cloud(
    "gemini-4-carbon",
    "Gemini 4 Carbon",
    91,
    "high-reasoning",
    "deep",
    "For complex screen interpretation.",
  ),
  cloud(
    "gpt-6.2-sol",
    "GPT-6.2 Sol",
    90,
    "high-reasoning",
    "balanced",
    "For tool-driven desktop workflows.",
  ),
  cloud(
    "claude-opus-5-5",
    "Claude Opus 5.5",
    89,
    "high-reasoning",
    "deep",
    "For reasoning over complex interfaces.",
  ),
  cloud(
    "gpt-6-luna",
    "GPT-6 Luna",
    88,
    "fast-vision",
    "fast",
    "For frequent observation and action cycles.",
  ),
  cloud(
    "claude-haiku-5-5",
    "Claude Haiku 5.5",
    87,
    "fast-vision",
    "fast",
    "For short interactive tasks.",
  ),
];
export function recommendCuaModels(providers: ReadonlyArray<Provider>): {
  readonly recommended: CuaModelRecommendation | null;
  readonly available: ReadonlyArray<CuaModelRecommendation>;
  readonly suggestedToConnect: ReadonlyArray<CuaModelRecommendation>;
} {
  const available: CuaModelRecommendation[] = [];
  const present = new Set<string>();
  for (const provider of providers) {
    if (!provider.enabled || provider.authenticated === false) continue;
    for (const model of provider.models) {
      const id =
        model.id
          .toLowerCase()
          .split("/")
          .at(-1)
          ?.replace(/^gemini-4-live/, "gemini-live")
          .replace("5.5", "5-5") ?? "";
      if (!id || /(?:embedding|rerank|audio-only|text-only)/.test(id)) continue;
      const match = picks.find((p) => id.startsWith(p.model));
      if (match) present.add(match.model);
      const vision = /(?:vision|llava|(?:^|[-_])vl(?:[-_:]|$)|pixtral|multimodal)/i.test(
        id + "-" + (model.label ?? ""),
      );
      const local = /ollama|local|lm[- ]?studio|llama.cpp/i.test(
        provider.driverKind + " " + provider.displayName,
      );
      const rank: Ranking = match ?? {
        score: vision ? 80 : 30,
        tier: local ? "local" : "available",
        estimatedSpeed: "balanced",
        reasons: [
          vision
            ? "The model name indicates vision support."
            : "Verify image input and tool support before use.",
        ],
      };
      available.push({
        ...rank,
        providerInstanceId: provider.providerInstanceId,
        driverKind: provider.driverKind,
        providerDisplayName: provider.displayName,
        model: model.id,
        label: model.label || match?.label || model.id,
        available: true,
        recommended: false,
      });
    }
  }
  available.sort((a, b) => b.score - a.score || a.model.localeCompare(b.model));
  if (available[0]) available[0] = { ...available[0], recommended: true };
  const suggestedToConnect = picks
    .filter((p) => p.score >= 98 && !present.has(p.model))
    .map((p) => ({ ...p, available: false, recommended: false }));
  return { recommended: available[0] ?? null, available, suggestedToConnect };
}
