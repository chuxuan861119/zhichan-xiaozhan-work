import type { AiModelProfile, ModelCatalog } from "./model.js";
import type { TextPolishConversationModel as ChatModel } from "./text-polish-contract.js";

export function defaultChatModel(profile: AiModelProfile): ChatModel {
  const { profileId, providerId, baseUrl, model, displayName } = profile;
  return { profileId, providerId, baseUrl, model, displayName };
}

export function modelChoices(profile: AiModelProfile) {
  const base = defaultChatModel(profile);
  const catalog: ModelCatalog = profile.catalog?.length
    ? profile.catalog
    : [{ id: profile.model, levels: [] }];
  return catalog.map(({ id, name, levels }) => ({
    target: {
      ...base,
      pinned: true,
      model: id,
      displayName: name ?? (id === profile.model ? profile.displayName : id),
    },
    levels,
  }));
}

export function sameRoute(a: ChatModel, b: ChatModel) {
  return (
    a.profileId === b.profileId &&
    a.providerId === b.providerId &&
    a.baseUrl === b.baseUrl &&
    a.model === b.model
  );
}

// Only the configured route and explicitly discovered alternatives are valid.
// Never trust a display name, endpoint or effort supplied by a saved chat.
export function resolveChatModel(profiles: readonly AiModelProfile[], selection: ChatModel) {
  const profile = profiles.find((item) => item.profileId === selection.profileId);
  if (!profile || profile.providerId !== "deepseek") return null;
  if (!selection.pinned) return sameRoute(profile, selection) ? defaultChatModel(profile) : null;
  const choice = modelChoices(profile).find((item) => sameRoute(item.target, selection));
  if (!choice) return null;
  const effort = selection.reasoningEffort;
  if (effort && !choice.levels.includes(effort)) return null;
  return { ...choice.target, ...(effort ? { reasoningEffort: effort } : {}) };
}
