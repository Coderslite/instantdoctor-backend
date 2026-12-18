import Anthropic from '@anthropic-ai/sdk';
import { env } from '../../config/env.js';
import { logger } from '../../lib/logger.js';

/**
 * One interface for the language model, so the provider can be swapped by
 * config. Nothing outside this file knows which provider or model is used.
 */

export interface ProviderTool {
  name: string;
  description: string;
  /** JSON Schema for the tool's input. Never includes a user id. */
  inputSchema: { type: 'object'; properties: Record<string, unknown>; required: string[]; additionalProperties: false };
}

export type ProviderContent =
  | { type: 'text'; text: string }
  | { type: 'tool_use'; id: string; name: string; input: unknown }
  | { type: 'tool_result'; toolUseId: string; content: string; isError?: boolean };

export interface ProviderMessage {
  role: 'user' | 'assistant';
  content: ProviderContent[];
  /** The provider's own copy of an assistant turn (kept as-is within one tool loop). */
  raw?: unknown;
}

export interface ProviderUsage {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
}

export interface ProviderResponse {
  content: ProviderContent[];
  stopReason: 'end' | 'tool_use' | 'max_tokens' | 'refusal' | 'other';
  usage: ProviderUsage;
  raw?: unknown;
}

export interface ProviderRequest {
  system: string;
  messages: ProviderMessage[];
  tools: ProviderTool[];
  maxTokens: number;
}

export interface AssistantProvider {
  readonly name: string;
  readonly model: string;
  complete(request: ProviderRequest): Promise<ProviderResponse>;
}

class AnthropicProvider implements AssistantProvider {
  readonly name = 'anthropic';
  private readonly client: Anthropic;

  constructor(
    readonly model: string,
    apiKey: string,
  ) {
    // Two retries, short timeout: a slow answer falls back to help articles instead.
    this.client = new Anthropic({ apiKey, maxRetries: 2, timeout: 20_000 });
  }

  async complete(request: ProviderRequest): Promise<ProviderResponse> {
    const messages: Anthropic.MessageParam[] = request.messages.map((m) =>
      m.role === 'assistant' && m.raw
        ? { role: 'assistant', content: m.raw as Anthropic.ContentBlockParam[] }
        : { role: m.role, content: m.content.map(toAnthropic) },
    );
    const tools: Anthropic.Tool[] = request.tools.map((t, i) => ({
      name: t.name,
      description: t.description,
      input_schema: t.inputSchema,
      strict: true,
      // The system prompt and tools never change, so cache them (it only takes effect once they are long enough).
      ...(i === request.tools.length - 1 ? { cache_control: { type: 'ephemeral' as const } } : {}),
    }));
    const response = await this.client.messages.create({
      model: this.model,
      max_tokens: request.maxTokens,
      system: [{ type: 'text', text: request.system, cache_control: { type: 'ephemeral' } }],
      messages,
      tools,
      tool_choice: { type: 'auto' },
      // Short help answers: lowest effort, no extended thinking (cheapest and fastest).
      thinking: { type: 'disabled' },
      output_config: { effort: 'low' },
    });
    const content: ProviderContent[] = [];
    for (const block of response.content) {
      if (block.type === 'text') content.push({ type: 'text', text: block.text });
      else if (block.type === 'tool_use') content.push({ type: 'tool_use', id: block.id, name: block.name, input: block.input });
    }
    const stop = response.stop_reason;
    return {
      content,
      stopReason:
        stop === 'end_turn' || stop === 'stop_sequence'
          ? 'end'
          : stop === 'tool_use'
            ? 'tool_use'
            : stop === 'max_tokens'
              ? 'max_tokens'
              : stop === 'refusal'
                ? 'refusal'
                : 'other',
      usage: {
        inputTokens: response.usage.input_tokens,
        outputTokens: response.usage.output_tokens,
        cacheReadTokens: response.usage.cache_read_input_tokens ?? 0,
        cacheWriteTokens: response.usage.cache_creation_input_tokens ?? 0,
      },
      raw: response.content,
    };
  }
}

function toAnthropic(c: ProviderContent): Anthropic.ContentBlockParam {
  if (c.type === 'text') return { type: 'text', text: c.text };
  if (c.type === 'tool_use') return { type: 'tool_use', id: c.id, name: c.name, input: c.input };
  return { type: 'tool_result', tool_use_id: c.toolUseId, content: c.content, is_error: c.isError ?? false };
}

let override: AssistantProvider | null | undefined;
let configured: AssistantProvider | null | undefined;

/** The configured provider, or null when there is no model (rules and articles only). */
export function getProvider(): AssistantProvider | null {
  if (override !== undefined) return override;
  if (configured !== undefined) return configured;
  if (env.ASSISTANT_PROVIDER === 'anthropic' && env.ASSISTANT_MODEL && env.ASSISTANT_API_KEY) {
    configured = new AnthropicProvider(env.ASSISTANT_MODEL, env.ASSISTANT_API_KEY);
  } else {
    if (env.ASSISTANT_PROVIDER !== 'none') logger.warn('Assistant model not configured: answering from rules and articles only');
    configured = null;
  }
  return configured;
}

/** Tests only: replace the provider (null = no model). Pass undefined to restore. */
export function setProviderForTests(provider: AssistantProvider | null | undefined) {
  override = provider;
}

/** Cost of one call in USD, from the configured per-million prices. */
export const costOf = (u: ProviderUsage) =>
  (u.inputTokens * env.ASSISTANT_PRICE_INPUT_PER_MTOK_USD +
    u.cacheWriteTokens * env.ASSISTANT_PRICE_INPUT_PER_MTOK_USD * 1.25 +
    u.cacheReadTokens * env.ASSISTANT_PRICE_INPUT_PER_MTOK_USD * 0.1 +
    u.outputTokens * env.ASSISTANT_PRICE_OUTPUT_PER_MTOK_USD) /
  1_000_000;
