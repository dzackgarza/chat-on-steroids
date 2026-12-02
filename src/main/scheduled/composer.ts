import { createHash } from "node:crypto";

const ESCAPED_PUNCTUATION = /\\([!-/:-@[-`{-~])/g;
const LINK = /\[((?:[^\]\\]|\\.)+)\]\(([^()\s]+)\)/g;

const unescaped = (text: string): string => text.replace(ESCAPED_PUNCTUATION, "$1");

export function messageDigest(text: string): string {
  return createHash("sha256").update(text.trimEnd()).digest("hex");
}

export function composerDecoded(serialized: string): string {
  return unescaped(serialized.replace(LINK, (link, label: string, url: string) => (unescaped(label) === url ? url : link)));
}
