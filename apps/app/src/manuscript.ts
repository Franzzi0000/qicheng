import { getWorkspace } from "./db";
import { saveTextFile } from "./backup";

export type ManuscriptFormat = "txt" | "md";

export type ManuscriptExportOptions = {
  includeTitles?: boolean;
  /** 只导出指定章节；不传则导出整部作品。 */
  chapterId?: string;
  /** 只导出指定的一组章节（按作品内顺序）；优先于 chapterId，用于按卷/起止/多选导出。 */
  chapterIds?: string[];
  /** 多章选择导出时用于文件名的范围说明，如「第一卷」或「第3-8章」。 */
  filenameLabel?: string;
  /** 写作页编辑器里尚未落库的最新章节内容，用于覆盖数据库中的旧值。 */
  liveChapters?: Record<string, { title?: string; content?: string }>;
  /** 段首缩进：fullwidth 补两个全角空格（默认，与编辑器所见一致），none 不缩进。 */
  indent?: "fullwidth" | "none";
  /** 段与段之间是否空一行，默认 true。 */
  paragraphGap?: boolean;
  /** 是否保留作者手打的段首空白（默认 true）。 */
  keepManualIndent?: boolean;
};

export type ManuscriptBlockOptions = {
  indent?: "fullwidth" | "none";
  keepManualIndent?: boolean;
  /** 段内换行（Shift+Enter 产生的 <br>）在 Markdown 里写成硬换行（行末两个空格）。 */
  hardBreaks?: boolean;
};

const FULLWIDTH_INDENT = "\u3000\u3000";
const BR_MARK = "\u0000";

/** 取出块内文本：<br> 先记成占位符，避免被 normalizeBlockText 当成排版换行抹掉。 */
function blockText(node: Node): string {
  let out = "";
  node.childNodes.forEach((child) => {
    if (child.nodeType === 3) {
      out += child.nodeValue ?? "";
    } else if (child.nodeType === 1) {
      const el = child as Element;
      if (el.tagName.toLowerCase() === "br") out += BR_MARK;
      else out += blockText(el);
    }
  });
  return out;
}

/** 把占位符还原成换行：续行行首的排版空格去掉，连续空行压缩，段末换行去掉。 */
function restoreBreaks(text: string, hardBreaks: boolean): string {
  const br = hardBreaks ? "  \n" : "\n";
  return text
    .split(BR_MARK)
    .map((line, index) => (index === 0 ? line : line.replace(/^[ \t\u00a0]+/, "")))
    .join(br)
    .replace(/\n{3,}/g, "\n\n")
    .replace(/\n+$/, "");
}

function normalizeBlockText(raw: string): string {
  return raw.replace(/\u00a0/g, " ").replace(/[\r\n\t]+/g, " ");
}

/**
 * 取出正文块文本，并按编辑器所见补齐首行缩进。
 * 编辑器里所有顶层 <p> 都有 2em 首行缩进（标题、引用、列表不缩进），
 * 导出必须与之一致；作者手打的段首空白默认保留，不再被 trim 抹掉。
 */
export function extractBlocks(
  html: string,
  options: ManuscriptBlockOptions = {},
): string[] {
  const indent = options.indent ?? "fullwidth";
  const keepManualIndent = options.keepManualIndent !== false;
  const hardBreaks = options.hardBreaks === true;
  if (!html || !html.trim()) return [];
  try {
    const doc = new DOMParser().parseFromString(`<body>${html}</body>`, "text/html");
    const out: string[] = [];
    for (const child of Array.from(doc.body.children)) {
      const tag = child.tagName.toLowerCase();
      if (tag === "ul" || tag === "ol") {
        for (const li of Array.from(child.querySelectorAll(":scope > li"))) {
          const text = restoreBreaks(normalizeBlockText(blockText(li)).trim(), hardBreaks);
          if (text) out.push(`· ${text}`);
        }
        continue;
      }
      const rawText = blockText(child);
      const raw = normalizeBlockText(rawText);
      // HTML 排版（换行缩进）产生的行首空白不算作者手打的缩进。
      const fromFormatting = /^[\r\n\t]/.test(rawText);
      const leadMatch = raw.match(/^[\u3000\u00a0 ]+/);
      const lead = leadMatch ? leadMatch[0] : "";
      const body = restoreBreaks(raw.slice(lead.length).replace(/\s+$/, ""), hardBreaks);
      if (!body.replace(/\s+/g, "")) continue;
      let prefix = "";
      if (lead && !fromFormatting && keepManualIndent) {
        prefix = lead;
      } else if (indent === "fullwidth" && tag === "p") {
        prefix = FULLWIDTH_INDENT;
      }
      out.push(`${prefix}${body}`);
    }
    return out;
  } catch {
    const text = html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
    return text ? [text] : [];
  }
}

