// Voice buying: one sentence + the list of upcoming events -> Claude proposes a ticket,
// the server checks the proposal against the database before showing it to the buyer.
// This service never creates a checkout; the buyer must press Pay (normal checkout route).
import type { Db } from "../db";
import { badRequest } from "../errors";
import { listAllEvents } from "./events";
import { formatMoney } from "@shared/money";
import { calendarDay } from "@shared/time";
import type { EventDTO, VoiceOrderDTO, VoiceTurn } from "@shared/types";
import { MAX_QUANTITY, parseVoiceOrderRequest } from "@shared/validation";

/** What the model must return (enforced with a JSON schema in the Anthropic integration). */
export interface VoiceModelAnswer {
  status: "match" | "clarify" | "none";
  event: string | null;
  ticket_type: string | null;
  quantity: number | null;
  /** Spoken to the buyer: the order summary, the clarifying question, or the apology. */
  message: string;
}

export const VOICE_ANSWER_SCHEMA = {
  type: "object",
  properties: {
    status: { type: "string", enum: ["match", "clarify", "none"] },
    event: { type: ["string", "null"], description: "Event slug copied exactly from the list; null unless status is match." },
    ticket_type: { type: ["string", "null"], description: "Ticket type id copied exactly from that event; null unless status is match." },
    quantity: { type: ["integer", "null"], description: "Number of tickets, 1 to 10; null unless status is match." },
    message: { type: "string", description: "One or two short sentences to say to the buyer, in the buyer's language." },
  },
  required: ["status", "event", "ticket_type", "quantity", "message"],
  additionalProperties: false,
} as const;

export interface VoiceDeps {
  askModel(input: { system: string; messages: VoiceTurn[] }): Promise<VoiceModelAnswer>;
  defaultTimezone: string;
  now?: Date;
}

const MAX_EVENTS_FOR_MODEL = 200;

function describeEvents(events: EventDTO[]): string {
  return events
    .map((e) => {
      const types = e.ticket_types
        // A ticket type outside its sale window (early birds) is listed so the model can say so, never offered.
        .map((t) => `    - id "${t.id}": ${t.name}, ${formatMoney(t.price.amount, t.price.currency)}, ${t.on_sale ? `${t.remaining} left` : "not on sale yet"}${t.early_bird ? " (early bird: only for people on the event's early-bird list or with a pass)" : ""}`)
        .join("\n");
      return [
        `- slug "${e.slug}": ${e.title}`,
        `  venue: ${e.venue.name} (${e.venue.type}), ${[e.venue.city, e.venue.country].filter(Boolean).join(", ")}`,
        `  date: ${e.date}${e.end_date ? ` to ${e.end_date}` : ""}${e.doors ? `, doors ${e.doors}` : ""}${e.tonight ? " (on tonight)" : ""}`,
        e.lineup ? `  line-up: ${e.lineup}` : "",
        e.venue.genres ? `  genres: ${e.venue.genres}` : "",
        `  minimum age: ${e.min_age}`,
        `  ticket types:\n${types}`,
      ]
        .filter(Boolean)
        .join("\n");
    })
    .join("\n");
}

function systemPrompt(events: EventDTO[], today: string, weekday: string, timezone: string): string {
  return `You take ticket orders by voice for a site that sells tickets to club nights and festivals. The buyer's sentence comes from speech recognition, so expect misheard names and missing punctuation; match venue, event and artist names loosely.

Today is ${weekday} ${today} (timezone ${timezone}). Resolve "tonight", "Saturday", "next week" and similar against this date.

You can only offer what is in the list below. Never invent an event, a ticket type, a price or a date.

Decide one of three outcomes:
- "match": exactly one event and one ticket type fit, the ticket type is on sale and enough tickets are left. Copy the event slug and ticket type id exactly as written. Quantity is what the buyer said, or 1 if they did not say; it must be between 1 and ${MAX_QUANTITY}. In "message", summarise the order in one sentence (event, venue, date, ticket type, quantity, total price) and tell the buyer to check it and press Pay.
- "clarify": the request fits more than one event or ticket type, or something needed is missing. Ask one short question in "message" that offers the concrete options. If an event has a single ticket type, do not ask about the type.
- "none": nothing in the list fits, the tickets are sold out or not on sale yet, or the sentence is not about buying tickets. Say so briefly in "message" and, if something close exists, mention it.

Write "message" in the language the buyer used. It is read aloud, so use plain sentences with no lists or symbols. You cannot take payment or confirm an order: the buyer always confirms on screen.

Upcoming events:
${describeEvents(events) || "(no upcoming events)"}`;
}

