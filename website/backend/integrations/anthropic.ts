import Anthropic from "@anthropic-ai/sdk";
import { env } from "../env";
import { AppError, notConfigured } from "../errors";
import { VOICE_ANSWER_SCHEMA, type VoiceModelAnswer } from "../services/voice";
import type { VoiceTurn } from "@shared/types";

const MODEL = "claude-haiku-5-5";

let client: Anthropic | undefined;

/** One structured-output call: the reply is guaranteed to be JSON matching VOICE_ANSWER_SCHEMA. */
export async function askVoiceModel(input: { system: string; messages: VoiceTurn[] }): Promise<VoiceModelAnswer> {
  const apiKey = env("ANTHROPIC_API_KEY");
  if (!apiKey) throw notConfigured("ANTHROPIC_API_KEY", "Voice buying");
  client ??= new Anthropic({ apiKey, timeout: 20_000, maxRetries: 1 });
  try {
    const res = await client.messages.create({
      model: MODEL,
      max_tokens: 2000,
      system: input.system,
      messages: input.messages,
      // Low effort keeps the spoken reply fast; the task is a lookup in a short list.
      output_config: { effort: "low", format: { type: "json_schema", schema: VOICE_ANSWER_SCHEMA } },
    });
    const text = res.content.find((b) => b.type === "text")?.text;
    if (res.stop_reason === "refusal" || res.stop_reason === "max_tokens" || !text) {
      throw new AppError(502, "voice_unavailable", "The voice assistant could not answer that. Please try again or pick an event from the list.");
    }
    return JSON.parse(text) as VoiceModelAnswer;
  } catch (err) {
    if (err instanceof AppError) throw err;
    if (err instanceof Anthropic.AuthenticationError) {
      console.error("[voice] ANTHROPIC_API_KEY was rejected by the API");
      throw new AppError(503, "not_configured", "Voice buying is not configured: ANTHROPIC_API_KEY was rejected.");
    }
    if (err instanceof Anthropic.RateLimitError) {
      throw new AppError(503, "voice_busy", "The voice assistant is busy. Please try again in a moment.");
    }
    console.error("[voice] model call failed:", err);
    throw new AppError(502, "voice_unavailable", "The voice assistant is unavailable right now. Please pick an event from the list.");
  }
}
