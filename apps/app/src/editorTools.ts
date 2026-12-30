import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { countWords } from "./db";

export type SearchableChapter = {
  id: string;
  title: string;
  content: string;
  isCurrent: boolean;
  /** 所属分卷，用于导出范围（按卷）与目录展示；旧调用方可不填。 */
  volumeId?: string;
  volumeTitle?: string;
};

export type ChapterMatch = {
  chapterId: string;
  chapterTitle: string;
  isCurrent: boolean;
  blockIndex: number;
  matchIndex: number;
  before: string;
  match: string;
  after: string;
  beforeTruncated: boolean;
  afterTruncated: boolean;
};

export type ChapterSearchResult = {
  chapterId: string;
  chapterTitle: string;
  isCurrent: boolean;
  matches: ChapterMatch[];
};

export type DocMatch = {
  from: number;
  to: number;
  blockIndex: number;
  matchIndex: number;
  before: string;
  match: string;
  after: string;
};

export type TypesetResult = {
  html: string;
  plainText: string;
  wordCount: number;
  paragraphs: number;
  removedBlank: number;
  changed: boolean;
};

const EDGE_SPACE_START_RE = /^[\s\u3000\u00A0]+/;
const EDGE_SPACE_END_RE = /[\s\u3000\u00A0]+$/;
const BLANK_TEXT_RE = /^[\s\u3000\u00A0]*$/;
const HTML_BLOCK_SELECTOR = "p, h1, h2, h3, h4, h5, h6, pre";

function escapeRegExp(input: string): string {
  return input.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function findRegexRanges(
  text: string,
  query: string,
  caseSensitive: boolean,
): { index: number; length: number }[] {
  if (!query) return [];
  const re = new RegExp(escapeRegExp(query), caseSensitive ? "g" : "gi");
  const out: { index: number; length: number }[] = [];
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    if (!m[0].length) {
      re.lastIndex += 1;
      continue;
    }
    out.push({ index: m.index, length: m[0].length });
  }
  return out;
}

function snippetText(text: string): string {
  return text.replace(/\s+/g, " ");
}

function parseHtmlBody(html: string): HTMLElement {
  const doc = new DOMParser().parseFromString(html || "", "text/html");
  return doc.body;
}

function getHtmlTextBlocks(body: ParentNode): HTMLElement[] {
  return Array.from(body.querySelectorAll<HTMLElement>(HTML_BLOCK_SELECTOR));
}

export function searchChapterContent(
  chapter: SearchableChapter,
  query: string,
  caseSensitive: boolean,
): ChapterSearchResult | null {
  if (!query) return null;
  const body = parseHtmlBody(chapter.content);
  const blocks = getHtmlTextBlocks(body);
  const matches: ChapterMatch[] = [];
  let matchIndex = 0;

  blocks.forEach((block, blockIndex) => {
    const text = block.textContent ?? "";
    for (const range of findRegexRanges(text, query, caseSensitive)) {
      const start = range.index;
      const end = start + range.length;
      matches.push({
        chapterId: chapter.id,
        chapterTitle: chapter.title,
        isCurrent: chapter.isCurrent,
        blockIndex,
        matchIndex,
        before: snippetText(text.slice(Math.max(0, start - 22), start)),
        match: text.slice(start, end),
        after: snippetText(text.slice(end, Math.min(text.length, end + 28))),
        beforeTruncated: start > 22,
        afterTruncated: end + 28 < text.length,
      });
      matchIndex += 1;
    }
  });

  if (!matches.length) return null;
  return {
    chapterId: chapter.id,
    chapterTitle: chapter.title,
    isCurrent: chapter.isCurrent,
    matches,
  };
}

export function searchChapters(
  chapters: SearchableChapter[],
  query: string,
  caseSensitive: boolean,
): ChapterSearchResult[] {
  if (!query) return [];
  const out: ChapterSearchResult[] = [];
  for (const chapter of chapters) {
    const result = searchChapterContent(chapter, query, caseSensitive);
    if (result) out.push(result);
  }
  return out;
}

export function countChapterMatches(
  chapters: SearchableChapter[],
  query: string,
  caseSensitive: boolean,
): number {
  let total = 0;
  for (const chapter of chapters) {
    const body = parseHtmlBody(chapter.content);
    for (const block of getHtmlTextBlocks(body)) {
      total += findRegexRanges(block.textContent ?? "", query, caseSensitive).length;
    }
  }
  return total;
}

