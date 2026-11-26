import Anthropic from "@anthropic-ai/sdk";
import { db } from "../db/index.js";
import { translations } from "../db/schema.js";
import { and, eq } from "drizzle-orm";

// LLM-translates a flat map of EN strings to SV. Keys preserved.
// Returns {} if the LLM response is unparseable.
export async function translateToSwedish(
  texts: Record<string, string>,
): Promise<Record<string, string>> {
  const entries = Object.entries(texts);
  if (entries.length === 0) return {};

  const anthropic = new Anthropic();
  const response = await anthropic.messages.create({
    model: "claude-sonnet-5",
    max_tokens: 4096,
    thinking: { type: "disabled" },
    system: `Translate the JSON values from English to natural, idiomatic Swedish, as a Swedish developer would write for a professional audience.

Use Swedish by default. Keep a term in English only when it is
(a) a proper name: products, frameworks, libraries, languages, protocols, standards, companies (React, PostgreSQL, Kubernetes, OAuth 2.0, BM25, GitHub Actions), or
(b) jargon Swedish developers genuinely use in English and that has no commonly used Swedish equivalent (e.g. "deploy", "commit", "pipeline", "embedding", "reranking").
Everything else gets its established Swedish term, for example: authentication → autentisering, authorization → behörighet, security → säkerhet, library → bibliotek, service → tjänst, search → sökning, evaluation → utvärdering, certificate → certifikat, cost → kostnad, hands-on → praktisk, attacker → angripare, knowledge profile → kunskapsprofil, monitoring → övervakning, scaling → skalning.
Do not leave English adjectives or nouns inside Swedish compounds ("web security-mekanismer" → "webbsäkerhetsmekanismer"), and do not calque English sentence structure.
Keep proper names, numbers, code identifiers, markdown and list formatting exactly as given.
Return the same JSON structure with translated values. Return ONLY the JSON object, no markdown fencing.`,
    messages: [{ role: "user", content: JSON.stringify(texts) }],
  });

  let text =
    response.content[0].type === "text" ? response.content[0].text : "{}";
  text = text
    .replace(/^```(?:json)?\s*\n?/i, "")
    .replace(/\n?```\s*$/i, "")
    .trim();
  try {
    return JSON.parse(text) as Record<string, string>;
  } catch {
    console.error("Failed to parse Swedish translations:", text.slice(0, 200));
    return {};
  }
}

// Upserts translated field values into the translations table for one entity.
// Skips empty values. Returns the count of fields written.
export async function upsertTranslations(
  entityType: string,
  entityId: string,
  locale: string,
  fields: Record<string, string>,
): Promise<number> {
  let count = 0;
  for (const [field, value] of Object.entries(fields)) {
    if (!value) continue;
    await db
      .insert(translations)
      .values({
        entityType,
        entityId,
        locale,
        field,
        value,
        translatedBy: "llm",
      })
      .onConflictDoNothing();

    // onConflictDoNothing means we need a separate update for the case where
    // the row already existed.
    await db
      .update(translations)
      .set({ value, translatedBy: "llm", translatedAt: new Date() })
      .where(
        and(
          eq(translations.entityType, entityType),
          eq(translations.entityId, entityId),
          eq(translations.locale, locale),
          eq(translations.field, field),
        ),
      );
    count++;
  }
  return count;
}
