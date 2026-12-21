import { z } from "zod";
import { type ModelCatalog, ReasoningEffortSchema } from "../../shared/ai-correction/model.js";
import { AiRequestError, type GetJson } from "./https-json-client.js";

const MAX_DISCOVERED_MODELS = 200;
const ModelListSchema = z
  .object({
    data: z
      .array(
        z.object({
          id: z.string().trim().max(200),
          name: z.string().trim().max(120).nullish(),
          input_modalities: z.array(z.string()).nullish(),
          output_modalities: z.array(z.string()).nullish(),
          effort: z.object({ supported_levels: z.array(z.string()).optional() }).nullish(),
        }),
      )
      .max(MAX_DISCOVERED_MODELS),
  })
  .passthrough();

export class AiModelDiscoveryService {
  constructor(private readonly getJson: GetJson) {}

  async discover(input: Parameters<AiModelDiscoveryService["catalog"]>[0]): Promise<string[]> {
    return (await this.catalog(input)).map((item) => item.id);
  }

  async catalog(input: {
    baseUrl: string;
    apiKey: string;
    timeoutMs: number;
    signal: AbortSignal;
  }): Promise<ModelCatalog> {
    const endpoint = new URL(
      "models",
      input.baseUrl.endsWith("/") ? input.baseUrl : `${input.baseUrl}/`,
    );
    try {
      const response = ModelListSchema.parse(
        await this.getJson(endpoint, {
          authorization: `Bearer ${input.apiKey}`,
          timeoutMs: input.timeoutMs,
          signal: input.signal,
        }),
      );
      const catalog: ModelCatalog = [];
      for (const entry of response.data) {
        const { id, name, effort, input_modalities, output_modalities } = entry;
        if (
          !id ||
          id.length > 120 ||
          catalog.some((item) => item.id === id) ||
          (input_modalities && !input_modalities.includes("text")) ||
          (output_modalities && !output_modalities.includes("text"))
        )
          continue;
        const levels = ReasoningEffortSchema.options.filter((level) =>
          effort?.supported_levels?.includes(level),
        );
        catalog.push({ id, ...(name ? { name } : {}), levels });
      }
      return catalog;
    } catch (error) {
      if (error instanceof AiRequestError) throw error;
      throw new AiRequestError("该提供商未返回可识别的模型列表，请使用官方预置模型。");
    }
  }
}