function joinBlocks(blocks: string[], paragraphGap: boolean): string {
  return blocks.join(paragraphGap ? "\n\n" : "\n");
}

function sanitizeFilename(name: string): string {
  const clean = name.replace(/[\\/:*?"<>|]/g, "_").replace(/\s+/g, " ").trim();
  return clean || "未命名作品";
}

function dateStamp(d = new Date()): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}`;
}

function underline(title: string, char: string): string {
  return char.repeat(Math.max(4, Math.min(24, title.length + 4)));
}

function countBlockWords(blocks: string[]): number {
  return blocks.reduce(
    (sum, block) => sum + block.replace(/^·\s?/, "").replace(/\s+/g, "").length,
    0,
  );
}

export async function buildManuscript(
  workId: string,
  format: ManuscriptFormat,
  options: ManuscriptExportOptions = {},
): Promise<{ filename: string; content: string; chapters: number; words: number }> {
  const data = await getWorkspace(workId);
  if (!data) throw new Error("作品不存在或已被删除。");
  const includeTitles = options.includeTitles !== false;
  const live = options.liveChapters ?? {};
  const blockOptions: ManuscriptBlockOptions = {
    indent: options.indent ?? "fullwidth",
    keepManualIndent: options.keepManualIndent !== false,
    hardBreaks: format === "md",
  };
  const paragraphGap = options.paragraphGap !== false;
  const { work, volumes, chapters } = data;

  const resolveChapter = (ch: (typeof chapters)[number]) => {
    const override = live[ch.id];
    return {
      id: ch.id,
      title: (override?.title ?? ch.title ?? "").trim() || "未命名章节",
      content: override?.content ?? ch.content,
    };
  };

  // 章节选择导出（按卷 / 起止章节 / 多选）：按作品原有卷章顺序只输出选中章节。
  if (options.chapterIds && options.chapterIds.length > 0) {
    const selected = new Set(options.chapterIds);
    const sortedVolumes = [...volumes].sort((a, b) => a.sortOrder - b.sortOrder || a.createdAt - b.createdAt);
    const volumeIds = new Set(sortedVolumes.map((v) => v.id));
    const ordered = [
      ...sortedVolumes.flatMap((v) =>
        chapters
          .filter((c) => c.volumeId === v.id && selected.has(c.id))
          .sort((a, b) => a.sortOrder - b.sortOrder || a.createdAt - b.createdAt),
      ),
      ...chapters
        .filter((c) => !volumeIds.has(c.volumeId) && selected.has(c.id))
        .sort((a, b) => a.sortOrder - b.sortOrder || a.createdAt - b.createdAt),
    ];
    if (ordered.length === 0) throw new Error("所选章节不存在或已被删除。");
    const sections: string[] = [];
    let words = 0;
    for (const raw of ordered) {
      const ch = resolveChapter(raw);
      const blocks = extractBlocks(ch.content, blockOptions);
      words += countBlockWords(blocks);
      if (includeTitles) {
        if (format === "md") sections.push(`# ${ch.title}`);
        else sections.push(`${ch.title}\n${underline(ch.title, "=")}`);
      }
      if (blocks.length) sections.push(joinBlocks(blocks, paragraphGap));
    }
    const content =
      format === "md"
        ? `${sections.join("\n\n").trim()}\n`
        : `${sections.join("\n\n").trim()}\n\n`;
    const label = options.filenameLabel?.trim() || `${ordered.length}章`;
    const filename = `${sanitizeFilename(work.title)}-${sanitizeFilename(label)}-${dateStamp()}.${format}`;
    return { filename, content, chapters: ordered.length, words };
  }

  // 单章导出：只输出该章正文（可选是否带章节标题），不输出书名、简介和卷名。
  if (options.chapterId) {
    const target = chapters.find((c) => c.id === options.chapterId);
    if (!target) throw new Error("章节不存在或已被删除。");
    const ch = resolveChapter(target);
    const blocks = extractBlocks(ch.content, blockOptions);
    const sections: string[] = [];
    if (includeTitles) {
      if (format === "md") sections.push(`# ${ch.title}`);
      else sections.push(`${ch.title}\n${underline(ch.title, "=")}`);
    }
    if (blocks.length) sections.push(joinBlocks(blocks, paragraphGap));
    const content =
      format === "md"
        ? `${sections.join("\n\n").trim()}\n`
        : `${sections.join("\n\n").trim()}\n\n`;
    const filename = `${sanitizeFilename(work.title)}-${sanitizeFilename(ch.title)}-${dateStamp()}.${format}`;
    return { filename, content, chapters: 1, words: countBlockWords(blocks) };
  }

  const sections: string[] = [];
  let chapterCount = 0;
  let wordTotal = 0;

  if (includeTitles) {
    if (format === "md") {
      sections.push(`# ${work.title}`);
      if (work.intro.trim()) sections.push(`> ${work.intro.trim().replace(/\n+/g, " ")}`);
    } else {
      sections.push(`${work.title}\n${underline(work.title, "=")}`);
      if (work.intro.trim()) sections.push(work.intro.trim());
    }
  }

  const sortedVolumes = [...volumes].sort((a, b) => a.sortOrder - b.sortOrder || a.createdAt - b.createdAt);
  const volumeIds = new Set(sortedVolumes.map((v) => v.id));
  const orphanChapters = chapters.filter((c) => !volumeIds.has(c.volumeId));
  const groups: { title: string; chapters: typeof chapters }[] = sortedVolumes.map((v) => ({
    title: v.title,
    chapters: chapters
      .filter((c) => c.volumeId === v.id)
      .sort((a, b) => a.sortOrder - b.sortOrder || a.createdAt - b.createdAt),
  }));
  if (orphanChapters.length) {
    groups.push({
      title: "",
      chapters: orphanChapters.sort((a, b) => a.sortOrder - b.sortOrder || a.createdAt - b.createdAt),
    });
  }

  for (const group of groups) {
    const hasChapters = group.chapters.length > 0;
    if (includeTitles && group.title) {
      if (format === "md") sections.push(`## ${group.title}`);
      else sections.push(`${group.title}\n${underline(group.title, "-")}`);
    }
    for (const rawChapter of group.chapters) {
      const ch = resolveChapter(rawChapter);
      const blocks = extractBlocks(ch.content, blockOptions);
      chapterCount += 1;
      wordTotal += countBlockWords(blocks);
      if (includeTitles) {
        if (format === "md") sections.push(`### ${ch.title}`);
        else sections.push(ch.title);
      }
      if (blocks.length) {
        sections.push(joinBlocks(blocks, paragraphGap));
      }
    }
    if (!hasChapters && includeTitles && group.title && format === "md") {
      sections.push("_本卷暂无章节_");
    }
  }

  const content =
    format === "md"
      ? `${sections.join("\n\n").trim()}\n`
      : `${sections.join("\n\n").trim()}\n\n`;
  const filename = `${sanitizeFilename(work.title)}-正文-${dateStamp()}.${format}`;
  return { filename, content, chapters: chapterCount, words: wordTotal };
}

export async function exportManuscriptToFile(
  workId: string,
  format: ManuscriptFormat,
  options: ManuscriptExportOptions = {},
): Promise<{ filename: string; chapters: number; words: number; location: string }> {
  const built = await buildManuscript(workId, format, options);
  const mime =
    format === "md"
      ? "text/markdown;charset=utf-8"
      : "text/plain;charset=utf-8";
  const location = await saveTextFile(built.filename, built.content, mime);
  return { filename: built.filename, chapters: built.chapters, words: built.words, location };
}
