import { z } from "zod";
import { withoutTags, type CiteResults } from "./dil.js";

export const citedSource = z.object({
  stored: z.boolean(), title: z.string(), url: z.string().nullable(), snippet: z.string().nullable(), site: z.string(), date: z.string().nullable(),
});
type CitedSource = z.infer<typeof citedSource>;

const webpage = z.looseObject({
  url: z.string().nullish(), title: z.string().nullish(), snippet: z.string().nullish(), attribution: z.string().nullish(), pub_date: z.number().nullish(),
});
const file = z.looseObject({
  name: z.string(), snippet: z.string().nullish(), page_range_start: z.number().nullish(), page_range_end: z.number().nullish(),
});
export const contentReference = z.looseObject({ matched_text: z.string().nullish(), alt: z.string().nullish(), type: z.string().nullish() });
type ContentReference = z.infer<typeof contentReference>;
const searchResults = z.looseObject({
  search_result_groups: z.array(z.looseObject({ entries: z.array(webpage.extend({
    ref_id: z.union([z.string(), z.object({ turn_index: z.number(), ref_type: z.string(), ref_index: z.number() })
      .transform((ref) => `turn${ref.turn_index}${ref.ref_type}${ref.ref_index}`)]).nullish(),
  })) })).nullish(),
}).nullish();

const linked = (item: { url?: string | null | undefined; title?: string | null | undefined; snippet?: string | null | undefined }, site: string | null | undefined, date: string | null): CitedSource[] =>
  item.url ? [{ stored: true, title: item.title || item.url, url: item.url, snippet: item.snippet || null, site: site || new URL(item.url).hostname, date }] : [];
const page = (item: z.infer<typeof webpage>) =>
  linked(item, item.attribution, item.pub_date ? new Date(item.pub_date * 1000).toISOString().slice(0, 10) : null);
const notStored = (name: string): CitedSource => ({ stored: false, title: name, url: null, snippet: null, site: "Source not stored", date: null });

function pages({ page_range_start: start, page_range_end: end }: z.infer<typeof file>): string {
  if (typeof start !== "number") return "";
  return typeof end === "number" && end !== start ? `, p. ${start}–${end}` : `, p. ${start}`;
}

function sourcesOf(reference: ContentReference): CitedSource[] {
  switch (reference.type) {
    case "grouped_webpages": case "grouped_webpages_model_predicted_fallback":
      return z.array(webpage).parse(reference["items"] ?? []).flatMap(page);
    case "webpage_extended": return page(webpage.parse(reference));
    case "file": {
      const cited = file.parse(reference);
      return [{ stored: true, title: cited.name, url: null, snippet: cited.snippet || null, site: `${cited.name}${pages(cited)}`, date: null }];
    }
    default: return [];
  }
}

const forms = /<Cite\s+(?:ref|refs|__resolutionId)=(?:"[^"]*"|\{\[[^\]]*\]\})\s*\/>|\ue200[^\ue201]*\ue201|【[^【】]*†[^【】]*】|[\ue203\ue204\ue206]/gu;

function occurrences(text: string, found: string): { at: number; found: string }[] {
  const all = [];
  for (let at = text.indexOf(found); at >= 0; at = text.indexOf(found, at + found.length)) all.push({ at, found });
  return all;
}

export function citedReply(text: string, references: ContentReference[], results: CiteResults, turn: () => unknown[]): { text: string; sources: CitedSource[] } {
  const sources: CitedSource[] = [];
  const marker = (cited: CitedSource[]) => {
    const positions = new Set(cited.map((source) => {
      const earlier = sources.findIndex((other) => source.url === null ? other.url === null && other.site === source.site && other.title === source.title : other.url === source.url);
      return earlier < 0 ? sources.push(source) : earlier + 1;
    }));
    return positions.size === 0 ? "" : `\ue200cite${[...positions].map((position) => `\ue202${position}`).join("")}\ue201`;
  };
  let known: Map<string, CitedSource[]> | undefined;
  const storedRefs = () => {
    const refs = new Map<string, CitedSource[]>();
    for (const item of [...results.values()].flat())
      if (item.ref_id && !refs.has(item.ref_id)) refs.set(item.ref_id, linked(item, item.source_label, item.metadata_label ?? null));
    for (const metadata of turn())
      for (const entry of (searchResults.parse(metadata)?.search_result_groups ?? []).flatMap((group) => group.entries))
        if (entry.ref_id && !refs.has(entry.ref_id)) refs.set(entry.ref_id, page(entry));
    return refs;
  };
  const component = (element: string) => {
    const names = [...element.matchAll(/"([^"]*)"/g)].map((match) => match[1]!);
    if (element.includes("__resolutionId="))
      return marker(names.flatMap((name) => results.get(name) ?? []).flatMap((item) => linked(item, item.source_label, item.metadata_label ?? null)));
    return marker(names.flatMap((name) => {
      known ??= storedRefs();
      const found = known.get(name) ?? [];
      return found.length > 0 ? found : [notStored(name)];
    }));
  };
  const matched = new Map<string, ContentReference>();
  for (const reference of references)
    if (reference.matched_text?.trim() && !matched.has(reference.matched_text)) matched.set(reference.matched_text, reference);
  const resolved = (found: string) => {
    const reference = matched.get(found);
    if (reference) return marker(sourcesOf(reference)) || (reference.alt ?? "");
    if (found.startsWith("<Cite")) return component(found);
    if (found.startsWith("\ue200")) return marker([notStored(found.slice(1, -1).replace(/^[^\ue202]*\ue202/u, "").replaceAll("\ue202", ", "))]);
    return found.startsWith("【") ? marker([notStored(found.slice(1, -1))]) : "";
  };
  const markers = [...[...matched.keys()].flatMap((found) => occurrences(text, found)), ...[...text.matchAll(forms)].map((match) => ({ at: match.index, found: match[0] }))]
    .toSorted((a, b) => a.at - b.at || b.found.length - a.found.length);
  let shown = "";
  let end = 0;
  for (const { at, found } of markers) {
    if (at < end) continue;
    shown += text.slice(end, at) + resolved(found);
    end = at + found.length;
  }
  return { text: shown + text.slice(end), sources };
}

const markdownUrl = (url: string) => url.replace(/\(/g, "%28").replace(/\)/g, "%29");
const codeOrLink = /(`{3,}[\s\S]*?(?:`{3,}|$)|`[^`\n]*`)|<Link\b[^>]*?\burl=(?:"([^">]*)"|\{("(?:[^"\\>]|\\[^>])*")\})(?:[^>]*[^/>])?>([\s\S]*?)<\/Link>/g;

export function linkedText(message: { text: string; sources: CitedSource[] }): string {
  const text = message.text.replace(codeOrLink, (_, code: string | undefined, url: string | undefined, encoded: string | undefined, label: string) =>
    code ?? `[${label}](${markdownUrl(url ?? z.string().parse(JSON.parse(encoded!)))})`);
  return text.replace(/\ue200cite\ue202([^\ue201]*)\ue201/gu, (_, positions: string) => `(${positions.split("\ue202").map((position) => {
    const { site, url } = message.sources[Number(position) - 1]!;
    return url === null ? site : `[${site.replace(/[\\[\]]/g, "\\$&")}](${markdownUrl(url)})`;
  }).join(", ")})`);
}

export const searchText = (message: { role: string; text: string; sources: CitedSource[] }): string =>
  message.role === "assistant" ? withoutTags(linkedText(message)) : linkedText(message);