export function findDocMatches(
  doc: ProseMirrorNode,
  query: string,
  caseSensitive: boolean,
): DocMatch[] {
  if (!query) return [];
  const matches: DocMatch[] = [];
  let blockIndex = 0;
  let matchIndex = 0;

  doc.descendants((node, pos) => {
    if (!node.isTextblock) return true;
    const contentStart = pos + 1;
    let text = "";
    const positions: { from: number; to: number }[] = [];

    node.forEach((child, offset) => {
      if (!child.isText) return;
      const value = child.text ?? "";
      for (let i = 0; i < value.length; i += 1) {
        positions.push({ from: contentStart + offset + i, to: contentStart + offset + i + 1 });
      }
      text += value;
    });

    for (const range of findRegexRanges(text, query, caseSensitive)) {
      const start = range.index;
      const end = start + range.length;
      const from = positions[start]?.from;
      const to = positions[end - 1]?.to;
      if (from === undefined || to === undefined) continue;
      matches.push({
        from,
        to,
        blockIndex,
        matchIndex,
        before: snippetText(text.slice(Math.max(0, start - 22), start)),
        match: text.slice(start, end),
        after: snippetText(text.slice(end, Math.min(text.length, end + 28))),
      });
      matchIndex += 1;
    }
    blockIndex += 1;
    return false;
  });

  return matches;
}

type TextSegment = {
  node: Text;
  start: number;
  end: number;
};

function replaceRangeInSegments(
  segments: TextSegment[],
  start: number,
  end: number,
  replacement: string,
) {
  const overlapping = segments.filter((seg) => seg.end > start && seg.start < end);
  if (!overlapping.length) return;
  const first = overlapping[0];
  const last = overlapping[overlapping.length - 1];
  if (first === last) {
    const localStart = start - first.start;
    const localLength = end - start;
    const value = first.node.nodeValue ?? "";
    first.node.nodeValue = value.slice(0, localStart) + replacement + value.slice(localStart + localLength);
    return;
  }
  const firstValue = first.node.nodeValue ?? "";
  first.node.nodeValue = firstValue.slice(0, start - first.start) + replacement;
  for (let i = 1; i < overlapping.length - 1; i += 1) {
    overlapping[i].node.nodeValue = "";
  }
  const lastValue = last.node.nodeValue ?? "";
  last.node.nodeValue = lastValue.slice(end - last.start);
}

export function replaceInHtml(
  html: string,
  query: string,
  replacement: string,
  caseSensitive: boolean,
): TypesetResult & { count: number } {
  const body = parseHtmlBody(html);
  const blocks = getHtmlTextBlocks(body);
  let count = 0;

  for (const block of blocks) {
    const walker = body.ownerDocument.createTreeWalker(block, NodeFilter.SHOW_TEXT);
    const segments: TextSegment[] = [];
    let text = "";
    let current: Node | null;
    while ((current = walker.nextNode())) {
      const node = current as Text;
      const value = node.nodeValue ?? "";
      if (!value) continue;
      segments.push({ node, start: text.length, end: text.length + value.length });
      text += value;
    }
    const ranges = findRegexRanges(text, query, caseSensitive);
    if (!ranges.length) continue;
    count += ranges.length;
    for (let i = ranges.length - 1; i >= 0; i -= 1) {
      const range = ranges[i];
      replaceRangeInSegments(segments, range.index, range.index + range.length, replacement);
    }
  }

  const plainText = body.textContent ?? "";
  const outHtml = body.innerHTML;
  return {
    html: outHtml,
    plainText,
    wordCount: countWords(plainText),
    paragraphs: 0,
    removedBlank: 0,
    changed: outHtml !== html,
    count,
  };
}

function trimEdgesInElement(el: Element) {
  const doc = el.ownerDocument;
  const walker = doc.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  const nodes: Text[] = [];
  let n: Node | null;
  while ((n = walker.nextNode())) {
    if ((n.nodeValue ?? "").length > 0) nodes.push(n as Text);
  }

  for (const node of nodes) {
    const value = node.nodeValue ?? "";
    const stripped = value.replace(EDGE_SPACE_START_RE, "");
    if (stripped.length === 0) {
      node.nodeValue = "";
      continue;
    }
    if (stripped !== value) node.nodeValue = stripped;
    break;
  }

  for (let i = nodes.length - 1; i >= 0; i -= 1) {
    const node = nodes[i];
    const value = node.nodeValue ?? "";
    if (value.length === 0) continue;
    const stripped = value.replace(EDGE_SPACE_END_RE, "");
    if (stripped !== value) node.nodeValue = stripped;
    if (stripped.length > 0) break;
  }
}

export function formatChapterHtml(html: string): TypesetResult {
  const body = parseHtmlBody(html);
  let paragraphs = 0;
  let removedBlank = 0;
  const topParagraphs = Array.from(body.children).filter(
    (el): el is HTMLElement => el.tagName === "P",
  );

  for (const p of topParagraphs) {
    const text = p.textContent ?? "";
    if (BLANK_TEXT_RE.test(text) && !p.querySelector("img, video, audio, hr")) {
      p.remove();
      removedBlank += 1;
      continue;
    }
    trimEdgesInElement(p);
    p.setAttribute("data-typeset", "1");
    paragraphs += 1;
  }

  const plainText = body.textContent ?? "";
  const outHtml = body.innerHTML;
  const changed = outHtml !== html;
  return {
    html: outHtml,
    plainText,
    wordCount: countWords(plainText),
    paragraphs,
    removedBlank,
    changed,
  };
}