export async function voiceOrder(db: Db, body: unknown, deps: VoiceDeps): Promise<VoiceOrderDTO> {
  const parsed = parseVoiceOrderRequest(body);
  if (!parsed.ok) throw badRequest(parsed.message);
  const { transcript, history = [], timezone } = parsed.value;
  const now = deps.now ?? new Date();
  const tz = timezone ?? deps.defaultTimezone;

  const events = await listAllEvents(db, { now, max: MAX_EVENTS_FOR_MODEL });
  const today = calendarDay(now, tz);
  const weekday = new Intl.DateTimeFormat("en-US", { weekday: "long", timeZone: tz }).format(now);
  const answer = await deps.askModel({
    system: systemPrompt(events, today, weekday, tz),
    // The API requires the conversation to open with a user turn.
    messages: [...history.slice(history.findIndex((t) => t.role === "user") >>> 0), { role: "user", content: transcript }],
  });
  return checkAnswer(answer, events);
}

/** Never trust the model: everything it picked must exist in the list it was given. */
export function checkAnswer(answer: VoiceModelAnswer, events: EventDTO[]): VoiceOrderDTO {
  const message = typeof answer?.message === "string" ? answer.message.trim().slice(0, 600) : "";
  const fallback = "Sorry, I could not find that. Which event would you like tickets for?";
  if (answer?.status === "clarify") return { status: "clarify", question: message || fallback };
  if (answer?.status !== "match") return { status: "none", message: message || "Sorry, I could not find a matching event." };

  const event = events.find((e) => e.slug === answer.event);
  if (!event) return { status: "clarify", question: fallback };
  const type = event.ticket_types.find((t) => t.id === answer.ticket_type);
  if (!type) {
    const names = event.ticket_types.map((t) => t.name).join(", ");
    return { status: "clarify", question: `Which ticket would you like for ${event.title}? Available: ${names}.` };
  }
  const quantity = answer.quantity;
  if (typeof quantity !== "number" || !Number.isInteger(quantity) || quantity < 1 || quantity > MAX_QUANTITY) {
    return { status: "clarify", question: `How many tickets would you like for ${event.title}? You can buy 1 to ${MAX_QUANTITY} at a time.` };
  }
  if (!event.on_sale) return { status: "none", message: `Tickets for ${event.title} are not on sale yet.` };
  // Early birds: a ticket type outside its sale window is never proposed (checkout would refuse it anyway).
  if (!type.on_sale) return { status: "none", message: `${type.name} tickets for ${event.title} are not on sale yet.` };
  if (type.remaining < quantity) {
    return type.remaining <= 0
      ? { status: "none", message: `${type.name} tickets for ${event.title} are sold out.` }
      : { status: "clarify", question: `Only ${type.remaining} ${type.name} tickets are left for ${event.title}. How many would you like?` };
  }
  const total = { amount: type.price.amount * quantity, currency: type.price.currency };
  return {
    status: "match",
    event: event.slug,
    ticket_type: type.id,
    quantity,
    summary: message || `${quantity} × ${type.name} for ${event.title}, ${formatMoney(total.amount, total.currency)} in total.`,
    details: {
      title: event.title,
      venue: event.venue.name,
      date: event.date,
      ticket_name: type.name,
      unit_price: type.price,
      total,
      min_age: event.min_age,
    },
  };
}
